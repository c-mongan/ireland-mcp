import { z } from "zod";
import { envelope, type SourceInfo } from "../../gateway/envelope.js";
import { ToolError } from "../../gateway/errors.js";
import { defineTool } from "../../gateway/module.js";
import snapshot from "./housing-2022.json" with { type: "json" };

const info: SourceInfo = {
  id: "data-gov-ie",
  name: "Central Statistics Office and Residential Tenancies Board",
  homepage: "https://data.cso.ie/table/GPIIA05",
  licence: "Creative Commons Attribution 4.0 (CC BY 4.0)",
  attribution: "CSO Ireland (GPIIA05 and HPA02) and RTB via CSO (RIA02). County figures combined and ratios calculated by Ireland MCP."
};

const method = [
  "Historical county indicators for 2022. They do not measure personal affordability.",
  "The CSO Frontier Series (GPIIA05) gives median annual gross and net household income in euro. It excludes households unmatched to administrative income records.",
  "HPA02 gives the median market price in euro for household buyers, all dwelling statuses, by execution date.",
  "RIA02 gives the RTB average monthly registered rent in euro across all bedroom counts and property types. It does not distinguish new and existing tenancies here.",
  "Price to income = median price / median gross income. Rent percentage = 12 × average monthly rent / median gross income × 100.",
  "These measures cover different populations."
].join(" ");

const countyName = z.string().trim().min(1).max(64);
const rows = snapshot.counties.map(({ county, gross_eur, net_eur, price_eur, rent_eur }) => ({
  county, gross_eur, net_eur, price_eur, rent_eur,
  price_to_income: Math.round(price_eur * 100 / gross_eur) / 100,
  rent_pct: Math.round(rent_eur * 12_000 / gross_eur) / 10
})).sort((a, b) => a.county.localeCompare(b.county, "en-IE"));

export const housingAffordability = defineTool({
  name: "datagov_housing_affordability",
  title: "Compare housing affordability by county in 2022",
  description: "Historical 2022 gross and net household income, sale prices and monthly rents in EUR. Ratios use gross income. Supply county or counties, or omit both for all 26 counties.",
  example: { counties: ["Cork", "Sligo"] },
  inputSchema: {
    county: countyName.optional().describe("One county name, e.g. Sligo."),
    counties: z.array(countyName).min(1).max(26).optional().describe("County names to compare, e.g. Cork and Sligo.")
  },
  handler: async ({ county, counties }) => {
    if (county && counties) throw new ToolError("BAD_ARGS", "Choose either county or counties.", {
      hint: "Use counties for a list of names or omit both inputs for all counties."
    });
    const requested = new Set((counties ?? (county ? [county] : [])).map(name => name.toLowerCase()));
    const selected = requested.size ? rows.filter(row => requested.has(row.county.toLowerCase())) : rows;
    if (requested.size && selected.length !== requested.size) {
      throw new ToolError("BAD_ARGS", "Unknown county in the 2022 housing comparison.", {
        hint: "Use county names from the Republic of Ireland: " + rows.map(row => row.county).join(", ") + "."
      });
    }
    return envelope(info, {
      url: info.homepage, cached: true, retrievedAt: new Date(snapshot.retrieved_at),
      data: {
        year: snapshot.year, counties: selected,
        sources: snapshot.sources.map(({ table, url }) => ({ table, url })),
        method, as_of: snapshot.as_of
      }
    });
  }
});
