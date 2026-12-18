import type { SourceCard } from "../../gateway/cards.js";

export const dataGovIeCard: SourceCard = {
  topics: ["civic", "environment", "transport", "housing", "economy", "health", "education", "public-finance"],
  geo_levels: ["national", "county", "local_authority", "point"],
  time: { start: "unknown", end: "present", series: true, note: "Per dataset; read each dataset's resources and dates." },
  cadence: "irregular",
  dimensions: ["dataset", "publisher organisation", "resource (format, datastore flag)", "datastore columns", "county housing costs and household income (2022)"],
  join_keys: ["dataset_id", "county_name", "local_authority_name"],
  freshness: "CKAN metadata as published; each dataset has its own modified date. Housing affordability uses a fixed 2022 snapshot.",
  auth: { required: false },
  examples: ["Compare house prices and rents against gross household income in Cork and Sligo in 2022", "Which public bodies publish bathing water or air quality data?", "Compare current and capital voted expenditure by department in 2026", "Check parking in Cork City using resource f4677dac-bb30-412e-95a8-d3c22134e3c0"],
  unknowns: { time: "Coverage varies by dataset and publisher." }
};