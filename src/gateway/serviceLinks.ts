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
  "low pressure"
].join("|")})\\b`);
const WATER_SUBJECT = /\b(?:water|taps?|uisce eireann)\b/;
const WATER_HARD_DATA_TOPIC = /\b(?:monitoring station|water (?:quality|monitoring|levels?|pollution)|historical|history|archive|datasets?|statistics?|(?:outage )?records?)\b/;
const WATER_DATA_LOCATION = /\bwater (?:treatment|plant|works|pump)\b/;
const OTHER_UTILITY = /\b(?:electricity|electric|gas|power[- ](?:cut|outage|failure|supply)|power (?:is|was) off)\b/;
const WATER_STREET_NAME = /\bwater (?:street|st\.?|road|rd\.?|lane|ln\.?|avenue|ave\.?|place|pl\.?|drive|dr\.?|park|way|terrace|court)\b/g;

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
    && /^(?:[a-z'-]+ ){0,4}(?:street|st\.?|road|rd\.?|lane|ln\.?|avenue|ave\.?|place|pl\.?|drive|dr\.?|park|way|terrace|court)\b/.test(afterYear));
  if (historicalDate && !yearAddress && !localSupply) return false;
  const namedSupply = /\bwater (?:outage|supply)\b/.test(query);
  return utilityAt < 0 || utilityAt >= subjectAt || localSupply || namedSupply;
}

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
    matches: q => /\b(food|fsai|allergens?|baby formula|infant formula)\b/.test(q) && /\b(recall(?:s|ed)?|alerts?|warnings?)\b/.test(q),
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

export function serviceLinksFor(query?: string, records = serviceRecords) {
  const normalised = query?.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[’']s\b/g, " is").replace(/[’']t\b/g, " not");
  const matches = normalised === undefined ? records : records.filter(record => record.matches(normalised));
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
