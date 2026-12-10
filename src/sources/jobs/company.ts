import { fold } from "./text.js";

/** Legal forms and filler that do not distinguish one employer from another. */
const SUFFIXES = new Set([
  "ltd", "limited", "plc", "dac", "clg", "uc", "ulc", "teo", "teoranta", "llc", "llp", "lp", "inc", "incorporated", "corp", "corporation", "co",
  "company", "gmbh", "bv", "sa", "sarl", "ag", "nv", "group", "holdings", "holding", "international", "global", "worldwide",
  "ireland", "irl", "eire", "ie", "uk", "europe", "emea", "eu", "the", "t a", "ta"
]);

/**
 * Key that groups spelling variants of one employer: "Musgrave Group Ltd.", "Musgrave" and
 * "MUSGRAVE LIMITED (Ireland)" all give "musgrave". Returns "" when nothing distinctive is left.
 */
export function companyKey(name: string): string {
  const base = fold(name.replace(/\([^)]*\)/g, " ").replace(/\b(?:t\/a|trading as)\b.*$/i, " "));
  const words = base.split(" ").filter(Boolean);
  const kept = words.filter((w) => !SUFFIXES.has(w));
  // A name made only of generic words ("The Ireland Group") keeps its words so it is not merged with others.
  return (kept.length ? kept : words).join(" ");
}

/** The most common spelling among variants; ties go to the shortest. */
export function displayCompany(variants: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const v of variants) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))[0]?.[0] ?? "";
}

/** Recruitment agencies advertise for unnamed clients, so their advert counts say little about one employer. */
const AGENCY = /\b(recruit(?:ment|ers?|ing)?|staffing|personnel|talent (?:solutions|partners|acquisition partners)|resourcing|search (?:and|&) selection|executive search|employment agency|manpower|adecco|randstad|hays|cpl|sigmar|morgan mckinley|brightwater|osborne|frs recruitment|excel recruitment|icds|collins mcnicholas|lincoln recruitment|abrivia|eden recruitment|cregg|orange recruitment|robert walters|michael page|page personnel|reed|principle hr|rsm hr|hrm|berkley|mason alexander|azon|quest recruitment|allen recruitment|clark recruitment|ics recruitment|noel group|staffline|servisource|pe global|wallace myers|ac(?:c)?ountancy solutions|barden|accpro|lex consultancy|sanderson|three q|stelfox|elk recruitment|next generation|firstaff|careerwise|hero recruitment|matrix recruitment|hunter savage|vantage resources|agency)\b/i;

export function isAgency(name: string): boolean {
  return AGENCY.test(name);
}
