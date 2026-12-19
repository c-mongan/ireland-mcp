#!/usr/bin/env node
// Live sanity check: one real upstream call per source. Not run in unit tests; used locally and by the nightly live-smoke workflow.
// Usage: npm run build && npm run live:sanity [-- --json]
// Surface: by default every case goes through the lean meta tools (ireland_call {source, operation, args});
// EVAL_TOOLSETS=all calls the typed tools directly instead. Either way it is a real MCP client round trip.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createContext } from "../dist/src/gateway/context.js";
import { createAppServer } from "../dist/src/registry.js";
import { assessSmokeResult, exitCode, ntaSummarySample, optionalLegalCases, publicSourceCases, smokeDiagnosticsMarkdown } from "./live-sanity-policy.mjs";
import { assessResult } from "./live-result.mjs";

const year = new Date().getUTCFullYear();
const CASES = [
  ...publicSourceCases,
  ["ncse", "ncse_search_datasets", { query: "school allocations", limit: 2 }, (d) => d.datasets?.length > 0],
  ["cso", "cso_area_profile", { area: "Galway" }, (d) => d.census?.length > 0],
  ["world-bank", "worldbank_get_indicator", { indicator: "SP.POP.TOTL", last: 2 }, (d) => d.observations?.[0]?.value > 5_000_000],
  [
    "eurostat",
    "eurostat_get_data",
    { dataset: "demo_pjan", filters: { sex: ["T"], age: ["TOTAL"], unit: ["NR"], time: ["2024"] }, limit: 3 },
    (d) => d.rows?.[0]?.value > 5_000_000
  ],
  ["ecb", "ecb_exchange_rate", { currency: "USD", lastNObservations: 3 }, (d) => d.observations?.length > 0],
  ["pobal", "pobal_deprivation_search", { query: "Galvone", limit: 3 }, (d) => d.areas?.some((a) => a.ed_id === "128020")],
  ["oireachtas", "oireachtas_search_bills", { query: "housing", limit: 3 }, (d) => JSON.stringify(d).length > 50],
  ["oireachtas", "oireachtas_get_bill", { act_year: 2018, act_no: 7, limit: 3 }, (d) => d.bill === "2018/10" && d.act?.number === 7],
  ["eu-law", "eu_law_lookup", { celex: "32016R0679" }, (d) => d.documents?.[0]?.type === "REG"],
  ["geohive", "geohive_boundaries_at_point", { lat: 53.3498, lon: -6.2603 }, (d) => d.county?.name],
  ["geohive", "geohive_locate", { name: "An Daingean" }, (d) => d.places?.some((p) => p.county === "Kerry")],
  ["wikidata", "wikidata_entity", { qid: "Q27" }, (d) => d.qid === "Q27" && d.label],
  ["data-gov-ie", "datagov_search_datasets", { query: "population", limit: 3 }, (d) => d.total > 0],
  ["data-gov-ie", "datagov_housing_affordability", {}, (d) => d.year === 2022 && d.counties?.length === 26 && d.sources?.length === 3],
  ["data-gov-ie", "datagov_voted_expenditure", { year: 2026 }, (d) => d.year === 2026 && d.unit === "EUR" && d.departments?.length > 0 && d.gross_eur === d.current_eur + d.capital_eur],
  ["data-gov-ie", "datagov_query_datastore", { resource_id: "f4677dac-bb30-412e-95a8-d3c22134e3c0", limit: 30 }, (d) => d.records?.length > 0 && Array.isArray(d.outdated_identifiers) && d.records.every((r) => typeof r.name === "string" && (r.free_spaces === null || (r.free_spaces >= 0 && r.free_spaces <= r.spaces)))],
  ["cro", "cro_search_datasets", { query: "company", limit: 2 }, (d) => d.datasets?.some((x) => x.id === "companies")],
  ["kohesio", "kohesio_search_projects", { query: "Galway", limit: 3 }, (d) => d.total > 0 && Array.isArray(d.projects)],
  ["cib", "cib_cis_annual_summary", { year: 2024 }, (d) => d.record?.callers === 395017 && d.record?.sources?.every((s) => /^[0-9a-f]{64}$/.test(s.sha256))],
  ["civic-directory", "civic_directory_search", { category: "Housing", limit: 3 }, (d) => d.total > 0 && d.projects?.every((p) => p.citizendata_listing?.url?.startsWith("https://citizendata.ie/project/"))],
  ["smart-dublin", "smartdublin_search_datasets", { query: "bike", limit: 3 }, (d) => d.total > 0],
  ["met-eireann", "met_get_forecast", { lat: 53.3498, lon: -6.2603, hours: 3 }, (d) => d.forecast?.length === 3],
  ["met-eireann", "met_get_warnings", {}, (d) => Array.isArray(d.warnings)],
  ["lobbying", "lobbying_search_returns", { limit: 1 }, (d) => d.returns?.length === 1 && /^\d+$/.test(d.returns[0].id)],
  ["paygap", "paygap_search_reports", { year: 2025, limit: 1 }, (d) => d.total_reports > 0 && d.reports?.[0]?.report_year === 2025],
  ["council-budgets", "council_budgets_get", { year: 2026, authority: "Carlow County Council", division: "A", limit: 1 }, (d) => d.amount_unit === "EUR" && d.rows?.length === 1],
  ["nta", "nta_get_realtime_summary", { limit: 3 }, ntaSummarySample, { needsEnv: "NTA_API_KEY" }],
  ["legislation", "legislation_list_acts", { year: year - 1, limit: 3 }, (d) => JSON.stringify(d).includes("title")],
  ["legislation", "legislation_get_constitution_article", { article: "12", subsection: "2" }, (d) => d.paragraphs?.[0]?.ref === "12.2.1"],
  ["legislation", "legislation_list_sis", { year: 2024, query: "sick leave", limit: 3 }, (d) => d.sis?.some((s) => s.number === 10)],
  ["legislation", "legislation_get_si", { year: 2024, number: 10, max_chars: 500 }, (d) => d.made === "2024-01-01" && d.text?.length > 0],
  ["legislation", "legislation_get_act_effects", { year: 2018, number: 7, limit: 3 }, (d) => d.counts?.commencement > 0 && d.updated_to],
  ["ppr", "ppr_price_stats", { county: "Galway" }, (d) => d.count > 0],
  ["irish-rail", "rail_get_departures", { station: "Dublin Connolly", minutes: 90 }, (d) => d.station?.code === "CNLLY"],
  ["luas", "luas_get_forecast", { stop: "Heuston" }, (d) => d.stop?.code && Array.isArray(d.inbound)],
  ["eirgrid", "grid_get_status", { region: "ALL" }, (d) => d.demand_mw > 0],
  ["marine", "marine_get_buoys", {}, (d) => d.count > 0],
  ["opw-water", "water_get_level", { station: "Athlone" }, (d) => d.station?.level_m !== null && d.history?.readings > 0],
  ["planning", "planning_search", { lat: 53.3498, lon: -6.2603, radius_m: 1000, text: "apartments", from: "2024-01-01", limit: 2 }, (d) => d.count > 0],
  ["planning", "planning_get", { application_ref: "WEB1741/25" }, (d) => d.count > 0],
  ["census-areas", "census_small_area_at", { lat: 53.3498, lon: -6.2603 }, (d) => d.area?.small_area?.population > 0],
  ["cross", "ireland_resolve_place", { lat: 53.3498, lon: -6.2603 }, (d) => d.place?.level === "ed" && d.small_area?.code && d.codes?.constituency?.length > 0],
  ["epa", "epa_bathing_locations", { name: "Salthill", county: "Galway", limit: 5 }, (d) => d.locations?.length > 0],
  ["epa", "epa_wfd_search", { query: "Suir", limit: 3 }, (d) => d.results?.length > 0],
  ["heritage", "heritage_monuments_near", { lat: 53.3498, lon: -6.2603, radius_m: 1000, limit: 2 }, (d) => d.count > 0],
  ["environment-sites", "protected_sites_near", { lat: 53.33, lon: -6.16, radius_m: 5000, limit: 4 }, (d) => d.count > 0],
  ["ted", "ted_search_tenders", { text: "bicycle", limit: 3 }, (d) => d.tenders?.length > 0 && d.tenders.every((t) => t.id)],
  ["bikes", "bikes_stations_near", { lat: 53.3498, lon: -6.2603, radius: 1000, network: "dublinbikes" }, (d) => d.stations?.length > 0],
  ["cross", "search", { query: "population" }, (d) => d.results?.length > 0, { raw: true }],
  ["cross", "ireland_snapshot", { place: "Galway" }, (d) => d.population?.area && d.boundaries?.county],
  // Opt-in module (JOBS_ENABLED=true): one request to one employer's public Lever feed.
  [
    "jobs",
    "jobs_company_adverts",
    { company: "CarTrawler", discover: false, limit: 3 },
    (d) => d.boards?.includes("lever:cartrawler") && d.adverts?.every((a) => a.url?.startsWith("https://jobs.lever.co/")),
    { needsEnv: "JOBS_ENABLED" }
  ]
];

const toolsets = process.env.EVAL_TOOLSETS?.trim() || undefined;
const server = createAppServer(createContext(), undefined, toolsets);
const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "live-sanity", version: "1.0.0" });
await client.connect(clientSide);
const listed = new Set((await client.listTools()).tools.map((t) => t.name));
const catalogue = assessResult(await client.callTool({ name: "ireland_catalogue", arguments: {} }), "ireland_catalogue");
if (catalogue.status !== "PASS") throw new Error(catalogue.reason ?? "Source catalogue unavailable.");
const cases = [...CASES, ...optionalLegalCases(catalogue.body.domains, process.env.LEGAL_ENABLED)];
// Typed tools listed on this surface are called directly; everything else goes through ireland_call.
const call = (source, name, args) =>
  listed.has(name)
    ? client.callTool({ name, arguments: args })
    : client.callTool({ name: "ireland_call", arguments: { source, operation: name, args } });
const results = [];

for (const [source, name, args, ok, opts = {}] of cases) {
  if (opts.needsEnv && !process.env[opts.needsEnv]) {
    results.push({ source, tool: name, status: "SKIP", ms: 0, note: `${opts.needsEnv} not set` });
    continue;
  }
  const started = Date.now();
  try {
    const r = await call(source, name, args);
    results.push(assessSmokeResult(r, {
      source,
      tool: name,
      check: ok,
      raw: opts.raw,
      typed: listed.has(name),
      ms: Date.now() - started,
    }));
  } catch (error) {
    results.push({ source, tool: name, status: "FAIL", ms: Date.now() - started, note: String(error?.message ?? error) });
  }
}

await client.close();
if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 2));
else {
  console.log(`Surface: ${toolsets ? `toolsets=${toolsets}` : "default (meta tools)"}, ${listed.size} tools listed.\n`);
  console.log(`| Source | Tool | Result | ms | Note |\n|---|---|---|---|---|`);
  for (const r of results) console.log(`| ${r.source} | ${r.tool} | ${r.status} | ${r.ms} | ${r.note.replace(/\|/g, "/").slice(0, 160)} |`);
  const diagnostics = smokeDiagnosticsMarkdown(results);
  if (diagnostics) console.log(diagnostics);
  const warned = results.filter((r) => r.status === "WARN");
  if (warned.length) console.log(`\nWARN: ${warned.length} known-flaky upstream failure(s) reported but not failing the run.`);
  const degraded = results.filter((r) => r.status === "DEGRADED");
  if (degraded.length) console.log(`\nDEGRADED: ${degraded.length} transport failure(s) after bounded retries. The run fails; provider availability or network connectivity needs investigation.`);
}
process.exit(exitCode(results));

