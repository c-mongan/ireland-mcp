import { readFileSync } from "node:fs";
import { ToolError } from "../../gateway/errors.js";
import { ATS_IDS, assertSlug, type AtsId, type Board } from "./ats.js";

/**
 * Starter list: employers with offices in Ireland whose public boards answered on 2026-12-10.
 * It leans towards technology firms because those are the employers that use these systems.
 * Add your own with JOBS_BOARDS or JOBS_BOARDS_FILE.
 */
export const SEED_BOARDS: Board[] = [
  { ats: "greenhouse", slug: "stripe", company: "Stripe" },
  { ats: "greenhouse", slug: "mongodb", company: "MongoDB" },
  { ats: "greenhouse", slug: "intercom", company: "Intercom" },
  { ats: "greenhouse", slug: "toast", company: "Toast" },
  { ats: "greenhouse", slug: "datadog", company: "Datadog" },
  { ats: "greenhouse", slug: "okta", company: "Okta" },
  { ats: "greenhouse", slug: "twilio", company: "Twilio" },
  { ats: "greenhouse", slug: "qualtrics", company: "Qualtrics" },
  { ats: "greenhouse", slug: "klaviyo", company: "Klaviyo" },
  { ats: "greenhouse", slug: "pinterest", company: "Pinterest" },
  { ats: "greenhouse", slug: "gitlab", company: "GitLab" },
  { ats: "greenhouse", slug: "tines", company: "Tines" },
  { ats: "greenhouse", slug: "riotgames", company: "Riot Games" },
  { ats: "greenhouse", slug: "fivetran", company: "Fivetran" },
  { ats: "greenhouse", slug: "poppulo", company: "Poppulo" },
  { ats: "greenhouse", slug: "flipdish", company: "Flipdish" },
  { ats: "greenhouse", slug: "squarespace", company: "Squarespace" },
  { ats: "greenhouse", slug: "airbnb", company: "Airbnb" },
  { ats: "greenhouse", slug: "coinbase", company: "Coinbase" },
  { ats: "greenhouse", slug: "asana", company: "Asana" },
  { ats: "greenhouse", slug: "dropbox", company: "Dropbox" },
  { ats: "lever", slug: "cartrawler", company: "CarTrawler" },
  { ats: "ashby", slug: "workhuman", company: "Workhuman" },
  { ats: "ashby", slug: "wayflyer", company: "Wayflyer" },
  { ats: "personio", slug: "keelvar", company: "Keelvar" },
  { ats: "personio", slug: "teamwork", company: "Teamwork" }
];

/** Most boards one tool call will read. Each cold board is one polite request. */
export const MAX_BOARDS = 150;

/** Parses "greenhouse:stripe" or "lever:acme=Acme Foods" entries separated by commas or new lines. Lines starting with # are comments. */
export function parseBoards(text: string): Board[] {
  const boards: Board[] = [];
  for (const raw of text.split(/[\n,]/)) {
    const entry = raw.trim();
    if (!entry || entry.startsWith("#")) continue;
    const [ref = "", ...nameParts] = entry.split("=");
    const [ats = "", slug = ""] = ref.trim().split(/[:\s]+/);
    if (!(ATS_IDS as readonly string[]).includes(ats)) {
      throw new ToolError("NOT_CONFIGURED", `Unknown job board type "${ats}" in the configured board list.`, { hint: `Use one of: ${ATS_IDS.join(", ")}, written as type:board, for example greenhouse:stripe.` });
    }
    const company = nameParts.join("=").trim();
    boards.push({ ats: ats as AtsId, slug: assertSlug(slug), ...(company ? { company } : {}) });
  }
  return boards;
}

/** Seed boards plus JOBS_BOARDS (inline list) and JOBS_BOARDS_FILE (one per line). JOBS_SEED_BOARDS=false drops the seed. */
export function configuredBoards(env: Record<string, string | undefined>, readFile: (path: string) => string = (path) => readFileSync(path, "utf8")): Board[] {
  const extra: Board[] = [];
  if (env.JOBS_BOARDS?.trim()) extra.push(...parseBoards(env.JOBS_BOARDS));
  const file = env.JOBS_BOARDS_FILE?.trim();
  if (file) {
    let text: string;
    try {
      text = readFile(file);
    } catch {
      throw new ToolError("NOT_CONFIGURED", "The JOBS_BOARDS_FILE board list could not be read.", { hint: "Point JOBS_BOARDS_FILE at a readable text file with one type:board entry per line." });
    }
    extra.push(...parseBoards(text));
  }
  const seen = new Set<string>();
  return [...(env.JOBS_SEED_BOARDS === "false" ? [] : SEED_BOARDS), ...extra].filter((board) => {
    const key = `${board.ats}:${board.slug}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}
