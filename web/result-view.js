const MAX_ROWS = 5;
const MAX_TEXT = 300;
const COUNCIL_DATASET = "https://data.gov.ie/dataset/bring-banks-dlr";
const COUNCIL_PUBLISHER = "Dún Laoghaire-Rathdown County Council";
const COUNCIL_LICENCE = "CC BY 4.0";
export const BRING_BANKS_RESOURCE = "46f3a338-cbc9-4c1a-acc5-0d2271763ecd";
export const isBringBanksQuery = (source, operation, args) => source === "smart-dublin" &&
  operation === "smartdublin_query_datastore" && args?.resource_id === BRING_BANKS_RESOURCE;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.trim() ? value.slice(0, MAX_TEXT) : "Not reported";
const number = (value, unit = "") => typeof value === "number" && Number.isFinite(value)
  ? `${new Intl.NumberFormat("en-IE", { maximumFractionDigits: 2 }).format(value)}${unit}` : "Not reported";
const money = (value) => typeof value === "number" && Number.isFinite(value)
  ? new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(value) : "Not reported";

export function safeSourceUrl(value) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function decodeToolPayload(result) {
  const value = result?.structuredContent ?? result?.content?.filter?.((item) => item.type === "text").map((item) => item.text || "").join("\n") ?? result;
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

function retrievalTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) return "Not reported";
  return `${new Intl.DateTimeFormat("en-IE", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(value))} UTC`;
}

function councilDataset(dataset) {
  return record(dataset?.data) && dataset.data.id === "bring-banks-dlr" ? dataset.data : undefined;
}

/** Publisher and licence reported by the council dataset metadata, when present. */
export function councilProvenance(dataset) {
  const datasetData = councilDataset(dataset);
  return {
    ...(typeof datasetData?.publisher === "string" ? { publisher: text(datasetData.publisher) } : {}),
    ...(typeof datasetData?.licence === "string" ? { licence: text(datasetData.licence) } : {})
  };
}

/**
 * The council CSV date notice, plus a stale-metadata notice when relevant. A lookup that failed, timed out
 * or returned no matching resource says so, rather than implying the council omitted the date.
 */
export function csvDateNotices(dataset, { pending = false } = {}) {
  if (pending) return ["CSV last modified: checking the council dataset…"];
  const datasetData = councilDataset(dataset);
  const resource = Array.isArray(datasetData?.resources)
    ? datasetData.resources.find((entry) => entry?.id === BRING_BANKS_RESOURCE) : undefined;
  if (!record(resource)) return ["CSV date could not be checked. See the council dataset for the latest CSV."];
  return [
    `CSV last modified: ${text(resource.last_modified)}. Retrieval time is separate.`,
    ...(dataset.stale === true ? ["The dataset metadata is stale; check the publisher for the latest CSV date."] : [])
  ];
}

/** A deterministic preview of documented source fields. It does not generate an answer. */
export function buildResultView(payload, { source, operation, args, dataset, datasetPending = false, isError = false } = {}) {
  const envelope = record(payload) ? payload : {};
  const data = envelope.data;
  const model = {
    title: isError ? "The source returned an error" : "Response received",
    description: isError ? "No data preview is shown. Inspect the raw response for the source error." : "A readable preview is not available for this response. Inspect the raw response.",
    provenance: { publisher: text(envelope.source), url: safeSourceUrl(envelope.url), licence: text(envelope.licence), retrieved: retrievalTime(envelope.retrieved_at), attribution: typeof envelope.attribution === "string" ? text(envelope.attribution) : undefined },
    notices: [],
    tables: []
  };
  if (envelope.cached === true) model.notices.push("Cached response. The data was served from the server cache.");
  if (envelope.stale === true) model.notices.push("Stale response. Check the publisher before using this data.");
  if (envelope.truncated === true || (record(data) && data.truncated === true)) model.notices.push("Truncated response. Some data was omitted. Narrow the query or inspect the raw response.");
  if (envelope.partial === true || (record(data) && data.partial === true)) model.notices.push("Partial response. Some requested data is missing.");
  const bringBanks = isBringBanksQuery(source, operation, args);
  if (bringBanks) {
    model.provenance.councilDataset = COUNCIL_DATASET;
    model.provenance.publisher = COUNCIL_PUBLISHER;
    model.provenance.licence = COUNCIL_LICENCE;
    if (isError) model.description = "No recycling data was available from this request. Check the council dataset below.";
  }
  if (isError) return model;
  if (typeof envelope.operation === "string" && envelope.operation !== operation) {
    model.notices.push("The response names a different operation. Inspect the raw response before using it.");
    return model;
  }

  function table(title, columns, items, row, fields) {
    if (!Array.isArray(items)) return false;
    const valid = items.filter((item) => record(item) && fields.some((field) => typeof item[field] === "string" || (typeof item[field] === "number" && Number.isFinite(item[field]))));
    if (valid.length !== items.length) model.notices.push("Some returned entries have an unexpected format. Inspect the raw response.");
    if (items.length && !valid.length) return false;
    model.tables.push({ title, columns, rows: valid.slice(0, MAX_ROWS).map(row) });
    if (valid.length > MAX_ROWS) model.notices.push(`Showing the first ${MAX_ROWS} entries in ${title.toLowerCase()}. More entries are in the raw response.`);
    return true;
  }

  const key = `${source}/${operation}`;
  if (bringBanks) {
    Object.assign(model.provenance, councilProvenance(dataset));
    const [csvDate, ...csvExtra] = csvDateNotices(dataset, { pending: datasetPending });
    model.csvNotice = model.notices.push(csvDate) - 1;
    model.notices.push(...csvExtra);
    if (record(data) && Array.isArray(data.records)) {
      const count = data.records.length;
      const total = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : undefined;
      const offset = Number.isSafeInteger(args.offset) ? args.offset : 0;
      const completeEmpty = !count && total === 0 && !offset && !envelope.truncated && !envelope.partial && !data.truncated && !data.partial;
      if (completeEmpty || (count && table("Bring bank listings", ["Site", "Location", "Area", "Glass accepted"], data.records,
        (item) => [text(item.centre), text(item.sitelocati), text(item.area), text(item.glass)], ["centre", "sitelocati"]))) {
        model.title = completeEmpty ? "No matching rows in the council dataset" : "Bring banks in Dún Laoghaire-Rathdown";
        model.description = "These council listings cover Dún Laoghaire-Rathdown only. They do not confirm opening hours or availability.";
      } else if (!count) {
        model.description = "No listings were included on this page. Check the council dataset before drawing conclusions.";
      } else {
        model.description = "Rows were returned but not in the expected format. Inspect the raw response or check the council dataset.";
      }
      model.notices.push(`${count} ${count === 1 ? "row" : "rows"} returned at offset ${offset}; ${total === undefined ? "matching total not reported" : `${total} matching in the dataset`}.`);
    }
  } else if (key === "cso/cso_get_data" && record(data) && data.code === "RIQ02" && table("Published figures", ["Location", "Period", "Figure", "Context"], data.rows, (item) => [
    text(item.Location), text(item.Quarter), data.code === "RIQ02" && item.value === 0 ? "Insufficient published data" : typeof item.value === "number" && Number.isFinite(item.value) ? `${number(item.value)} ${text(item.unit)}` : "Not reported",
    [item["Number of Bedrooms"], item["Property Type"]].filter((value) => typeof value === "string").map(text).join(" · ") || "Inspect raw response"
  ], ["value", "Quarter", "Location"])) {
    model.title = text(data.title);
    model.description = "Historical registered-tenancy statistics for the selected period. These are not current asking rents or all market rents. RTB uses 0.00 where published data is insufficient.";
  } else if (key === "cso/cso_search_tables" && table("CSO tables", ["Table", "Code", "Released"], data, (item) => [text(item.title), text(item.code), text(item.released)], ["title", "code"])) {
    model.title = data.length ? "CSO table search" : "No tables in this response";
    model.description = "These are table search results. Ask your connected assistant to retrieve a table to inspect its figures.";
  } else if (key === "luas/luas_get_forecast" && record(data) && Array.isArray(data.inbound) && Array.isArray(data.outbound)) {
    const row = (item) => [text(item.destination), number(item.due_in_min, " min")];
    const inbound = table("Inbound trams", ["Destination", "Due in"], data.inbound, row, ["destination", "due_in_min"]);
    const outbound = table("Outbound trams", ["Destination", "Due in"], data.outbound, row, ["destination", "due_in_min"]);
    if (inbound && outbound) {
      model.title = `Luas arrivals${record(data.stop) && typeof data.stop.name === "string" ? ` at ${text(data.stop.name)}` : ""}`;
      model.description = typeof data.message === "string" && data.message.trim() ? text(data.message) : "Forecast arrival times returned by Luas. Times can change.";
    } else { model.tables = []; }
  } else if (key === "met-eireann/met_get_warnings" && record(data) && table("Weather warnings", ["Warning", "Level", "Starts", "Ends"], data.warnings, (item) => [text(item.headline ?? item.type ?? item.description), text(item.level), text(item.onset), text(item.expiry)], ["headline", "type", "description", "level"])) {
    model.title = data.warnings.length ? "Weather warnings in this response" : "No warning entries in this preview";
    model.description = "Check the publisher for full warning details, affected areas and current advice.";
    if (typeof data.count === "number" && data.count !== data.warnings.length) model.notices.push("The reported warning count differs from the entries included. This preview may be incomplete. Inspect the source and raw response.");
  } else if (key === "irish-rail/rail_get_departures" && record(data) && table("Train departures", ["Destination", "Due in", "Expected", "Status"], data.departures, (item) => [text(item.destination), number(item.due_in_min, " min"), text(item.expected_departure), text(item.status)], ["destination", "due_in_min", "expected_departure", "status"])) {
    model.title = `Train departures${record(data.station) && typeof data.station.name === "string" ? ` from ${text(data.station.name)}` : ""}`;
    model.description = "Departures returned for the requested station and time window. Check the operator before travel.";
  } else if (key === "eirgrid/grid_get_status" && record(data) && ["demand_mw", "wind_mw", "wind_share_pct", "co2_g_per_kwh"].some((field) => typeof data[field] === "number" && Number.isFinite(data[field]))) {
    model.title = "Electricity grid readings";
    model.description = `Region reported: ${text(data.region)}. Each reading has its own source time; retrieval time is separate.${typeof data.note === "string" ? ` ${text(data.note)}` : ""}`;
    model.tables.push({ title: "Grid readings", columns: ["Reading", "Value", "Source time"], rows: [
      ["Demand", number(data.demand_mw, " MW"), text(data.demand_time)],
      ["Wind generation", number(data.wind_mw, " MW"), text(data.wind_time)],
      ["Wind share of demand", number(data.wind_share_pct, "%"), text(data.wind_share_time)],
      ["Carbon intensity", number(data.co2_g_per_kwh, " gCO₂/kWh"), text(data.co2_time)]
    ] });
    if ([data.demand_mw, data.wind_mw, data.wind_share_pct, data.co2_g_per_kwh].some((value) => typeof value !== "number" || !Number.isFinite(value))) model.notices.push("Some grid readings are not reported. Missing readings are not zero.");
  } else if (key === "failte-ireland/failte_search" && record(data) && table("Tourism listings", ["Name", "County", "Category", "Address"], data.records, (item) => [text(item.name), text(item.county), text(item.category), text(item.address)], ["name", "county", "category", "address"])) {
    model.title = data.records.length ? "Fáilte Ireland listings" : "No tourism listings in this response";
    model.description = "Published tourism listings, not a complete business inventory. Opening hours and availability are not supplied.";
    model.notices.push(`Source update date: ${text(data.source_updated_at)}. Retrieval time is separate.`);
  } else if (key === "tfi-static/tfi_static_search_stops" && record(data) && table("Static transport stops", ["Stop", "NaPTAN AtcoCode", "Plate code", "Record status"], data.stops, (item) => [text(item.name), text(item.atco_code), text(item.plate_code), text(item.status)], ["name", "atco_code", "plate_code", "status"])) {
    model.title = data.stops.length ? "Static Irish transport stop records" : "No stop records in this response";
    model.description = "Static stop records, not live services, schedules or confirmed accessibility. AtcoCode has not been verified as a GTFS-Realtime stop_id.";
    model.notices.push(`Publisher snapshot: ${text(data.snapshot_modified_at)}; its time zone is not supplied.`);
    model.notices.push(`Upstream download: ${text(data.fetched_at)}. Retrieval time is separate.`);
  } else if (key === "gsi/groundwater_vulnerability_at" && record(data) && table("Groundwater vulnerability areas", ["Area ID", "Category", "Description"], data.areas, (item) => [text(item.id), text(item.category), text(item.description)], ["id", "category", "description"])) {
    model.title = data.areas.length ? "Groundwater vulnerability at this point" : "No mapped area in this response";
    model.description = `Map scale: ${text(data.map_scale)}. Use for screening. This map does not replace a site investigation or provide engineering approval.`;
    model.notices.push(`Dataset revision: ${text(data.dataset_revision)}. Retrieval time is separate.`);
    if (!data.areas.length) model.notices.push("No mapped area does not establish low vulnerability. Inspect the source coverage and raw response.");
  } else if (key === "ppr/ppr_price_stats" && record(data) && typeof data.count === "number" && Number.isInteger(data.count) && data.count >= 0) {
    model.title = "Property sale statistics";
    model.description = `${number(data.count)} sales reported for the supplied filters. This is a sale-price summary, not a valuation.`;
    model.tables.push({ title: "Reported sale prices", columns: ["Measure", "Value"], rows: [
      ["Median", money(data.median_eur)], ["Mean", money(data.mean_eur)], ["Lower quartile", money(data.p25_eur)], ["Upper quartile", money(data.p75_eur)],
      ["Sale dates", `${text(data.first_sale)} to ${text(data.last_sale)}`]
    ] });
  }
  return model;
}

export function renderResultView(container, model) {
  const doc = container.ownerDocument;
  const element = (tag, content, className) => {
    const node = doc.createElement(tag);
    if (content !== undefined) node.textContent = content;
    if (className) node.className = className;
    return node;
  };
  container.replaceChildren(element("h4", model.title), element("p", model.description, "result-description"));
  if (model.notices.length) {
    const notices = element("ul", undefined, "result-notices");
    notices.append(...model.notices.map((notice, index) => {
      const item = element("li", notice);
      if (index === model.csvNotice) item.dataset.notice = "csv-date";
      return item;
    }));
    container.append(notices);
  }
  for (const group of model.tables) {
    const scroll = element("div", undefined, "result-table-scroll");
    scroll.tabIndex = 0; scroll.setAttribute("role", "region"); scroll.setAttribute("aria-label", group.title);
    const table = element("table", undefined, "result-table");
    table.append(element("caption", group.title));
    const head = element("thead");
    const heading = element("tr");
    for (const label of group.columns) { const cell = element("th", label); cell.scope = "col"; heading.append(cell); }
    head.append(heading);
    const body = element("tbody");
    for (const row of group.rows) {
      const line = element("tr");
      // Short dates and codes read badly when split at a hyphen; the table scrolls instead.
      line.append(...row.map((value) => { const cell = element("td", value); if (/^[\d-]{4,10}$|^\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?$/.test(String(value ?? ""))) cell.className = "cell-nowrap"; return cell; }));
      body.append(line);
    }
    if (!group.rows.length) { const line = element("tr"); const cell = element("td", "No entries in this response."); cell.colSpan = group.columns.length; line.append(cell); body.append(line); }
    table.append(head, body); scroll.append(table); container.append(scroll);
  }
  const provenance = element("dl", undefined, "result-provenance");
  for (const [label, value, key] of [["Publisher", model.provenance.publisher, "publisher"], ["Licence", model.provenance.licence, "licence"], ["Retrieved", model.provenance.retrieved, "retrieved"]]) {
    const detail = element("dd", value); detail.dataset.provenance = key;
    const group = element("div"); group.append(element("dt", label), detail); provenance.append(group);
  }
  container.append(provenance);
  const { url, councilDataset } = model.provenance;
  for (const [href, label, name, action] of [[url, url, `${url} (open the source response)`, "open_source"], [councilDataset, "Open the council’s Bring Banks DLR dataset", undefined, "open_council_dataset"]]) {
    if (!href) continue;
    const link = element("a", label); link.href = href; link.rel = "noreferrer"; link.dataset.resultAction = action;
    if (name) link.setAttribute("aria-label", name);
    container.append(link);
  }
  if (!url && !councilDataset) container.append(element("p", "No safe source URL was supplied.", "result-description"));
  if (model.provenance.attribution) container.append(element("p", model.provenance.attribution, "result-attribution"));
}
