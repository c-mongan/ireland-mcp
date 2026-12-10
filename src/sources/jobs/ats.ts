import { XMLParser } from "fast-xml-parser";
import { ToolError } from "../../gateway/errors.js";
import { htmlToText, scrubPii } from "./text.js";

/**
 * Public job-board feeds that applicant-tracking systems publish for employers' own career pages.
 * Each one is documented by its vendor as public and unauthenticated; see docs/jobs-hiring-signals.md
 * for the terms and robots.txt lines relied on. Hosts are fixed; only the board slug varies.
 */
export const ATS_IDS = ["greenhouse", "greenhouse-eu", "lever", "lever-eu", "ashby", "personio", "teamtailor"] as const;
export type AtsId = (typeof ATS_IDS)[number];

export interface Board {
  ats: AtsId;
  slug: string;
  /** Employer name to show when the feed does not carry one. */
  company?: string;
}

/** One advert in the shape every tool returns. `text` is scrubbed plain text and is not returned by list tools. */
export interface Advert {
  id: string;
  title: string;
  company: string;
  location: string;
  /** ISO date (YYYY-MM-DD) the advert was first published, or null when the feed has no date. */
  posted: string | null;
  url: string;
  source: AtsId;
  text: string;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/i;

export function assertSlug(slug: string): string {
  if (!SLUG.test(slug)) throw new ToolError("BAD_ARGS", `"${slug}" is not a valid board name.`, { hint: "Board names use letters, digits and hyphens only, for example greenhouse:stripe." });
  return slug.toLowerCase();
}

export function boardUrl(board: Board): string {
  const s = assertSlug(board.slug);
  switch (board.ats) {
    case "greenhouse": return `https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`;
    case "greenhouse-eu": return `https://boards-api.eu.greenhouse.io/v1/boards/${s}/jobs?content=true`;
    case "lever": return `https://api.lever.co/v0/postings/${s}?mode=json`;
    case "lever-eu": return `https://api.eu.lever.co/v0/postings/${s}?mode=json`;
    case "ashby": return `https://api.ashbyhq.com/posting-api/job-board/${s}`;
    case "personio": return `https://${s}.jobs.personio.com/xml`;
    case "teamtailor": return `https://${s}.teamtailor.com/jobs.rss`;
  }
}

/** Minimum gap between uncached requests to one host. Lever's robots.txt asks for a 1 second crawl delay; the rest get the same. */
export const HOST_GAP_MS = 1000;

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const isoDate = (value: unknown): string | null => {
  const time = typeof value === "number" ? value : typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString().slice(0, 10) : null;
};
const uniq = (parts: string[]) => [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
/** Employer name shown when neither the feed nor the board list gives one: the board name in title case. */
export const fallbackCompany = (slug: string): string => titleCase(slug.toLowerCase());
const titleCase = (slug: string) => slug.split("-").map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ");
const records = (value: unknown): Array<Record<string, unknown>> =>
  (Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value]).filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(str);
const obj = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

const malformed = (board: Board) => new ToolError("UPSTREAM_DOWN", `${board.ats}:${board.slug} returned a job feed this server could not read.`, { retryable: false });

const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true, processEntities: true });

/** Turns one feed body into adverts. Throws for a body that is not the documented shape, so it is never cached as "no jobs". */
export function parseBoard(board: Board, body: string): Advert[] {
  const company = board.company ?? fallbackCompany(board.slug);
  const make = (key: string, fields: Omit<Advert, "id" | "source" | "company"> & { company?: string }): Advert => ({
    id: `${board.ats}:${board.slug.toLowerCase()}:${key}`,
    title: fields.title.trim(),
    company: fields.company?.trim() || company,
    location: fields.location,
    posted: fields.posted,
    url: fields.url,
    source: board.ats,
    text: scrubPii(fields.text)
  });

  if (board.ats === "personio" || board.ats === "teamtailor") {
    let doc: Record<string, unknown>;
    try {
      doc = obj(xml.parse(body));
    } catch {
      throw malformed(board);
    }
    if (board.ats === "personio") {
      if (!("workzag-jobs" in doc)) throw malformed(board);
      return records(obj(doc["workzag-jobs"]).position).filter((p) => str(p.id) && str(p.name)).map((p) => make(str(p.id), {
        title: str(p.name),
        company: str(p.subcompany),
        location: uniq([str(p.office), ...strings(obj(p.additionalOffices).office)]).join("; "),
        posted: isoDate(p.createdAt),
        url: `https://${board.slug.toLowerCase()}.jobs.personio.com/job/${encodeURIComponent(str(p.id))}`,
        text: records(obj(p.jobDescriptions).jobDescription).map((d) => `${str(d.name)}\n${htmlToText(str(d.value))}`).join("\n\n")
      }));
    }
    const channel = obj(obj(doc.rss).channel);
    if (!("rss" in doc) || !("title" in channel)) throw malformed(board);
    return records(channel.item).filter((item) => str(item.title) && str(item.link).startsWith("https://")).map((item) => make(str(item.guid) || str(item.link), {
      title: str(item.title),
      company: board.company ?? str(channel.title),
      location: uniq(records(obj(item["tt:locations"])["tt:location"]).map((l) => uniq([str(l["tt:city"]) || str(l["tt:name"]), str(l["tt:country"])]).join(", "))).join("; "),
      posted: isoDate(item.pubDate),
      url: str(item.link),
      text: htmlToText(str(item.description))
    }));
  }

  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw malformed(board);
  }
  if (board.ats === "greenhouse" || board.ats === "greenhouse-eu") {
    const jobs = obj(data).jobs;
    if (!Array.isArray(jobs)) throw malformed(board);
    return records(jobs).filter((j) => str(j.id) && str(j.title) && str(j.absolute_url)).map((j) => make(str(j.id), {
      title: str(j.title),
      company: str(j.company_name),
      // Office names such as "Ireland Locations" carry the country when the job location is only "Dublin".
      location: uniq([str(obj(j.location).name), ...records(j.offices).map((o) => str(o.name))]).join("; "),
      posted: isoDate(j.first_published) ?? isoDate(j.updated_at),
      url: str(j.absolute_url),
      text: htmlToText(str(j.content))
    }));
  }
  if (board.ats === "lever" || board.ats === "lever-eu") {
    if (!Array.isArray(data)) throw malformed(board);
    return records(data).filter((j) => str(j.id) && str(j.text) && str(j.hostedUrl)).map((j) => {
      const categories = obj(j.categories);
      const all = Array.isArray(categories.allLocations) ? categories.allLocations.map(str) : [];
      return make(str(j.id), {
        title: str(j.text),
        location: uniq([str(categories.location), ...all, str(j.country) === "IE" ? "Ireland" : str(j.country)]).join("; "),
        posted: isoDate(j.createdAt),
        url: str(j.hostedUrl),
        text: [str(j.descriptionPlain) || htmlToText(str(j.description)), ...records(j.lists).map((l) => `${str(l.text)}\n${htmlToText(str(l.content))}`), str(j.additionalPlain)].filter(Boolean).join("\n\n")
      });
    });
  }
  // Ashby
  const jobs = obj(data).jobs;
  if (!Array.isArray(jobs)) throw malformed(board);
  return records(jobs).filter((j) => str(j.id) && str(j.title) && str(j.jobUrl) && j.isListed !== false).map((j) => {
    const country = str(obj(obj(j.address).postalAddress).addressCountry);
    return make(str(j.id), {
      title: str(j.title),
      location: uniq([str(j.location), ...records(j.secondaryLocations).map((l) => str(l.location)), country]).join("; "),
      posted: isoDate(j.publishedAt),
      url: str(j.jobUrl),
      text: str(j.descriptionPlain) || htmlToText(str(j.descriptionHtml))
    });
  });
}

/** Likely board slugs for a company name, as in gem-hunter: "Acme Foods Ltd" gives acmefoods, acme-foods, acme. */
export function slugGuesses(name: string): string[] {
  const words = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
    .filter((w) => w && !["ltd", "limited", "plc", "dac", "inc", "llc", "the", "group", "ireland", "and"].includes(w));
  if (!words.length) return [];
  const out = [words.join(""), words.join("-")];
  if (words.length > 1) out.push(words[0]!);
  return [...new Set(out)].filter((s) => SLUG.test(s) && s.length >= 3);
}
