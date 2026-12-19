import { z } from "zod";
import { HOUR } from "../../gateway/context.js";
import { bound, envelope, type SourceInfo } from "../../gateway/envelope.js";
import { ToolError } from "../../gateway/errors.js";
import { defineTool, type SourceModule, type ToolContext } from "../../gateway/module.js";
import { ATS_IDS, HOST_GAP_MS, boardUrl, fallbackCompany, parseBoard, slugGuesses, type Advert, type AtsId, type Board } from "./ats.js";
import { MAX_BOARDS, configuredBoards } from "./boards.js";
import { jobsCard } from "./card.js";
import { companyKey, displayCompany, isAgency } from "./company.js";
import { readDisk, writeDisk } from "./diskCache.js";
import { extractDuties, extractSystems } from "./duties.js";
import { COUNTIES, DEFAULT_CENTRE, distanceKm, findPlace, isCounty, resolveLocation, type Place } from "./places.js";
import { FAMILY_IDS, ROLE_FAMILIES, customFamily, matchFamilies } from "./roles.js";
import { fold, scrubPii, snippet } from "./text.js";

// Source decisions, with the terms and robots.txt lines relied on: docs/jobs-hiring-signals.md
export const jobsInfo: SourceInfo = {
  id: "jobs",
  name: "Employer job boards (Greenhouse, Lever, Ashby, Personio, Teamtailor public feeds)",
  licence: "Not open data. Adverts belong to each employer; titles, dates, locations, links and short excerpts only.",
  attribution: "Job adverts published by each named employer on its own public job board. Follow the advert URL for the full text.",
  homepage: "https://github.com/c-mongan/ireland-mcp/blob/main/docs/jobs-hiring-signals.md"
};

/** Generic client name: no personal name, email or repository handle is sent to job boards. */
const USER_AGENT = "ireland-mcp-jobs/1.0 (job-board feed reader)";
const BOARD_TTL = 6 * HOUR;
const BOARD_TIMEOUT_MS = 20_000;
const BOARD_MAX_BYTES = 30 * 1024 * 1024;
const DEFAULT_DEADLINE_MS = 40_000;
const COVERAGE_NOTE =
  "Covers only employers whose public job boards are configured (JOBS_BOARDS). Indeed, IrishJobs.ie, Jobs.ie, LinkedIn, JobsIreland and EURES are not read: their terms or robots.txt rule out automated access, or no public feed exists. See docs/jobs-hiring-signals.md.";

const hostQueues = new Map<string, Promise<unknown>>();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs uncached requests to one host one at a time, with a gap between them. */
function politely<T>(host: string, gapMs: number, task: () => Promise<T>): Promise<T> {
  const previous = hostQueues.get(host) ?? Promise.resolve();
  const run = previous.then(task);
  hostQueues.set(host, run.then(() => undefined, () => undefined).then(() => (gapMs > 0 ? sleep(gapMs) : undefined)));
  return run;
}

function intEnv(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isInteger(n) && n >= 0 ? n : fallback;
}

interface BoardLoad {
  adverts: Advert[];
  cached: boolean;
  stale: boolean;
}

/** One board's adverts through the disk cache (when JOBS_CACHE_DIR is set), the gateway cache, then a polite request. */
async function loadBoard(board: Board, ctx: ToolContext): Promise<BoardLoad> {
  const url = boardUrl(board);
  const key = `jobs:board:v1:${board.ats}:${board.slug.toLowerCase()}`;
  const dir = ctx.env.JOBS_CACHE_DIR?.trim() || undefined;
  // The cached copy may have been read before the board was given a company name in JOBS_BOARDS.
  const named = (adverts: Advert[]) => (board.company ? adverts.map((advert) => (advert.company === fallbackCompany(board.slug) ? { ...advert, company: board.company! } : advert)) : adverts);
  const onDisk = await readDisk<Advert[]>(dir, key, ctx.now().getTime());
  if (onDisk) return { adverts: named(onDisk), cached: true, stale: false };
  const result = await ctx.cache.getOrLoad<Advert[]>(key, BOARD_TTL, async () => {
    const body = await politely(new URL(url).host, intEnv(ctx.env.JOBS_REQUEST_GAP_MS, HOST_GAP_MS), () =>
      ctx.http.text(url, {
        headers: { "user-agent": USER_AGENT, accept: board.ats === "personio" || board.ats === "teamtailor" ? "application/xml, text/xml, application/rss+xml" : "application/json" },
        timeoutMs: BOARD_TIMEOUT_MS,
        maxBytes: BOARD_MAX_BYTES,
        label: `${board.ats}:${board.slug}`
      })
    );
    // Parsing scrubs contact details, so nothing personal reaches either cache.
    const adverts = parseBoard(board, body);
    await writeDisk(dir, key, adverts, ctx.now().getTime() + BOARD_TTL);
    return adverts;
  });
  return { adverts: named(result.value), cached: result.cached, stale: result.stale };
}

interface Skipped {
  board: string;
  reason: string;
}

interface Loaded {
  adverts: Advert[];
  boardsRead: number;
  skipped: Skipped[];
  cached: boolean;
  stale: boolean;
}

/**
 * Reads many boards with a shared deadline. A board that fails or is still loading is listed in `skipped`
 * and never fails the call; slow boards keep loading into the cache so a repeat call finds them.
 */
async function loadBoards(boards: Board[], ctx: ToolContext, options: { quietNotFound?: boolean } = {}): Promise<Loaded> {
  const deadlineMs = intEnv(ctx.env.JOBS_DEADLINE_MS, DEFAULT_DEADLINE_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"pending">((resolve) => {
    timer = setTimeout(() => resolve("pending"), deadlineMs);
  });
  const settled = await Promise.all(boards.map(async (board) => {
    const load = loadBoard(board, ctx).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
    return { board, outcome: await Promise.race([load, deadline]) };
  }));
  clearTimeout(timer);
  const out: Loaded = { adverts: [], boardsRead: 0, skipped: [], cached: settled.length > 0, stale: false };
  for (const { board, outcome } of settled) {
    const name = `${board.ats}:${board.slug}`;
    if (outcome === "pending") {
      out.skipped.push({ board: name, reason: "Still loading when the time limit was reached. Call again: finished boards are cached." });
    } else if (!outcome.ok) {
      const error = outcome.error instanceof ToolError ? outcome.error : undefined;
      if (error?.code === "NOT_FOUND" && options.quietNotFound) continue;
      out.skipped.push({ board: name, reason: error ? `${error.code}: ${error.message}` : "UPSTREAM_DOWN: unexpected failure reading this board." });
    } else {
      out.boardsRead += 1;
      out.adverts.push(...outcome.value.adverts);
      out.cached &&= outcome.value.cached;
      out.stale ||= outcome.value.stale;
    }
  }
  if (out.boardsRead === 0) out.cached = false;
  return out;
}

function boardsFor(ctx: ToolContext, sources: readonly AtsId[] | undefined): Board[] {
  const all = configuredBoards(ctx.env);
  const wanted = sources?.length ? all.filter((board) => sources.includes(board.ats)) : all;
  if (!wanted.length) {
    throw new ToolError("NOT_CONFIGURED", "No job boards are configured for the requested sources.", {
      hint: "Set JOBS_BOARDS (for example greenhouse:stripe,lever:cartrawler) or drop the sources filter. jobs_list_sources shows what is configured."
    });
  }
  return wanted.slice(0, MAX_BOARDS);
}

const locationShape = {
  location: z.string().trim().min(2).max(60).optional().describe("County or town in Ireland, e.g. Dublin, Cork, Sandyford. Default: all of Ireland."),
  posted_within_days: z.number().int().min(1).max(365).optional().describe("Only adverts first published in the last N days. Default: every advert still open."),
  within_km: z.number().min(1).max(300).optional().describe("Only adverts within this distance of `near`. Adverts with no recognisable town are left out."),
  near: z.string().trim().min(2).max(60).optional().describe(`Centre for within_km: a town or county. Default ${DEFAULT_CENTRE} (Dublin 14).`),
  sources: z.array(z.enum(ATS_IDS)).max(ATS_IDS.length).optional().describe("Limit to these board types. Default: all configured.")
};

interface PlaceFilter {
  location?: string | undefined;
  posted_within_days?: number | undefined;
  within_km?: number | undefined;
  near?: string | undefined;
}

interface Located {
  advert: Advert;
  county: string | null;
  place: Place | null;
  distance_km: number | null;
}

interface FilterResult {
  kept: Located[];
  outside_ireland: number;
  undated: number;
  no_town: number;
  applied: Record<string, unknown>;
}

/** Applies the Ireland, place, date and distance filters shared by every list tool. */
function filterAdverts(adverts: readonly Advert[], args: PlaceFilter, ctx: ToolContext): FilterResult {
  const wantedPlace = args.location ? findPlace(args.location) : undefined;
  const allIreland = args.location !== undefined && /^(?:all )?(?:of )?(?:ireland|republic of ireland|nationwide|national)$/i.test(args.location.trim());
  if (args.location && !wantedPlace && !allIreland) {
    throw new ToolError("BAD_ARGS", `"${args.location}" is not a county or town this tool knows.`, { hint: `Use a county (${COUNTIES.slice(0, 6).join(", ")}, ...) or a larger town, or leave location out for all of Ireland.` });
  }
  if (args.near && args.within_km === undefined) throw new ToolError("BAD_ARGS", "near needs within_km.", { hint: "Add within_km, for example { near: \"Dundrum\", within_km: 15 }." });
  const centre = args.within_km !== undefined ? findPlace(args.near ?? DEFAULT_CENTRE) : undefined;
  if (args.within_km !== undefined && !centre) throw new ToolError("BAD_ARGS", `"${args.near}" is not a county or town this tool knows.`, { hint: "Use a larger town or a county name for near." });
  const byCounty = args.location !== undefined && !allIreland && isCounty(args.location);
  const since = args.posted_within_days !== undefined ? new Date(ctx.now().getTime() - args.posted_within_days * 24 * HOUR).toISOString().slice(0, 10) : undefined;

  const result: FilterResult = {
    kept: [], outside_ireland: 0, undated: 0, no_town: 0,
    applied: {
      location: wantedPlace && !allIreland ? (byCounty ? `County ${wantedPlace.county}` : wantedPlace.name) : "All of Ireland",
      ...(since ? { posted_on_or_after: since } : {}),
      ...(centre ? { within_km: args.within_km, of: centre.name } : {})
    }
  };
  for (const advert of adverts) {
    const where = resolveLocation(advert.location);
    if (!where.inIreland) {
      result.outside_ireland += 1;
      continue;
    }
    if (wantedPlace && !allIreland && (byCounty ? where.county !== wantedPlace.county : where.place?.name !== wantedPlace.name)) continue;
    if (since) {
      if (!advert.posted) {
        result.undated += 1;
        continue;
      }
      if (advert.posted < since) continue;
    }
    let distance: number | null = null;
    if (centre) {
      if (!where.place) {
        result.no_town += 1;
        continue;
      }
      distance = Math.round(distanceKm(centre, where.place) * 10) / 10;
      if (distance > args.within_km!) continue;
    }
    result.kept.push({ advert, county: where.county, place: where.place, distance_km: distance });
  }
  return result;
}

const byNewest = (a: Located, b: Located) => (b.advert.posted ?? "").localeCompare(a.advert.posted ?? "") || a.advert.company.localeCompare(b.advert.company);

function publicAdvert(item: Located): Record<string, unknown> {
  const { advert } = item;
  return {
    id: advert.id,
    title: advert.title,
    company: advert.company,
    location: advert.location,
    county: item.county,
    ...(item.distance_km !== null ? { distance_km: item.distance_km } : {}),
    posted: advert.posted,
    snippet: snippet(advert.text, 200),
    url: advert.url,
    source: advert.source
  };
}

function coverage(loaded: Loaded, configured: number, filtered: FilterResult): Record<string, unknown> {
  return {
    boards_configured: configured,
    boards_read: loaded.boardsRead,
    adverts_read: loaded.adverts.length,
    outside_ireland: filtered.outside_ireland,
    ...(filtered.undated ? { left_out_undated: filtered.undated } : {}),
    ...(filtered.no_town ? { left_out_no_town: filtered.no_town } : {}),
    ...(loaded.skipped.length ? { skipped: loaded.skipped.slice(0, 20), skipped_total: loaded.skipped.length } : {}),
    note: COVERAGE_NOTE
  };
}

/** True when two employer keys are the same or one is the other plus extra words ("stripe" and "stripe payments"). */
function sameCompany(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

const feedUrl = (boards: Board[]) => (boards[0] ? boardUrl(boards[0]) : jobsInfo.homepage);

export const jobsModule: SourceModule = {
  info: jobsInfo,
  summary: "Company hiring signals from public employer job boards: who is advertising manual office roles (accounts payable, order entry, data entry, credit control, customs, document control, tenders, office admin).",
  domain: "economy",
  card: jobsCard,
  coverage: "Adverts open today on the configured public employer boards (Greenhouse, Lever, Ashby, Personio, Teamtailor), filtered to Ireland. Not a full view of the Irish jobs market: the large job sites do not permit automated access. Company-level only; contact names, emails and phone numbers are removed.",
  tools: [
    defineTool({
      name: "jobs_hiring_signals",
      title: "Rank companies by open manual office roles",
      description: "Companies in Ireland ranked by how many open adverts match manual office role families (accounts payable, accounts assistant, credit control, order entry, data entry, customs entries, document control, tender coordination, office admin). Returns each company's matching roles with dates, locations and links. Company-level market research only: no people data. Covers only the configured public employer boards.",
      inputSchema: {
        role_families: z.array(z.enum(FAMILY_IDS)).min(1).max(FAMILY_IDS.length).optional().describe(`Families to count. Default: all. One of ${FAMILY_IDS.join(", ")}.`),
        extra_keywords: z.array(z.string().trim().min(3).max(60)).max(20).optional().describe("Extra job-title phrases counted as a 'custom' family, e.g. [\"stock controller\", \"claims assessor\"]."),
        ...locationShape,
        include_agencies: z.boolean().optional().describe("Keep recruitment agencies in the ranking. Default false: they advertise for unnamed clients."),
        roles_per_company: z.number().int().min(1).max(20).optional().describe("Roles listed per company. Default 5."),
        limit: z.number().int().min(1).max(100).optional().describe("Companies returned. Default 10, max 100.")
      },
      example: { role_families: ["accounts_payable", "credit_control"], location: "Dublin", posted_within_days: 14, limit: 10 },
      async handler(args, ctx) {
        const boards = boardsFor(ctx, args.sources);
        const families = args.role_families ?? [...FAMILY_IDS];
        const custom = args.extra_keywords?.length ? customFamily(args.extra_keywords) : undefined;
        const loaded = await loadBoards(boards, ctx);
        const filtered = filterAdverts(loaded.adverts, args, ctx);

        interface Group { names: string[]; items: Array<{ item: Located; families: string[] }>; seen: Set<string> }
        const groups = new Map<string, Group>();
        let agencies = 0;
        for (const item of filtered.kept) {
          const matched = matchFamilies(item.advert.title, families, custom);
          if (!matched.length) continue;
          if (!args.include_agencies && isAgency(item.advert.company)) {
            agencies += 1;
            continue;
          }
          const key = companyKey(item.advert.company) || fold(item.advert.company);
          const group = groups.get(key) ?? { names: [], items: [], seen: new Set<string>() };
          groups.set(key, group);
          group.names.push(item.advert.company);
          // The same role listed twice (two boards, or reposted) counts once.
          const duplicate = `${fold(item.advert.title)}|${item.place?.name ?? fold(item.advert.location)}`;
          if (group.seen.has(duplicate)) continue;
          group.seen.add(duplicate);
          group.items.push({ item, families: matched });
        }

        const perCompany = args.roles_per_company ?? 5;
        const ranked = [...groups.values()].map((group) => {
          const counts: Record<string, number> = {};
          for (const { families: matched } of group.items) for (const id of matched) counts[id] = (counts[id] ?? 0) + 1;
          const sorted = [...group.items].sort((a, b) => byNewest(a.item, b.item));
          const variants = [...new Set(group.names)];
          return {
            company: displayCompany(group.names),
            ...(variants.length > 1 ? { name_variants: variants } : {}),
            matching_adverts: group.items.length,
            families: counts,
            latest_posted: sorted[0]?.item.advert.posted ?? null,
            locations: [...new Set(sorted.map(({ item }) => item.place?.name ?? item.county ?? item.advert.location))].slice(0, 6),
            roles: sorted.slice(0, perCompany).map(({ item, families: matched }) => ({
              title: item.advert.title,
              families: matched,
              posted: item.advert.posted,
              location: item.advert.location,
              ...(item.distance_km !== null ? { distance_km: item.distance_km } : {}),
              url: item.advert.url,
              id: item.advert.id
            }))
          };
        }).sort((a, b) => b.matching_adverts - a.matching_adverts || Object.keys(b.families).length - Object.keys(a.families).length || (b.latest_posted ?? "").localeCompare(a.latest_posted ?? "") || a.company.localeCompare(b.company));

        const { items, truncated } = bound(ranked, args.limit ?? 10);
        return envelope(jobsInfo, {
          url: feedUrl(boards),
          cached: loaded.cached,
          stale: loaded.stale,
          truncated,
          data: {
            companies: items,
            total_companies: ranked.length,
            total_matching_adverts: ranked.reduce((sum, company) => sum + company.matching_adverts, 0),
            role_families: [...families, ...(custom ? ["custom"] : [])],
            filters: filtered.applied,
            ...(agencies ? { agency_adverts_left_out: agencies } : {}),
            coverage: coverage(loaded, boards.length, filtered)
          }
        });
      }
    }),
    defineTool({
      name: "jobs_search",
      title: "Search job adverts in Ireland",
      description: "Search open job adverts in Ireland on the configured public employer boards by keywords, place, age and distance. Returns title, company, location, date posted, a short excerpt, URL and source. Matches the whole phrase in the title or advert text, or every word in the title.",
      inputSchema: {
        keywords: z.string().trim().min(2).max(100).describe("Words to find, e.g. accounts payable."),
        ...locationShape,
        limit: z.number().int().min(1).max(100).optional().describe("Adverts returned, newest first within each match level. Default 20, max 100.")
      },
      example: { keywords: "accounts payable", location: "Dublin", posted_within_days: 14 },
      async handler(args, ctx) {
        const boards = boardsFor(ctx, args.sources);
        const phrase = fold(args.keywords);
        const words = phrase.split(" ").filter(Boolean);
        if (!words.length) throw new ToolError("BAD_ARGS", "keywords must contain letters or digits.");
        const loaded = await loadBoards(boards, ctx);
        const filtered = filterAdverts(loaded.adverts, args, ctx);
        const hits = filtered.kept.map((item) => {
          const title = ` ${fold(item.advert.title)} `;
          const score = title.includes(` ${phrase} `) ? 3 : words.every((w) => title.includes(` ${w} `)) ? 2 : ` ${fold(item.advert.text)} `.includes(` ${phrase} `) ? 1 : 0;
          return { item, score };
        }).filter((hit) => hit.score > 0).sort((a, b) => b.score - a.score || byNewest(a.item, b.item));
        const { items, truncated } = bound(hits, args.limit ?? 20);
        return envelope(jobsInfo, {
          url: feedUrl(boards),
          cached: loaded.cached,
          stale: loaded.stale,
          truncated,
          data: {
            adverts: items.map(({ item, score }) => ({ ...publicAdvert(item), match: score >= 2 ? "title" : "text" })),
            total: hits.length,
            filters: { keywords: args.keywords, ...filtered.applied },
            coverage: coverage(loaded, boards.length, filtered)
          }
        });
      }
    }),
    defineTool({
      name: "jobs_company_adverts",
      title: "List one company's open adverts",
      description: "Every open advert found for one named company: on the configured boards, and on a public board guessed from the company name (Greenhouse, Lever, Ashby, Personio, Teamtailor). Guessed boards are marked so you can check they belong to the employer and add them to JOBS_BOARDS.",
      inputSchema: {
        company: z.string().trim().min(2).max(80).describe("Company name, e.g. CarTrawler."),
        ireland_only: z.boolean().optional().describe("Only adverts located in Ireland. Default true."),
        discover: z.boolean().optional().describe("Also try boards named after the company. Default true."),
        limit: z.number().int().min(1).max(200).optional().describe("Adverts returned, newest first. Default 50, max 200.")
      },
      example: { company: "CarTrawler" },
      async handler(args, ctx) {
        const wanted = companyKey(args.company);
        if (!wanted) throw new ToolError("BAD_ARGS", "Give a company name with at least one distinctive word.");
        const configured = configuredBoards(ctx.env).slice(0, MAX_BOARDS);
        const known = configured.filter((board) => sameCompany(companyKey(board.company ?? board.slug.replace(/-/g, " ")), wanted) || slugGuesses(args.company).includes(board.slug));
        const knownKeys = new Set(configured.map((board) => `${board.ats}:${board.slug}`));
        const guesses: Board[] = args.discover === false ? [] : ATS_IDS.flatMap((ats) => slugGuesses(args.company).map((slug) => ({ ats, slug }))).filter((board) => !knownKeys.has(`${board.ats}:${board.slug}`));
        const [fromConfigured, fromGuesses] = await Promise.all([loadBoards(known, ctx), loadBoards(guesses, ctx, { quietNotFound: true })]);
        const guessedIds = new Set<string>();
        const boardsFound = new Set<string>();
        const matching: Advert[] = [];
        const boardOf = (advert: Advert) => advert.id.split(":").slice(0, 2).join(":");
        for (const advert of fromConfigured.adverts) {
          matching.push(advert);
          boardsFound.add(boardOf(advert));
        }
        for (const advert of fromGuesses.adverts) {
          // Lever, Ashby and Personio feeds carry no employer name, so the advert shows the board name instead.
          const unnamed = companyKey(advert.company) === companyKey((advert.id.split(":")[1] ?? "").replace(/-/g, " "));
          // A guessed feed that names a different employer (Greenhouse, Teamtailor) is someone else's board.
          if (!unnamed && !sameCompany(companyKey(advert.company), wanted)) continue;
          matching.push(unnamed ? { ...advert, company: args.company } : advert);
          guessedIds.add(advert.id);
          boardsFound.add(boardOf(advert));
        }
        const located = matching.map((advert) => {
          const where = resolveLocation(advert.location);
          return { item: { advert, county: where.county, place: where.place, distance_km: null } satisfies Located, inIreland: where.inIreland };
        });
        const kept = located.filter((entry) => args.ireland_only === false || entry.inIreland).map((entry) => entry.item).sort(byNewest);
        if (!matching.length) {
          // A board that failed or timed out is not evidence that the company has no board.
          const unread = [...fromConfigured.skipped, ...fromGuesses.skipped];
          if (unread.length) {
            throw new ToolError("UPSTREAM_DOWN", `Could not finish looking for "${args.company}": ${unread.length} board(s) did not answer (${unread.slice(0, 5).map((skip) => skip.board).join(", ")}).`, {
              hint: "Call again in a minute: boards that finish loading are cached."
            });
          }
          throw new ToolError("NOT_FOUND", `No public job board was found for "${args.company}".`, {
            hint: "The company may advertise only on sites this tool does not read, or use a board under another name. If you know its board, add it to JOBS_BOARDS as type:board (for example greenhouse:acme)."
          });
        }
        const { items, truncated } = bound(kept, args.limit ?? 50);
        const guessedBoards = [...boardsFound].filter((board) => !knownKeys.has(board));
        return envelope(jobsInfo, {
          url: feedUrl(known.length ? known : guesses),
          cached: (known.length === 0 || fromConfigured.cached) && (guessedIds.size === 0 || fromGuesses.cached),
          stale: fromConfigured.stale || fromGuesses.stale,
          truncated,
          data: {
            company: displayCompany(matching.map((advert) => advert.company)),
            adverts: items.map((item) => ({ ...publicAdvert(item), ...(guessedIds.has(item.advert.id) ? { board_guessed: true } : {}) })),
            total: kept.length,
            ...(args.ireland_only === false ? {} : { outside_ireland: located.length - kept.length }),
            boards: [...boardsFound],
            ...(guessedBoards.length ? { guessed_boards: guessedBoards, guessed_note: "These boards were found by name. Check an advert URL belongs to this employer before relying on them, then add them to JOBS_BOARDS." } : {}),
            coverage_note: COVERAGE_NOTE
          }
        });
      }
    }),
    defineTool({
      name: "jobs_get_advert",
      title: "Read one advert and extract manual duties",
      description: "Full text of one advert (by id from another jobs tool), with the duty phrases that point to manual document work (\"enter orders\", \"match invoices\", \"chase paperwork\") and the business systems it names (Sage, Xero, SAP, Intact and others). Pass text instead of id to analyse advert text you already have. Contact names, emails and phone numbers are removed.",
      inputSchema: {
        id: z.string().trim().min(5).max(200).optional().describe("Advert id from jobs_search, jobs_hiring_signals or jobs_company_adverts, e.g. lever:cartrawler:81372d81."),
        text: z.string().trim().min(40).max(20_000).optional().describe("Advert text to analyse instead of an id."),
        max_chars: z.number().int().min(200).max(12_000).optional().describe("Advert text returned. Default 4000.")
      },
      example: { id: "greenhouse:stripe:8442867" },
      async handler(args, ctx) {
        if ((args.id === undefined) === (args.text === undefined)) throw new ToolError("BAD_ARGS", "Give either id or text, not both.", { hint: "Use an id from jobs_search, or paste advert text into text." });
        const maxChars = args.max_chars ?? 4000;
        if (args.text !== undefined) {
          const text = scrubPii(args.text);
          return envelope(jobsInfo, {
            url: jobsInfo.homepage,
            data: { source: "supplied text", duties: extractDuties(text), systems: extractSystems(text), text: text.slice(0, maxChars), text_truncated: text.length > maxChars }
          });
        }
        const [ats = "", slug = "", ...rest] = args.id!.split(":");
        if (!(ATS_IDS as readonly string[]).includes(ats) || !slug || !rest.length) {
          throw new ToolError("BAD_ARGS", `"${args.id}" is not an advert id.`, { hint: "Ids look like greenhouse:stripe:8442867. Take one from jobs_search or jobs_hiring_signals." });
        }
        const board = configuredBoards(ctx.env).find((b) => b.ats === ats && b.slug === slug.toLowerCase()) ?? { ats: ats as AtsId, slug };
        const loaded = await loadBoard(board, ctx);
        const advert = loaded.adverts.find((a) => a.id === args.id);
        if (!advert) throw new ToolError("NOT_FOUND", `Advert ${args.id} is no longer on ${ats}:${slug}.`, { hint: "It may have closed. Run jobs_company_adverts or jobs_search again for current ids." });
        const where = resolveLocation(advert.location);
        return envelope(jobsInfo, {
          url: advert.url,
          cached: loaded.cached,
          stale: loaded.stale,
          data: {
            id: advert.id,
            title: advert.title,
            company: advert.company,
            location: advert.location,
            county: where.county,
            posted: advert.posted,
            url: advert.url,
            source: advert.source,
            role_families: matchFamilies(advert.title, FAMILY_IDS),
            duties: extractDuties(advert.text),
            systems: extractSystems(advert.text),
            text: advert.text.slice(0, maxChars),
            text_truncated: advert.text.length > maxChars
          }
        });
      }
    }),
    defineTool({
      name: "jobs_list_sources",
      title: "Show job sources, boards and role families",
      description: "Which job sources this server reads and which it does not (with the reason), the employer boards configured, and the built-in role families with their title phrases. No network call.",
      inputSchema: {},
      async handler(_args, ctx) {
        const boards = configuredBoards(ctx.env);
        return envelope(jobsInfo, {
          url: jobsInfo.homepage,
          data: {
            read: ATS_IDS.map((ats) => ({ source: ats, key_needed: false, boards: boards.filter((b) => b.ats === ats).map((b) => b.slug) })),
            not_read: NOT_READ,
            boards_configured: boards.length,
            add_boards: "Set JOBS_BOARDS (comma separated) or JOBS_BOARDS_FILE (one per line) with type:board entries, e.g. greenhouse:acme=Acme Foods.",
            role_families: ROLE_FAMILIES.map((family) => ({ id: family.id, label: family.label, title_phrases: family.title.length, examples: family.title.slice(0, 4) }))
          }
        });
      }
    })
  ]
};

/** Sources checked and left out, with the reason. Kept next to the code so the tool can explain its own gaps. */
export const NOT_READ = [
  { source: "Indeed", reason: "Terms prohibit automated access; search pages answer HTTP 403 to non-browser clients." },
  { source: "IrishJobs.ie and Jobs.ie", reason: "Terms require prior written permission to use the content; robots.txt disallows the search and RSS paths." },
  { source: "LinkedIn", reason: "User Agreement prohibits bots and scraping; robots.txt disallows everything." },
  { source: "JobsIreland.ie", reason: "No public API, feed or open dataset; terms could not be read. Ask the Department of Social Protection before automating." },
  { source: "EURES", reason: "No public vacancy API for third parties was found; the portal search is a browser application." },
  { source: "Adzuna API", reason: "No Ireland country code, and its terms need written agreement for sales prospecting or lead generation." },
  { source: "Careerjet partner API", reason: "Covers Ireland, but its terms bar research and market-intelligence use; a paid Job Data API exists." },
  { source: "SmartRecruiters Posting API", reason: "Documented as public, but robots.txt on the API host disallows all generic clients." },
  { source: "Workable public jobs API", reason: "Allowed by its documentation; not built yet because no Irish employer board was verified." }
] as const;
