import type { SourceCard } from "../../gateway/cards.js";

export const jobsCard: SourceCard = {
  topics: ["labour", "business"],
  geo_levels: ["national", "county", "town"],
  time: { start: "live", end: "live", series: false, note: "Adverts open today on the configured boards; closed adverts are not kept." },
  cadence: "daily",
  dimensions: ["advert title", "employer", "location and county", "date posted", "role family", "duty phrases", "systems named"],
  join_keys: ["company_name", "county_name", "town_name", "date"],
  freshness: "Each employer board is read at most once every 6 hours; results carry retrieved_at.",
  auth: { required: false },
  examples: ["Which companies are advertising accounts payable or credit control roles near Dublin?", "What manual document duties and systems does this advert mention?"]
};
