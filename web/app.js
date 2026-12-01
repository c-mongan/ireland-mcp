import { initIrelandCube } from "./ireland-cube.js?v=20261013-redesign-v2";
import { initDemoPlayer } from "./demo-player.js?v=20261013-preview";
import { createAnalytics } from "./analytics.js?v=20261201-council-action";
import { BRING_BANKS_RESOURCE, buildResultView, councilProvenance, csvDateNotices, decodeToolPayload, isBringBanksQuery, renderResultView } from "./result-view.js?v=20261201-bring-banks-r7";

const MCP_URL = "https://mcp.irishopendata.ie/mcp";
const STATUS_URL = "https://raw.githubusercontent.com/c-mongan/ireland-mcp/status/status/status.json";

const SOURCE_FALLBACK = [
  { domain: "stats", sources: [
    { id: "ncse", name: "NCSE school allocations", summary: "Published SET and SNA allocations by school and academic year; not school vacancies or quality.", operations: ["ncse_search_datasets", "ncse_get_dataset", "ncse_query_datastore"] },
    { id: "cso", name: "Central Statistics Office (CSO) PxStat", summary: "Official statistics: census, population, prices, labour market, housing and thousands more PxStat tables.", operations: ["cso_search_tables", "cso_get_table_metadata", "cso_get_data", "cso_area_profile"] },
    { id: "world-bank", name: "World Bank Indicators for Ireland", summary: "Comparable macro, population, climate and development indicators for Ireland.", operations: ["worldbank_get_indicator", "worldbank_ireland_profile"] },
    { id: "eurostat", name: "Eurostat Statistics API", summary: "Ireland-vs-EU statistical comparisons across population, economy and society datasets.", operations: ["eurostat_search_datasets", "eurostat_get_data", "eurostat_compare_ie_eu"] },
    { id: "ecb", name: "ECB Data Portal", summary: "Euro-area interest rates, exchange rates and financial time series.", operations: ["ecb_get_series", "ecb_interest_rates", "ecb_exchange_rate"] },
    { id: "pobal", name: "Pobal HP Deprivation Index", summary: "Small-area deprivation scores and lookup for Irish places.", operations: ["pobal_deprivation_search"] },
    { id: "data-gov-ie", name: "data.gov.ie", summary: "National open-data catalogue from Irish public bodies.", operations: ["datagov_search_datasets", "datagov_get_dataset", "datagov_query_datastore"] },
    { id: "smart-dublin", name: "Smart Dublin", summary: "Dublin city and county datasets: counters, parking, footfall, planning and environment.", operations: ["smartdublin_search_datasets", "smartdublin_get_dataset", "smartdublin_query_datastore"] },
    { id: "census-areas", name: "CSO Census 2022 small areas", summary: "Small-area boundary lookup for census geography.", operations: ["census_small_area_at"] },
    { id: "cib", name: "Citizens Information Board Data Hub", summary: "National Citizens Information Services and Phone Service callers, queries and categories, 2021–2025; pinned reports, not live.", operations: ["cib_cis_annual_summary", "cib_cis_query_categories", "cib_cips_summary"] }
  ] },
  { domain: "economy", sources: [
    { id: "paygap", name: "PayGap.ie employer reports", summary: "Employer pay-gap reports with original report links and data-quality annotations.", operations: ["paygap_search_reports"] },
    { id: "council-budgets", name: "Council budgets", summary: "Adopted council expenditure and income budgets for 2015–2026; 2017 has documented source gaps.", operations: ["council_budgets_list_years", "council_budgets_get"] },
    { id: "cro", name: "Companies Registration Office open data", summary: "Irish company-register catalogue datasets and datastore queries.", operations: ["cro_search_datasets", "cro_get_dataset", "cro_query_datastore"] },
    { id: "kohesio", name: "Kohesio EU-funded projects", summary: "EU-funded Irish projects from dated official Kohesio CSV exports (not live).", operations: ["kohesio_search_projects", "kohesio_get_project"] },
    { id: "ted", name: "EU Tenders Electronic Daily", summary: "Irish and EU public-procurement notices from TED.", operations: ["ted_search_tenders", "ted_get_notice"] }
  ] },
  { domain: "transport", sources: [
    { id: "tfi-static", name: "Transport for Ireland NaPTAN stops", summary: "Static stop names, identifiers and coordinates; not live services or verified GTFS stop IDs.", operations: ["tfi_static_search_stops"] },
    { id: "nta", name: "National Transport Authority GTFS-Realtime", summary: "Live public transport cancellations and delays; server-side NTA key only.", operations: ["nta_get_realtime_summary", "nta_get_trip_updates"] },
    { id: "irish-rail", name: "Iarnród Éireann realtime API", summary: "Station lookup and live DART, Commuter and Intercity departures.", operations: ["rail_find_station", "rail_get_departures"] },
    { id: "luas", name: "Luas Forecasting API", summary: "Live Luas arrivals and stop list for the Red and Green lines.", operations: ["luas_get_forecast", "luas_list_stops"] },
    { id: "bikes", name: "Irish bike-share availability", summary: "City bike networks and nearby station availability.", operations: ["bikes_networks", "bikes_stations_near"] }
  ] },
  { domain: "environment", sources: [
    { id: "gsi", name: "Geological Survey Ireland", summary: "Groundwater vulnerability point lookup at map scale 1:40000; screening only.", operations: ["groundwater_vulnerability_at"] },
    { id: "met-eireann", name: "Met Éireann", summary: "Point forecasts, station observations and active weather warnings.", operations: ["met_get_forecast", "met_get_observations", "met_get_warnings"] },
    { id: "marine", name: "Marine Institute Weather Buoy Network", summary: "Live wind, wave and sea-temperature readings from offshore buoys.", operations: ["marine_get_buoys"] },
    { id: "opw-water", name: "OPW Hydrometric Network", summary: "Live water levels and temperatures from about 460 gauges.", operations: ["water_find_stations", "water_get_level"] },
    { id: "epa", name: "EPA Ireland open data", summary: "Waterbody status plus bathing-water locations, dated samples and published restrictions.", operations: ["epa_wfd_search", "epa_wfd_waterbody", "epa_bathing_locations", "epa_bathing_alerts", "epa_bathing_measurements"] },
    { id: "environment-sites", name: "NPWS designated protected sites", summary: "Protected site lookup near coordinates or intersecting a point.", operations: ["protected_sites_at", "protected_sites_near"] }
  ] },
  { domain: "energy", sources: [
    { id: "eirgrid", name: "EirGrid Smart Grid Dashboard", summary: "Live electricity demand, wind generation and carbon intensity.", operations: ["grid_get_status"] }
  ] },
  { domain: "law/politics", sources: [
    { id: "lobbying", name: "SIPO Register of Lobbying", summary: "Published lobbying returns with bounded date windows and paged search.", operations: ["lobbying_search_returns"] },
    { id: "oireachtas", name: "Houses of the Oireachtas Open Data API", summary: "Members, bills, debates, parliamentary questions and votes.", operations: ["oireachtas_search_members", "oireachtas_search_bills", "oireachtas_get_bill", "oireachtas_get_debates", "oireachtas_search_questions", "oireachtas_get_votes"] },
    { id: "civic-directory", name: "Éire Civic Tech Directory (CitizenData.ie)", summary: "Irish civic-tech projects with links to each project and its CitizenData.ie listing; as listed, unverified.", operations: ["civic_directory_search"] },
    { id: "legislation", name: "Irish Statute Book via ELI", summary: "Acts of the Oireachtas by year, contents and section text.", operations: ["legislation_list_acts", "legislation_get_act", "legislation_get_section", "legislation_get_act_effects", "legislation_list_sis", "legislation_get_si", "legislation_get_constitution_article"] },
    { id: "eu-law", name: "Publications Office of the EU — Cellar SPARQL", summary: "EU law metadata by CELEX or ELI: title, type, dates and in-force flag.", operations: ["eu_law_lookup"] },
    { id: "irish-legal", name: "Irish legal evidence corpus", optional: true, summary: "Optional pilot of indexed source versions and Act sections, seeded with annual leave and working time. Current law is unverified; Revised Acts indexing requires explicit publisher reuse permission.", operations: ["irish_legal_catalogue", "irish_legal_search", "irish_legal_fetch", "irish_legal_get_provision", "irish_legal_get_changes", "irish_legal_research"] },
    { id: "citizens-info", name: "Citizens Information", optional: true, summary: "Optional pilot of indexed explanatory guidance, limited to ingested pages; verify the underlying legal provisions and source versions.", operations: ["citizens_info_search", "citizens_info_get_article"] }
  ] },
  { domain: "places/property", sources: [
    { id: "failte-ireland", name: "Fáilte Ireland", summary: "Published accommodation and attractions CSV listings; not availability or a complete business inventory.", operations: ["failte_search"] },
    { id: "logainm", name: "Logainm placenames", summary: "Bilingual placenames and coordinate accuracy; server-side Gaois key required.", operations: ["logainm_search_places"] },
    { id: "geohive", name: "Tailte Éireann GeoHive boundaries", summary: "County, constituency, electoral division, small-area and layer queries.", operations: ["geohive_boundaries_at_point", "geohive_locate", "geohive_list_layers", "geohive_query_layer"] },
    { id: "wikidata", name: "Wikidata Query Service", summary: "Irish place and entity facts from Wikidata.", operations: ["wikidata_place", "wikidata_entity"] },
    { id: "ppr", name: "Residential Property Price Register", summary: "Residential sale prices and median prices by area.", operations: ["ppr_search_sales", "ppr_price_stats"] },
    { id: "planning", name: "National Planning Application Database", summary: "Planning application search, exact counts and detail from NPAD.", operations: ["planning_search", "planning_stats", "planning_get"] },
    { id: "heritage", name: "National Monuments Service SMR", summary: "Recorded monuments near a coordinate.", operations: ["heritage_monuments_near"] },
    { id: "cross", name: "Ireland MCP combined sources", summary: "Cross-source source list, nearby, one-call place snapshot and the place crosswalk.", operations: ["list_sources", "ireland_snapshot", "nearby", "ireland_resolve_place"] }
  ] }
];
// Static availability is the default profile; optional cards appear only when advertised by the live catalogue.
const DEFAULT_SOURCE_FALLBACK = SOURCE_FALLBACK.map((group) => ({ ...group, sources: group.sources.filter((source) => !source.optional) }));

const SOURCE_DETAILS = {
  "failte-ireland": { licence: "CC BY 4.0", example: "Find published attractions in Galway; listings do not show availability." },
  "tfi-static": { licence: "CC BY 4.0", example: "Find static stop names and AtcoCodes near Heuston." },
  gsi: { licence: "CC BY 4.0", example: "Show the groundwater vulnerability category at a Dublin point; screening only." },
  logainm: { licence: "CC BY 4.0", example: "Find official Irish and English placenames after the operator configures a Gaois key." },
  ncse: { licence: "Creative Commons Attribution", example: "Find published special-education allocations for schools in Galway." },
  cso: { licence: "CC BY 4.0", example: "What was Galway’s population in Census 2022?" },
  "world-bank": { licence: "CC BY 4.0", example: "Show Ireland’s population trend from World Bank." },
  eurostat: { licence: "Eurostat reuse policy", example: "Compare Irish unemployment with the EU average." },
  ecb: { licence: "ECB Data Portal terms of use", example: "What is the latest ECB deposit rate?" },
  pobal: { licence: "CC BY 4.0", example: "Find deprivation scores near Ballymun." },
  "data-gov-ie": { licence: "Per dataset (mostly CC BY 4.0)", example: "Find open datasets about active travel." },
  "smart-dublin": { licence: "Per dataset (mostly CC BY 4.0)", example: "Which Dublin datasets mention cycle counters?" },
  "census-areas": { licence: "CC BY 4.0", example: "Which census small area contains 53.35,-6.26?" },
  cro: { licence: "CC BY 4.0", example: "Find CRO datasets about companies." },
  kohesio: { licence: "European Commission reuse policy", example: "Find EU-funded projects in Galway." },
  cib: { licence: "CC BY 4.0", example: "How many housing queries did Citizens Information Services handle in 2025?" },
  "civic-directory": { licence: "MIT (catalogue)", example: "Find civic-tech projects about housing and their CitizenData.ie listings." },
  ted: { licence: "EU reuse policy", example: "Find recent Irish tenders about schools." },
  nta: { licence: "CC BY 4.0", example: "Summarise current GTFS-R service disruption." },
  "irish-rail": { licence: "Irish Rail realtime API terms", example: "When are the next trains from Dublin Connolly?" },
  luas: { licence: "CC BY 4.0", example: "When is the next tram at Heuston?" },
  bikes: { licence: "CityBikes free service with attribution", example: "Find bike-share stations near Grand Canal Dock." },
  "met-eireann": { licence: "CC BY 4.0", example: "Will it rain in Cork in the next 12 hours?" },
  marine: { licence: "CC BY 4.0", example: "Which buoys are reporting high waves?" },
  "opw-water": { licence: "CC BY 4.0", example: "What is the latest level at Athlone?" },
  epa: { licence: "CC BY 4.0", example: "Find EPA waterbodies near the Liffey." },
  "environment-sites": { licence: "CC BY 4.0", example: "What protected sites are near this point?" },
  eirgrid: { licence: "Attribution required (EirGrid disclaimer)", example: "What is the current wind share on the grid?" },
  lobbying: { licence: "SIPO PSI reuse policy", example: "Find published lobbying returns about housing this year." },
  paygap: { licence: "CC0 1.0", example: "Find AIB's 2025 gender pay-gap reports." },
  "council-budgets": { licence: "CC BY-SA 4.0", example: "Show Carlow County Council's 2026 housing budget." },
  oireachtas: { licence: "Oireachtas (Open Data) PSI Licence", example: "Find recent bills mentioning housing." },
  legislation: { licence: "Oireachtas (Open Data) PSI Licence (CC BY 4.0)", example: "What does Article 40.3 of the Constitution say?" },
  "eu-law": { licence: "Commission Decision 2011/833/EU reuse notice", example: "Is the GDPR (CELEX 32016R0679) in force?" },
  "irish-legal": { licence: "Per-document publisher licence", coverage: "Optional pilot: only ingested pages, seeded with annual leave and working time. Current law is unverified. Revised Acts indexing requires explicit publisher reuse permission.", example: "Retrieve the indexed enacted annual-leave section with its version and currentness warnings." },
  "citizens-info": { licence: "CC BY 4.0; third-party material excluded", coverage: "Optional pilot: indexed explanatory guidance from ingested pages only; verify the underlying legal provisions and their versions.", example: "Find indexed Citizens Information annual-leave guidance and cite its source version." },
  geohive: { licence: "CC BY 4.0", example: "Which constituency contains 53.27,-9.05?" },
  wikidata: { licence: "CC0 1.0", example: "Tell me about Ballymun from Wikidata." },
  ppr: { licence: "PSI General Licence / CC BY 4.0", example: "Median Galway home price last year?" },
  planning: { licence: "CC BY 4.0", example: "Find planning applications near Cork city." },
  heritage: { licence: "CC BY 4.0", example: "What monuments are near Newgrange?" },
  cross: { licence: "Mixed source provenance", example: "Give me a place snapshot for Trinity College." }
};

const EXAMPLES = [
  { question: "Find CSO population tables", source: "cso", operation: "cso_search_tables", args: { query: "population", limit: 5 } },
  { question: "Next Luas arrivals at Heuston", source: "luas", operation: "luas_get_forecast", args: { stop: "Heuston" } },
  { question: "Weather warnings now", source: "met-eireann", operation: "met_get_warnings", args: {} },
  { question: "Irish Rail departures from Connolly", source: "irish-rail", operation: "rail_get_departures", args: { station: "Dublin Connolly" } },
  { question: "Electricity grid status", source: "eirgrid", operation: "grid_get_status", args: {} },
  { question: "Property price stats for Galway", source: "ppr", operation: "ppr_price_stats", args: { county: "Galway" } },
  { question: "Historical registered rents: Galway City two-bed apartments, 2025Q4", source: "cso", operation: "cso_get_data", args: { table_code: "RIQ02", filters: { STATISTIC: ["RIQ02"], "TLIST(Q1)": ["20254"], C02970V03592: ["02"], C02969V03591: ["04"], C03004V03625: ["141600"] }, limit: 5 } },
  { question: "Tourism attractions in Galway", source: "failte-ireland", operation: "failte_search", args: { dataset: "attractions", county: "Galway", limit: 5 } },
  { question: "Static transport stops named Heuston", source: "tfi-static", operation: "tfi_static_search_stops", args: { name: "Heuston", limit: 5 } },
  { question: "Groundwater vulnerability at a Dublin point", source: "gsi", operation: "groundwater_vulnerability_at", args: { lat: 53.3498, lon: -6.2603 } },
  { question: "Where can I recycle glass in Sandyford?", source: "smart-dublin", operation: "smartdublin_query_datastore", args: { resource_id: BRING_BANKS_RESOURCE, filters: { area: "Sandyford", glass: "Yes" }, limit: 2 } }
];

const $ = (id) => document.getElementById(id);
let displayedRequest;
let queryRunning = false;
const analytics = createAnalytics({
  operations: new Map(SOURCE_FALLBACK.flatMap((group) => group.sources.map((source) => [source.id, new Set(source.operations)])))
});
void analytics.init($("analytics-toggle"));

function initTheme() {
  const toggle = $("theme-toggle");
  const preference = matchMedia("(prefers-color-scheme: dark)");
  const storageKey = "ireland-mcp-theme";
  let chosenTheme;
  function storageFailure(error) {
    // Private browsing and embedded contexts may forbid storage, not theming.
    if (error?.name !== "SecurityError" && error?.name !== "QuotaExceededError") {
      console.warn("Theme preference could not be stored.", error);
    }
  }
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === "light" || stored === "dark") chosenTheme = stored;
  } catch (error) {
    storageFailure(error);
  }
  function renderTheme() {
    const theme = chosenTheme || (preference.matches ? "dark" : "light");
    document.documentElement.dataset.theme = theme;
    if (toggle) {
      toggle.setAttribute("aria-pressed", String(theme === "dark"));
      const label = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
      toggle.setAttribute("aria-label", label);
      toggle.textContent = label;
    }
  }
  toggle?.addEventListener("click", () => {
    chosenTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    renderTheme();
    analytics.capture("ireland_theme_changed", { theme: chosenTheme });
    try {
      localStorage.setItem(storageKey, chosenTheme);
    } catch (error) {
      storageFailure(error);
    }
  });
  preference.addEventListener("change", renderTheme);
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey && event.key !== null) return;
    chosenTheme = event.newValue === "light" || event.newValue === "dark" ? event.newValue : undefined;
    renderTheme();
  });
  renderTheme();
}

initTheme();
const endpoint = document.querySelector('meta[name="mcp-endpoint"]')?.content?.trim() || MCP_URL;
$("endpoint-line").textContent = endpoint;

let rpcId = 1;
let queryToken = 0;
async function rpc(method, params = {}, { timeoutMs = 30000, retry = true } = {}) {
  const id = rpcId++;
  const readOnly = method === "tools/list" ||
    (method === "tools/call" && ["ireland_call", "ireland_catalogue"].includes(params.name));
  let response;
  let text;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch(endpoint, {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
      });
      text = await response.text();
      break;
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      const networkFailure = error instanceof TypeError;
      if (!timedOut && !networkFailure) throw error;
      if (retry && readOnly && attempt === 0) continue;
      throw new Error(timedOut
        ? "The server took too long to respond. It may be waking up; please try again."
        : "Could not connect to the server. Check your connection and please try again.", { cause: error });
    }
  }
  const isStream = response.headers.get("content-type")?.includes("text/event-stream") || /^(event:|data:|:)/m.test(text);
  let body;
  try {
    body = isStream
      ? text.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/)
        .filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n"))
        .filter(Boolean).map((data) => JSON.parse(data)).find((message) => message.id === id)
      : JSON.parse(text || "{}");
  } catch (error) {
    // Platform error pages (an HTML 502 during a cold start, for example) are not JSON.
    throw new Error(response.ok
      ? "The server returned an unreadable response. Please try again."
      : `HTTP ${response.status}: the server is unavailable or waking up. Please try again.`, { cause: error });
  }
  if (!body) throw new Error("The server did not return a query response.");
  if (body.error) throw new Error(body.error.message || `HTTP ${response.status}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body.result;
}

function safeBtoa(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function jsonBlock(value) {
  return JSON.stringify(value, null, 2);
}

const httpServerConfig = { name: "ireland", type: "http", url: endpoint };
const mcpJson = { servers: { ireland: { type: "http", url: endpoint } } };
const copilotJson = { mcpServers: { ireland: { type: "http", url: endpoint, tools: ["*"] } } };
const genericJson = { mcpServers: { ireland: { type: "http", url: endpoint } } };
const cursorConfig = { type: "http", url: endpoint };
const vscodeLink = `vscode:mcp/install?${encodeURIComponent(JSON.stringify(httpServerConfig))}`;
const vscodeInsidersLink = `vscode-insiders:mcp/install?${encodeURIComponent(JSON.stringify(httpServerConfig))}`;
const cursorLink = `cursor://anysphere.cursor-deeplink/mcp/install?name=ireland&config=${encodeURIComponent(safeBtoa(JSON.stringify(cursorConfig)))}`;

const INSTALLERS = [
  {
    id: "vscode", label: "VS Code", title: "VS Code & Insiders", body: "Open the install link for your version of VS Code and confirm the server in the app.",
    actions: [{ text: "Install in VS Code", href: vscodeLink }, { text: "Install in Insiders", href: vscodeInsidersLink }], copy: jsonBlock(httpServerConfig), code: `${vscodeLink}\n\n${vscodeInsidersLink}`
  },
  {
    id: "cursor", label: "Cursor", title: "Cursor One-Click Install", body: "Open the install link, then confirm Ireland MCP in Cursor.",
    actions: [{ text: "Install in Cursor", href: cursorLink }], copy: cursorLink, code: cursorLink
  },
  {
    id: "codex", label: "Codex", title: "Codex", body: "Run the add command once. Then check the saved server with codex mcp get ireland. Start a new session and ask Codex to call ireland_catalogue to verify the connection.",
    actions: [{ text: "Official Codex setup guide", href: "https://developers.openai.com/codex/mcp" }],
    copy: `codex mcp add ireland --url ${endpoint}`,
    code: `codex mcp add ireland --url ${endpoint}\n\n# Check the saved configuration\ncodex mcp get ireland\n\n# In a new Codex session, ask:\nCall ireland_catalogue and report the available sources.`
  },
  {
    id: "claude", label: "Claude", title: "Claude Web & Claude Code", body: "For claude.ai, add a custom connector with no authentication and paste the endpoint. For Claude Code, run the command below.",
    copy: `claude mcp add --transport http ireland ${endpoint}`,
    code: `claude mcp add --transport http ireland ${endpoint}\n\nclaude.ai → Settings → Connectors → Add custom connector\nName: Ireland MCP\nURL: ${endpoint}\nAuthentication: None`
  },
  {
    id: "chatgpt", label: "ChatGPT", title: "ChatGPT Work plugin", body: "Open ChatGPT Plugins, select +, then Add custom MCP server. Enter the endpoint and choose No authentication. Review the warning, create the plugin and install it. Start a Work chat, type @ and select your plugin. Account and workspace policies apply.",
    actions: [{ text: "Official ChatGPT setup guide", href: "https://developers.openai.com/plugins/quickstart" }],
    copy: endpoint, code: `ChatGPT → Plugins → + → Add custom MCP server\nName: Ireland Open Data\nServer URL: ${endpoint}\nAuthentication: No authentication\nReview the warning → Create as a plugin → Install\nNew Work chat → type @ → select Ireland Open Data\nAsk a question about Irish public data`
  },
  {
    id: "copilot", label: "Copilot CLI", title: "Copilot CLI", body: "Run the command below, or save the JSON snippet to ~/.copilot/mcp-config.json.",
    copy: `copilot mcp add --transport http ireland ${endpoint}`,
    code: `copilot mcp add --transport http ireland ${endpoint}\n\n${jsonBlock(copilotJson)}`
  },
  {
    id: "gemini", label: "Gemini CLI", title: "Gemini CLI", body: "Add Ireland MCP to your Gemini CLI MCP servers using HTTP transport.",
    copy: jsonBlock({ mcpServers: { ireland: { httpUrl: endpoint } } }), code: jsonBlock({ mcpServers: { ireland: { httpUrl: endpoint } } })
  },
  {
    id: "windsurf", label: "Windsurf", title: "Windsurf", body: "Open MCP settings, add a custom server named ireland, choose HTTP transport and paste the endpoint.",
    copy: jsonBlock(genericJson), code: jsonBlock(genericJson)
  },
  {
    id: "generic", label: "Generic JSON", title: "Generic MCP JSON", body: "VS Code workspace configuration: save this to .vscode/mcp.json. Other clients may use a different server-map format.",
    copy: jsonBlock(mcpJson), code: jsonBlock(mcpJson)
  }
];

function renderInstallers() {
  const tabs = document.querySelector(".install-tabs");
  const panel = $("install-panel");
  tabs.replaceChildren(...INSTALLERS.map((item, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.id = `tab-${item.id}`;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", "install-panel");
    button.setAttribute("aria-selected", String(index === 0));
    button.textContent = item.label;
    button.tabIndex = index === 0 ? 0 : -1;
    button.addEventListener("keydown", (event) => {
      const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? INSTALLERS.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + INSTALLERS.length) % INSTALLERS.length;
      selectInstaller(INSTALLERS[next].id);
      analytics.capture("ireland_install_action", { client: INSTALLERS[next].id, action: "select" });
      tabs.querySelectorAll("button")[next].focus();
    });
    button.addEventListener("click", () => {
      selectInstaller(item.id);
      analytics.capture("ireland_install_action", { client: item.id, action: "select" });
    });
    return button;
  }));
  function selectInstaller(id) {
    const item = INSTALLERS.find((entry) => entry.id === id) || INSTALLERS[0];
    for (const button of tabs.querySelectorAll("button")) {
      const selected = button.id === `tab-${item.id}`;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    panel.setAttribute("aria-labelledby", `tab-${item.id}`);
    panel.innerHTML = "";
    const title = document.createElement("h3");
    title.textContent = item.title;
    const body = document.createElement("p");
    body.textContent = item.body;
    const actions = document.createElement("div");
    actions.className = "install-actions";
    for (const action of item.actions || []) {
      const link = document.createElement("a");
      link.className = "btn primary";
      link.href = action.href;
      link.textContent = action.text;
      link.dataset.analyticsClient = item.id;
      actions.append(link);
    }
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn secondary";
    copy.textContent = "Copy Config";
    copy.dataset.copy = item.copy;
    copy.dataset.analyticsClient = item.id;
    actions.append(copy);
    const pre = document.createElement("pre");
    pre.tabIndex = 0;
    const code = document.createElement("code");
    code.textContent = item.code;
    pre.append(code);
    panel.append(title, body, actions, pre);
  }
  selectInstaller(INSTALLERS[0].id);
}

async function copyText(text, status = $("copy-status")) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const focused = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-100vw";
    document.body.append(area);
    try {
      area.select();
      if (!document.execCommand("copy")) throw new Error("Clipboard access is unavailable.");
    } catch {
      status.textContent = "Copy unavailable. Select the text and copy it manually.";
      return false;
    } finally {
      area.remove();
      focused?.focus({ preventScroll: true });
    }
  }
  status.textContent = "Copied.";
  return true;
}

document.addEventListener("click", async (event) => {
  if (event.target.closest("#copy-agent-request")) {
    await copyText($("agent-install-prompt").textContent, $("agent-copy-status"));
    return;
  }
  const installLink = event.target.closest("a[data-analytics-client]");
  if (installLink) analytics.capture("ireland_install_action", { client: installLink.dataset.analyticsClient, action: "open" });
  const target = event.target.closest("[data-copy], [data-copy-endpoint]");
  if (!target) return;
  if (await copyText(target.dataset.copy || endpoint)) {
    analytics.capture("ireland_install_action", { client: target.dataset.analyticsClient || "endpoint", action: "copy" });
  }
});

$("copy-agent-request").hidden = false;

function normaliseCatalogue(result) {
  const contentText = result?.content?.find?.((item) => item.type === "text")?.text;
  if (result?.structuredContent?.domains) return result.structuredContent.domains;
  if (contentText) {
    try { return JSON.parse(contentText).domains || DEFAULT_SOURCE_FALLBACK; } catch { return DEFAULT_SOURCE_FALLBACK; }
  }
  return DEFAULT_SOURCE_FALLBACK;
}

function renderSources(domains) {
  const directory = $("source-directory");
  const navigation = $("source-nav");
  navigation?.replaceChildren();
  directory.replaceChildren(...domains.map((group) => {
    const section = document.createElement("section");
    section.className = "domain-group";
    section.setAttribute("aria-labelledby", `domain-${group.domain.replace(/[^a-z0-9]+/gi, "-")}`);
    const heading = document.createElement("h3");
    heading.id = `domain-${group.domain.replace(/[^a-z0-9]+/gi, "-")}`;
    heading.textContent = ({ stats: "Statistics", economy: "Economy", energy: "Energy", "law/politics": "Law and politics", "places/property": "Places and property", transport: "Transport", environment: "Environment", geography: "Places", government: "Government", property: "Property", cross: "Across sources" })[group.domain] || group.domain;
    if (navigation) {
      const link = document.createElement("a");
      link.href = `#${heading.id}`;
      link.textContent = heading.textContent;
      navigation.append(link);
    }
    const grid = document.createElement("div");
    grid.className = "source-grid";
    grid.append(...(group.sources || []).map((source) => {
      const details = SOURCE_DETAILS[source.id] || { licence: "Publisher licence", example: "Ask an evidence-backed question." };
      const article = document.createElement("article");
      article.className = "source-card";
      const h = document.createElement("h4");
      h.textContent = source.name;
      const summary = document.createElement("p");
      summary.textContent = [source.summary || "Public Irish dataset exposed through Ireland MCP.", details.coverage].filter(Boolean).join(" ");
      const meta = document.createElement("div");
      meta.className = "source-meta";
      const ops = document.createElement("span");
      ops.textContent = `${source.operations?.length || 0} ${source.operations?.length === 1 ? "operation" : "operations"}`;
      const licence = document.createElement("span");
      licence.textContent = details.licence;
      meta.append(ops, licence);
      const example = document.createElement("p");
      example.className = "example";
      example.textContent = `“${details.example}”`;
      article.append(h, summary, meta, example);
      return article;
    }));
    section.append(heading, grid);
    return section;
  }));
}

function renderExamples() {
  const select = $("example-select");
  select.replaceChildren(...EXAMPLES.map((example, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = example.question;
    return option;
  }));
  function apply() {
    const example = EXAMPLES[Number(select.value)] || EXAMPLES[0];
    $("pg-source").value = example.source;
    $("pg-operation").value = example.operation;
    $("pg-args").value = jsonBlock(example.args);
    for (const button of document.querySelectorAll("[data-example-index]")) {
      button.setAttribute("aria-pressed", String(button.dataset.exampleIndex === select.value));
    }
    clearQueryResult();
  }
  select.addEventListener("change", apply);
  for (const button of document.querySelectorAll("[data-example-index]")) {
    button.addEventListener("click", () => {
      if (queryRunning) return;
      select.value = button.dataset.exampleIndex;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      select.scrollIntoView({ block: "center", behavior: "instant" });
      select.focus({ preventScroll: true });
    });
  }
  apply();
}

function payloadFromToolResult(result) {
  const payload = decodeToolPayload(result);
  return typeof payload === "string" ? payload : jsonBlock(payload) ?? "No response payload was supplied.";
}

function clearQueryResult() {
  queryToken += 1;
  displayedRequest = undefined;
  $("pg-request-label").textContent = "No request has run yet.";
  $("pg-result").textContent = "Choose a sample and run it to inspect the returned data and its source.";
  $("pg-result").dataset.state = "idle";
  $("pg-output").textContent = "Choose an example, then run it.";
  $("pg-output").classList.remove("error");
  $("pg-status").textContent = "";
  $("pg-raw-details").open = false;
}

function setQueryRunning(running) {
  queryRunning = running;
  $("response-area").setAttribute("aria-busy", String(running));
  for (const control of document.querySelectorAll('#playground-form input, #playground-form textarea, #playground-form select, #playground-form button[type="submit"], [data-example-index]')) control.disabled = running;
}

for (const id of ["pg-source", "pg-operation", "pg-args"]) $(id).addEventListener("input", clearQueryResult);
$("pg-raw-details").querySelector("summary").addEventListener("click", () => {
  if (displayedRequest && !$("pg-raw-details").open) analytics.capture("ireland_result_action", { ...displayedRequest, action: "inspect_raw" });
});
document.addEventListener("click", (event) => {
  const action = event.target.closest("[data-result-action]")?.dataset.resultAction;
  if (displayedRequest && ["open_source", "open_council_dataset", "connect"].includes(action)) analytics.capture("ireland_result_action", { ...displayedRequest, action });
});

async function initLiveStats() {
  try {
    const [tools, catalogue] = await Promise.all([
      rpc("tools/list", {}),
      rpc("tools/call", { name: "ireland_catalogue", arguments: {} })
    ]);
    if (catalogue?.isError) throw new Error("Catalogue unavailable.");
    const domains = normaliseCatalogue(catalogue);
    // `cross` combines other sources; it is not a data source (see docs/counts.json).
    const sourceCount = domains.reduce((sum, group) => sum + (group.sources || []).filter((s) => s.id !== "cross").length, 0);
    $("stat-sources").textContent = new Intl.NumberFormat("en-IE").format(sourceCount);
    $("stat-ops").textContent = new Intl.NumberFormat("en-IE").format(tools.tools?.length || 9);
    $("live-label").textContent = "Live Server Online";
    renderSources(domains);
  } catch {
    $("live-label").textContent = "Using Static Fallback";
    document.querySelector(".live-dot")?.classList.add("down");
    renderSources(DEFAULT_SOURCE_FALLBACK);
  }
}

async function initStatus() {
  const card = $("status-card");
  try {
    const response = await fetch(STATUS_URL, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const status = await response.json();
    const timestamp = status.checked_at ?? (status.status === "unreachable" ? status.fetched_at : undefined);
    const checkedAt = Date.parse(timestamp);
    const checked = Number.isFinite(checkedAt) ? new Intl.DateTimeFormat("en-IE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(checkedAt)) : "unknown time";
    const stale = !Number.isFinite(checkedAt) || Date.now() - checkedAt > 90 * 60 * 1000 || checkedAt > Date.now() + 5 * 60 * 1000;
    const ok = !stale && status.status === "ok";
    const sources = Array.isArray(status.sources) ? status.sources : [];
    const healthy = sources.filter((source) => source.status === "up").length;
    const unavailable = sources.filter((source) => source.status === "down").length;
    const skipped = sources.filter((source) => source.status === "skipped").length;
    card.innerHTML = "";
    const main = document.createElement("div");
    main.className = "status-main";
    const strong = document.createElement("strong");
    strong.className = ok ? "status-ok" : "status-bad";
    strong.textContent = stale ? "Status check is out of date" : ok ? "All monitored sources healthy" : status.status === "unreachable" ? "Service health check failed" : unavailable ? `${unavailable} source${unavailable === 1 ? "" : "s"} unavailable` : `Status: ${status.status || "unknown"}`;
    const time = document.createElement("span");
    time.className = "muted";
    time.textContent = `Checked ${checked}`;
    const summary = document.createElement("p");
    summary.textContent = `${healthy} healthy · ${unavailable} unavailable · ${skipped} needs setup`;
    main.append(strong, time);
    const list = document.createElement("div");
    list.className = "status-sources";
    list.append(...sources.map((source) => {
      const pill = document.createElement("span");
      const label = source.status === "down" ? "unavailable" : source.status === "skipped" ? "setup needed" : source.status;
      const reason = source.httpStatus === 403 ? "Provider refused access (HTTP 403)" : source.error;
      pill.textContent = `${source.source}: ${label}${reason ? ` · ${reason}` : source.note ? ` · ${source.note}` : typeof source.latencyMs === "number" ? ` · ${source.latencyMs} ms` : ""}`;
      return pill;
    }));
    card.append(main);
    if (status.status === "unreachable" && typeof status.error === "string") {
      const reason = document.createElement("p");
      reason.textContent = status.error;
      card.append(reason);
    }
    if (sources.length) card.append(summary, list);
  } catch (error) {
    card.textContent = `Status feed unavailable. Check GitHub status branch. ${error instanceof Error ? error.message : ""}`;
  }
}

$("playground-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (queryRunning) return;
  const status = $("pg-status");
  const output = $("pg-output");
  clearQueryResult();
  let args;
  try {
    args = JSON.parse($("pg-args").value || "{}");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Arguments must be a JSON object.");
  } catch (error) {
    output.textContent = error instanceof SyntaxError ? "Arguments must be valid JSON." : error.message;
    output.classList.add("error");
    $("pg-result").textContent = "The request was not sent. Correct the arguments in Query settings.";
    $("pg-result").dataset.state = "error";
    $("pg-raw-details").open = true;
    status.textContent = "Request not sent. Check the arguments.";
    return;
  }
  setQueryRunning(true);
  queryToken += 1;
  status.textContent = "Running…";
  output.textContent = "Waiting for the source response…";
  $("pg-result").textContent = "Requesting public data. A first request can take longer while the service starts.";
  $("pg-result").dataset.state = "loading";
  output.classList.remove("error");
  const started = performance.now();
  const source = $("pg-source").value.trim();
  const operation = $("pg-operation").value.trim();
  const bringBanks = isBringBanksQuery(source, operation, args);
  $("pg-request-label").textContent = `Request: ${source} · ${operation}`;
  analytics.capture("ireland_query_started", { source, operation });
  let outcome = "error";
  let elapsed;
  try {
    const result = await rpc("tools/call", { name: "ireland_call", arguments: { source, operation, args, limit: 5, max_tokens: 1400 } });
    // Time the requested query only, not the optional dataset metadata call below.
    elapsed = performance.now() - started;
    outcome = result?.isError ? "error" : "ok";
    output.textContent = payloadFromToolResult(result);
    output.classList.toggle("error", Boolean(result?.isError));
    displayedRequest = { source, operation };
    const view = { source, operation, args, isError: Boolean(result?.isError) };
    const fetchDataset = bringBanks && !result?.isError;
    // Show the rows at once; the council CSV date follows from a second, short metadata call.
    renderResultView($("pg-result"), buildResultView(decodeToolPayload(result), { ...view, datasetPending: fetchDataset }));
    $("pg-result").dataset.state = result?.isError ? "error" : "success";
    $("pg-raw-details").open = Boolean(result?.isError);
    status.textContent = result?.isError ? "Query failed. The source returned an error." : `Response received · ${new Intl.NumberFormat("en-IE").format(Math.round(elapsed))} ms`;
    if (fetchDataset) {
      // Not awaited: the form is usable again at once, and a newer query's result is never overwritten.
      const token = queryToken;
      rpc("tools/call", { name: "ireland_call", arguments: { source, operation: "smartdublin_get_dataset", args: { id: "bring-banks-dlr" }, max_tokens: 2000 } }, { timeoutMs: 5000, retry: false })
        .then((response) => response?.isError ? undefined : decodeToolPayload(response)).catch(() => undefined)
        .then((dataset) => {
          // Update only the date notice, so focus, table scroll and the live region's reading are kept.
          const notice = $("pg-result").querySelector('[data-notice="csv-date"]');
          if (token !== queryToken || !notice) return;
          const [csvDate, ...extra] = csvDateNotices(dataset);
          notice.textContent = csvDate;
          for (const [key, value] of Object.entries(councilProvenance(dataset))) {
            const detail = $("pg-result").querySelector(`[data-provenance="${key}"]`);
            if (detail) detail.textContent = value;
          }
          notice.after(...extra.map((line) => Object.assign(document.createElement("li"), { textContent: line })));
        });
    }
  } catch (error) {
    outcome = "error";
    output.textContent = error instanceof Error ? error.message : String(error);
    output.classList.add("error");
    if (bringBanks) renderResultView($("pg-result"), buildResultView(undefined, { source, operation, args, isError: true }));
    else $("pg-result").textContent = "The request failed. No data is shown. You can run it again.";
    $("pg-result").dataset.state = "error";
    $("pg-raw-details").open = true;
    status.textContent = "Query failed. You can try again.";
  } finally {
    analytics.capture("ireland_query_completed", { source, operation, outcome, duration_ms: elapsed ?? performance.now() - started });
    setQueryRunning(false);
  }
});

function initArchiveMedia() {
  const archiveDetails = document.querySelector(".media-archive-card");
  if (!archiveDetails) return;
  archiveDetails.addEventListener("toggle", () => {
    if (!archiveDetails.open) return;
    const source = archiveDetails.querySelector("source[data-src]");
    if (source) {
      source.src = source.dataset.src;
      delete source.dataset.src;
      source.parentElement?.load();
    }
  }, { once: true });
}

renderInstallers();
renderExamples();
initDemoPlayer();
initIrelandCube();
initLiveStats();
initStatus();
initArchiveMedia();

