import { ToolError } from "./errors.js";

const WATER_ISSUE = new RegExp(`\\b(?:${[
  "outages?",
  "interruptions?",
  "interrupted",
  "disruptions?",
  "disrupted",
  "supply (?:issues?|updates?|problems?)",
  "no (?:running )?water",
  "without (?:running )?water",
  "no supply",
  "water off",
  "water cuts?",
  "(?:is|was|has been|been) off",
  "(?:cut|shut)[ -]+off",
  "(?:gone|turned|went) off",
  "(?:cutoff|shutoff)",
  "(?:is |was )?(?:unavailable|not available|not working|not (?:been )?running|not flowing|not on|stopped)",
  "taps? (?:(?:is|are|was|were|has been|have been|has run|have run|runs?|ran) )?dry",
  "dry[- ]taps?",
  "pressure (?:is )?low",
  "low pressure",
  "(?:water )?pressure",
  "boil(?:[- ]water)? (?:notices?|alerts?)",
  "boil water",
  "(?:safe|unsafe|ok|okay) to drink",
  "drinking water (?:notices?|warnings?|alerts?)"
].join("|")})\\b`);
const WATER_SUBJECT = /\b(?:water|taps?|uisce eireann)\b/;
// One street-suffix list for every address check, so "2024 Sample Close" reads like "2024 Sample Road".
const STREET_SUFFIX = "street|st|road|rd|lane|ln|avenue|ave|place|pl|drive|dr|park|way|terrace|court|close|crescent|grove|square|gardens|estate|mews|row|hill|quay|green|walk|heights|view|lawn|lawns|rise|manor|grange|vale|meadows|downs|wood|woods|glen|cottages|villas|hall|demesne|abbey|lodge|orchard|haven|brook|parade|wharf|cove";
// Water-data subjects (quality, monitoring, levels) are not supply questions. Research words such as
// "statistics" no longer block the handoff: search now runs beside the link on a sanitised query.
const WATER_HARD_DATA_TOPIC = /\b(?:monitoring station|water (?:quality|monitoring|levels?|pollution))\b/;
const WATER_DATA_LOCATION = /\bwater (?:treatment|plant|works|pump)\b/;
const OTHER_UTILITY = /\b(?:electricity|electric|gas|power[- ](?:cut|outage|failure|supply)|power (?:is|was) off)\b/;
const WATER_STREET_NAME = new RegExp(`\\bwater (?:${STREET_SUFFIX})\\b\\.?`, "g");

function isWaterSupplyIssue(query: string): boolean {
  if (!WATER_ISSUE.test(query)) return false;
  const withoutStreetNames = query.replace(WATER_STREET_NAME, "");
  const subjectAt = withoutStreetNames.search(WATER_SUBJECT);
  if (subjectAt < 0) return false;
  const utilityAt = withoutStreetNames.search(OTHER_UTILITY);
  const localSupply = /\b(?:my|our) (?:water|tap)\b/.test(query)
    || /\b(?:the )?taps?\b/.test(query)
    || /\bno (?:running )?water\b/.test(query);
  if (WATER_HARD_DATA_TOPIC.test(query)) return false;
  if (WATER_DATA_LOCATION.test(query) && !localSupply) return false;
  const historicalMatch = query.match(/\b(?:in|during|from|before|through) (?:19|20)\d{2}\b\s*(.*)/);
  const historicalDate = Boolean(historicalMatch);
  const afterYear = historicalMatch?.[1] ?? "";
  const yearAddress = Boolean(historicalMatch
    && !/^(?:on|at|near|in|around)\b/.test(afterYear)
    && new RegExp(`^(?:[a-z'-]+ ){0,4}(?:${STREET_SUFFIX})\\b`).test(afterYear));
  if (historicalDate && !yearAddress && !localSupply) return false;
  const namedSupply = /\bwater (?:outage|supply)\b/.test(query);
  return utilityAt < 0 || utilityAt >= subjectAt || localSupply || namedSupply;
}

const FOOD_SUBJECT = /\b(?:food|fsai|allergens?|allergy|baby formula|infant formula)\b/;
// Product-named recalls ("Is Brand X baby milk recalled?") without the word "food".
const FOOD_PRODUCT = /\b(?:milk|cheese|butter|chicken|meat|beef|pork|lamb|ham|sausages?|fish|salmon|eggs?|bread|chocolate|snacks?|cereal|sauce|peanuts?|nuts|flour|juice|yogh?urts?|salad|sandwich(?:es)?|soup|formula)\b/;

interface ServiceLink {
  id: string;
  task: string;
  publisher: string;
  url: string;
  coverage: string;
  last_link_check: string;
  access_mode: "link-only";
  guidance: string;
}

// Mark a broken link unreviewed and remove its static anchor until the destination is rechecked.
// These are publisher handoffs, not searchable notices, incidents or third-party directory entries.
export const serviceRecords: ReadonlyArray<{ reviewed: boolean; matches: (query: string) => boolean; link: ServiceLink }> = [
  {
    reviewed: true,
    matches: q => (FOOD_SUBJECT.test(q) && /\b(recall(?:s|ed)?|alerts?|warnings?)\b/.test(q))
      || (FOOD_PRODUCT.test(q) && /\brecall(?:s|ed)?\b/.test(q)),
    link: {
      id: "official-service:food-alerts",
      task: "Check FSAI food alerts",
      publisher: "Food Safety Authority of Ireland",
      url: "https://www.fsai.ie/news-and-alerts/food-alerts",
      coverage: "Food alerts published by the FSAI in Ireland",
      last_link_check: "2026-11-18",
      access_mode: "link-only",
      guidance: "Check the product and batch details on the publisher’s page. Ireland MCP does not check recall status or establish that a product is safe."
    }
  },
  {
    reviewed: true,
    matches: isWaterSupplyIssue,
    link: {
      id: "official-service:water-supply",
      task: "Check Uisce Éireann supply updates",
      publisher: "Uisce Éireann",
      url: "https://www.water.ie/help/supply",
      coverage: "Uisce Éireann public water supply in the Republic of Ireland",
      last_link_check: "2026-11-18",
      access_mode: "link-only",
      guidance: "Choose “Check your local supply” and enter your location on the publisher’s site. Ireland MCP does not check local supply status."
    }
  }
];

const normalise = (query: string) => query.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[’']s\b/g, " is").replace(/[’']t\b/g, " not");

function matching(query: string | undefined, records: typeof serviceRecords) {
  return query === undefined ? records : records.filter(record => record.matches(normalise(query)));
}

/** Reviewed links only, never throwing; for listings such as the catalogue that forward nothing upstream. */
export function reviewedServiceLinksFor(query?: string, records = serviceRecords) {
  return matching(query, records).filter(record => record.reviewed).map(record => record.link);
}

/** Whether any handoff (reviewed or pending) matches, so the raw query must not be forwarded. */
export function matchesServiceHandoff(query: string, records = serviceRecords): boolean {
  return matching(query, records).length > 0;
}

// Only these words may leave the server once a handoff matches. Everything else (addresses, place and
// product names, pronouns, batch codes) is dropped, so no personal classifier is needed.
const TOPIC_TERMS = new Set([
  "food", "foods", "recall", "recalls", "recalled", "alert", "alerts", "allergen", "allergens", "allergy",
  "fsai", "safety", "infant", "formula", "water", "drinking", "supply", "supplies", "outage", "outages",
  "interruption", "interruptions", "disruption", "disruptions", "boil", "notice", "notices", "quality",
  "pressure", "drink", "uisce", "eireann",
  "milk", "cheese", "butter", "chicken", "meat", "beef", "pork", "lamb", "ham", "fish", "salmon", "eggs",
  "bread", "chocolate", "cereal", "peanut", "peanuts", "nuts", "flour", "juice", "yoghurt", "yogurt",
  // Counties and cities are coarse enough to keep a data question's place filter.
  "carlow", "cavan", "clare", "cork", "donegal", "dublin", "galway", "kerry", "kildare", "kilkenny", "laois",
  "leitrim", "limerick", "longford", "louth", "mayo", "meath", "monaghan", "offaly", "roscommon", "sligo",
  "tipperary", "waterford", "westmeath", "wexford", "wicklow"
]);
// Multi-word research names that would otherwise be dropped as everyday words.
const RESEARCH_PHRASES = ["water services act", "food safety authority of ireland act"];
const RESEARCH_TERMS = new Set([
  // No everyday words such as "number", "count", "data", "policy", "bill", "act" or "history"
  // ("my account number", "an unpaid bill", "should I act?").
  "statistics", "statistic", "stats", "dataset", "datasets", "figures", "records", "historical",
  "trend", "trends", "regulation", "regulations", "legislation", "law", "laws",
  "statutory", "directive", "directives", "dail", "seanad", "oireachtas", "debate", "debates",
  "minister", "ministers", "committee", "committees", "parliamentary"
]);
// A year is kept only when it clearly reads as a date: after "in", "since", "during", "for" or a month and
// then at the end of the question or before a topic or research word, or right next to a research word
// ("statistics 2024"). A house, flat, phone or policy number is followed by other words, so it is dropped.
const DATE_CUE = "in|since|during|for|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const YEAR_TOKEN = /^(?:19|20)\d{2}$/;

function datedYears(words: string[]): Set<string> {
  const years = new Set<string>();
  const cue = new RegExp(`^(?:${DATE_CUE})$`);
  words.forEach((word, i) => {
    if (!YEAR_TOKEN.test(word)) return;
    const before = words[i - 1] ?? "";
    const after = words[i + 1];
    const besideResearch = RESEARCH_TERMS.has(before) || (after !== undefined && RESEARCH_TERMS.has(after));
    const datedEnd = cue.test(before) && (after === undefined || TOPIC_TERMS.has(after) || RESEARCH_TERMS.has(after));
    if (besideResearch || datedEnd) years.add(word);
  });
  return years;
}

/**
 * The sanitised text for search providers: allow-listed topic and research words plus dated years, in
 * order and de-duplicated. `research` is false when it has no research word (a year alone does not count).
 */
export function sanitisedQuery(query: string): { text: string; research: boolean } {
  const normalised = normalise(query);
  const words = normalised.split(/[^a-z0-9]+/).filter(Boolean);
  const years = datedYears(words);
  const kept: string[] = [];
  let research = false;
  for (const phrase of RESEARCH_PHRASES) {
    if (normalised.includes(phrase)) { kept.push(phrase); research = true; }
  }
  for (const word of words) {
    const isYear = years.has(word);
    if (!(TOPIC_TERMS.has(word) || RESEARCH_TERMS.has(word) || isYear) || kept.some((k) => k.split(" ").includes(word))) continue;
    // A year narrows a research query but is not research by itself ("water off today, 1 December 2026").
    if (RESEARCH_TERMS.has(word)) research = true;
    kept.push(word);
  }
  return { text: kept.join(" "), research };
}

/** The sanitised query beside a matched handoff, or undefined when only the link should be returned. */
export function providerQuery(query: string): string | undefined {
  const { text, research } = sanitisedQuery(query);
  return research ? text : undefined;
}

export function serviceLinksFor(query?: string, records = serviceRecords) {
  const matches = matching(query, records);
  const links = matches.filter(record => record.reviewed).map(record => record.link);
  if (query && matches.length && !links.length) throw new ToolError("NOT_FOUND", "The official service link is pending review.", {
    hint: "Check directly with the publisher. No recall or local supply status has been verified."
  });
  return links;
}

export function fetchServiceLink(id: string, records = serviceRecords) {
  const link = records.find(record => record.reviewed && record.link.id === id)?.link;
  if (!link) throw new ToolError("NOT_FOUND", "No reviewed official service link with that id.", {
    hint: "Check directly with the responsible publisher. A missing link is not evidence about a recall or water supply."
  });
  const { task, url, guidance, ...metadata } = link;
  return { id, title: task, url, text: guidance, metadata: { ...metadata, task, licence: null, attribution: link.publisher } };
}
