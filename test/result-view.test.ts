import { describe, expect, it } from "vitest";
// @ts-expect-error The browser preview module uses plain JavaScript.
import { buildResultView, councilProvenance, csvDateNotices, decodeToolPayload, safeSourceUrl } from "../web/result-view.js";

const metadata = { source: "CSO", url: "https://data.cso.ie/table/RIQ02", licence: "CC BY 4.0", retrieved_at: "2025-12-01T12:30:00Z" };
const view = (source: string, operation: string, data: unknown, extra = {}) => buildResultView({ ...metadata, data, ...extra }, { source, operation });

describe("deterministic result previews", () => {
  it("decodes structured and text MCP envelopes without interpreting plain text", () => {
    expect(decodeToolPayload({ structuredContent: { data: [] } })).toEqual({ data: [] });
    expect(decodeToolPayload({ content: [{ type: "text", text: '{"data":[]}' }] })).toEqual({ data: [] });
    expect(decodeToolPayload({ content: [{ type: "image", text: "ignored" }, { type: "text", text: "Provider unavailable" }] })).toBe("Provider unavailable");
  });
  it.each(["javascript:alert(1)", "data:text/html,test", "file:///tmp/test", "/relative", "https://user:secret@example.org"])("rejects unsafe source link %s", (url) => {
    expect(safeSourceUrl(url)).toBeUndefined();
  });
  it("retains safe absolute links and reports missing metadata", () => {
    expect(safeSourceUrl("https://data.cso.ie/table/RIQ02")).toBe("https://data.cso.ie/table/RIQ02");
    const result = buildResultView({ data: null, retrieved_at: "not a date" }, {});
    expect(result.provenance).toMatchObject({ publisher: "Not reported", licence: "Not reported", retrieved: "Not reported" });
    expect(result.tables).toEqual([]);
  });
  it("bounds CSO previews, keeps input unchanged, and treats malicious text as text", () => {
    const data = Array.from({ length: 20 }, (_, index) => ({ code: `T${index}`, title: '<img src=x onerror="alert(1)">', released: null }));
    const result = view("cso", "cso_search_tables", data);
    expect(result.tables[0].rows).toHaveLength(5);
    expect(result.tables[0].rows[0][0]).toBe('<img src=x onerror="alert(1)">');
    expect(result.notices.join(" ")).toContain("More entries are in the raw response");
    expect(data).toHaveLength(20);
  });
  it("does not turn malformed or mismatched responses into an empty result", () => {
    for (const data of [null, {}, [null], [{ unrelated: "value" }]]) expect(view("cso", "cso_search_tables", data).tables).toEqual([]);
    const mismatch = view("cso", "cso_search_tables", [{ title: "Table" }], { operation: "luas_get_forecast" });
    expect(mismatch.tables).toEqual([]);
    expect(mismatch.notices.join(" ")).toContain("different operation");
  });
  it("preserves cache, stale, truncation and partial warnings", () => {
    const result = view("unknown", "unknown", {}, { cached: true, stale: true, truncated: true, partial: true });
    expect(result.notices).toHaveLength(4);
    expect(result.tables).toEqual([]);
  });
  it("shows due-now trams and missing times without replacing missing values with zero", () => {
    const result = view("luas", "luas_get_forecast", { stop: { name: "Heuston" }, inbound: [{ destination: "City", due_in_min: 0 }], outbound: [{ destination: "West", due_in_min: null }] });
    expect(result.tables[0].rows[0]).toEqual(["City", "0 min"]);
    expect(result.tables[1].rows[0][1]).toBe("Not reported");
  });
  it("does not describe an incomplete warning preview as clear weather", () => {
    const result = view("met-eireann", "met_get_warnings", { count: 2, warnings: [] }, { truncated: true });
    expect(result.title).toBe("No warning entries in this preview");
    expect(result.notices.join(" ")).toContain("incomplete");
    expect(view("met-eireann", "met_get_warnings", { count: 0 }).tables).toEqual([]);
  });
  it("shows rail source fields with their original status", () => {
    const result = view("irish-rail", "rail_get_departures", { station: { name: "Connolly" }, departures: [{ destination: "Howth", due_in_min: 4, expected_departure: "12:34", status: "En Route" }] });
    expect(result.tables[0].rows[0]).toEqual(["Howth", "4 min", "12:34", "En Route"]);
  });
  it("uses the raw fallback for a train-code-only departure instead of an empty preview row", () => {
    const result = view("irish-rail", "rail_get_departures", { station: { name: "Connolly" }, count: 1, departures: [{ train_code: "E123" }] });
    expect(result.tables).toEqual([]);
    expect(result.notices.join(" ")).toContain("unexpected format");
    expect(result.description).toContain("Inspect the raw response");
  });
  it.each([
    { departure: { due_in_min: 0 }, expected: ["Not reported", "0 min", "Not reported", "Not reported"] },
    { departure: { status: "En Route" }, expected: ["Not reported", "Not reported", "Not reported", "En Route"] }
  ])("retains a departure with only a displayed field: $departure", ({ departure, expected }) => {
    const result = view("irish-rail", "rail_get_departures", { station: { name: "Connolly" }, count: 1, departures: [departure] });
    expect(result.tables[0].rows[0]).toEqual(expected);
    expect(result.notices).toEqual([]);
  });
  it("shows grid measurement times and distinguishes zero wind from absent demand", () => {
    const result = view("eirgrid", "grid_get_status", { region: "ALL", demand_mw: null, wind_mw: 0, wind_time: "2025-12-01T12:00:00", wind_share_pct: null, co2_g_per_kwh: 42 });
    expect(result.tables[0].rows[0][1]).toBe("Not reported");
    expect(result.tables[0].rows[1]).toEqual(["Wind generation", "0 MW", "2025-12-01T12:00:00"]);
    expect(result.notices.join(" ")).toContain("Missing readings are not zero");
  });
  it("does not produce a zero property median when no sale prices are reported", () => {
    const result = view("ppr", "ppr_price_stats", { count: 0, median_eur: null, mean_eur: null });
    expect(result.description).toContain("0 sales reported");
    expect(result.tables[0].rows[0][1]).toBe("Not reported");
    expect(view("ppr", "ppr_price_stats", { count: null }).tables).toEqual([]);
  });
  it("shows supplied historical rent figures and treats RIQ02 zero as insufficient data", () => {
    const data = { code: "RIQ02", title: "RTB Average Monthly Rent Report", rows: [{ Location: "Galway City", Quarter: "2025Q4", "Number of Bedrooms": "Two bed", "Property Type": "Apartment", value: 1672.57, unit: "Euro" }] };
    const result = view("cso", "cso_get_data", data);
    expect(result.tables[0].rows[0]).toEqual(["Galway City", "2025Q4", "1,672.57 Euro", "Two bed · Apartment"]);
    expect(result.description).toContain("Historical registered-tenancy");
    expect(view("cso", "cso_get_data", { ...data, rows: [{ ...data.rows[0], value: 0 }] }).tables[0].rows[0][2]).toBe("Insufficient published data");
    expect(view("cso", "cso_get_data", { ...data, rows: [{ ...data.rows[0], value: null }] }).tables[0].rows[0][2]).toBe("Not reported");
    expect(view("cso", "cso_get_data", { ...data, code: "OTHER" }).tables).toEqual([]);
  });
  it("shows tourism listings with unknown update dates and missing fields", () => {
    const result = view("failte-ireland", "failte_search", { dataset: "attractions", source_updated_at: null, records: [{ name: "Sample Galway museum", county: "Galway", category: null, address: null }] }, { truncated: true });
    expect(result.tables[0].rows[0]).toEqual(["Sample Galway museum", "Galway", "Not reported", "Not reported"]);
    expect(result.description).toMatch(/opening hours/i);
    expect(result.notices.join(" ")).toContain("Source update date: Not reported");
    expect(result.notices.join(" ")).toContain("Truncated response");
  });
  it("keeps static stop identifiers and snapshot dates distinct from fetched time", () => {
    const result = view("tfi-static", "tfi_static_search_stops", { snapshot_modified_at: "2026-01-01T11:00:00", fetched_at: "2026-01-02T12:00:00Z", stops: [{ name: "Heuston Station", atco_code: "SAMPLE01", plate_code: null, status: "active" }] });
    expect(result.tables[0].rows[0]).toEqual(["Heuston Station", "SAMPLE01", "Not reported", "active"]);
    expect(result.description).toContain("not live services");
    expect(result.notices.join(" ")).toContain("2026-01-01T11:00:00");
    expect(result.notices.join(" ")).toContain("time zone is not supplied");
    expect(result.notices.join(" ")).toContain("2026-01-02");
  });
  it("shows groundwater screening categories without implying engineering approval", () => {
    const result = view("gsi", "groundwater_vulnerability_at", { status: "matched", map_scale: "1:40000", dataset_revision: null, areas: [{ id: "SAMPLE1", category: "H", description: "High" }] }, { stale: true });
    expect(result.tables[0].rows[0]).toEqual(["SAMPLE1", "H", "High"]);
    expect(result.description).toContain("1:40000");
    expect(result.description).toContain("site investigation");
    expect(result.notices.join(" ")).toContain("Dataset revision: Not reported");
    expect(result.notices.join(" ")).toContain("Stale response");
    expect(view("gsi", "groundwater_vulnerability_at", { status: "outside_coverage", areas: [] }).title).toBe("No mapped area in this response");
  });
  it.each([
    ["failte-ireland", "failte_search", { records: [{ unexpected: true }] }],
    ["tfi-static", "tfi_static_search_stops", { stops: [{ lat: 53 }] }],
    ["gsi", "groundwater_vulnerability_at", { areas: [{ geometry: {} }] }]
  ])("uses raw fallback for unfamiliar %s shapes", (source, operation, data) => {
    expect(view(source as string, operation as string, data).tables).toEqual([]);
  });
  it("never shows a data preview for a tool error even when it contains data", () => {
    const result = buildResultView({ ...metadata, data: [{ title: "Table" }] }, { source: "cso", operation: "cso_search_tables", isError: true });
    expect(result.tables).toEqual([]);
    expect(result.title).toContain("error");
  });
});

describe("DLR bring bank preview", () => {
  const resource = "46f3a338-cbc9-4c1a-acc5-0d2271763ecd";
  const request = { source: "smart-dublin", operation: "smartdublin_query_datastore", args: { resource_id: resource } };
  const dataset = { data: { id: "bring-banks-dlr", publisher: "Dún Laoghaire-Rathdown County Council", licence: "CC BY 4.0", modified: "2099-12-30", resources: [{ id: "other", last_modified: "2098-01-01" }, { id: resource, last_modified: "2024-06-07T08:09:10" }] } };
  const row = { centre: "Example road", sitelocati: "Example road, Sandyford", area: "Sandyford", glass: "Yes" };
  const datastore = { ...metadata, url: `https://data.smartdublin.ie/api/3/action/datastore_search?resource_id=${resource}`, licence: "Publisher terms" };
  it("uses only the selected CSV's modification date, displays paging and limits rows", () => {
    const result = buildResultView({ ...datastore, truncated: true, data: { records: Array(7).fill(row), total: 14 } }, { ...request, dataset });
    expect(result.tables[0].rows).toHaveLength(5);
    expect(result.tables[0].rows[0]).toContain("Example road, Sandyford");
    expect(result.notices.join(" ")).toMatch(/7 rows returned.*14 matching/i);
    expect(result.notices.join(" ")).toContain("2024-06-07");
    expect(result.notices.join(" ")).not.toMatch(/209[89]/);
    expect(result.provenance).toMatchObject({ publisher: dataset.data.publisher, licence: dataset.data.licence, url: datastore.url, councilDataset: "https://data.gov.ie/dataset/bring-banks-dlr" });
    expect(result.provenance.retrieved).toContain("UTC");
    expect(result.description).toMatch(/opening hours/i);
  });
  it("distinguishes a reported zero from an incomplete page or failed query", () => {
    const empty = { records: [], total: 0 };
    const result = buildResultView({ data: empty }, { ...request, dataset: { data: { id: "bring-banks-dlr", modified: "2099-12-30", resources: [{ id: resource, last_modified: null }] } } });
    expect(result.title).toMatch(/no matching rows/i);
    expect(result.notices.join(" ")).toContain("CSV last modified: Not reported");
    for (const payload of [{ data: { records: [], total: 4 } }, { data: empty, truncated: true }, { data: {} }, { data: { records: [], total: null } }]) {
      expect(buildResultView(payload, request).title).not.toMatch(/no matching/i);
    }
    const failed = buildResultView({ data: empty, operation: "ireland_call" }, { ...request, isError: true });
    expect(failed.title).toContain("error");
    expect(failed.tables).toHaveLength(0);
    expect(failed.description).toContain("Check the council dataset");
    expect(failed.notices.join(" ")).not.toContain("different operation");
    expect(failed.provenance.councilDataset).toBe("https://data.gov.ie/dataset/bring-banks-dlr");
    expect(failed.provenance.publisher).toBe("Dún Laoghaire-Rathdown County Council");
    expect(failed.provenance.licence).toBe("CC BY 4.0");
    const other = buildResultView({ data: { records: [row] } }, { ...request, args: { resource_id: "another" } });
    expect(other.tables).toHaveLength(0);
    expect(other.provenance.url).toBeUndefined();
  });
  it("shows the rows while the council CSV date is still loading", () => {
    const result = buildResultView({ data: { records: [row], total: 1 } }, { ...request, datasetPending: true });
    expect(result.tables[0].rows).toHaveLength(1);
    expect(result.notices.join(" ")).toContain("checking the council dataset");
  });

  it("says when the CSV date lookup failed instead of implying the council omitted it", () => {
    for (const dataset of [undefined, { data: "text" }, { data: { id: "other" } }, { data: { id: "bring-banks-dlr", resources: [{ id: "another" }] } }]) {
      const result = buildResultView({ data: { records: [row], total: 1 } }, { ...request, dataset });
      expect(result.notices.join(" ")).toContain("CSV date could not be checked");
      expect(result.notices.join(" ")).not.toContain("Not reported");
    }
    expect(csvDateNotices({ stale: true, data: { id: "bring-banks-dlr", resources: [{ id: resource, last_modified: "2025-01-28" }] } }))
      .toEqual([expect.stringContaining("2025-01-28"), expect.stringContaining("stale")]);
  });

  it("takes publisher and licence from late council metadata for the in-place update", () => {
    expect(councilProvenance({ data: { id: "bring-banks-dlr", publisher: "DLR", licence: "CC BY-SA 4.0" } })).toEqual({ publisher: "DLR", licence: "CC BY-SA 4.0" });
    expect(councilProvenance(undefined)).toEqual({});
  });

  it("explains rows that arrive with unexpected columns", () => {
    const result = buildResultView({ data: { records: [{ renamed: "Example road" }], total: 1 } }, request);
    expect(result.tables).toHaveLength(0);
    expect(result.description).toMatch(/not in the expected format/i);
  });
  it.each([undefined, "3", 1.5, Number.MAX_SAFE_INTEGER + 1, 3])("only uses safe integer offsets (%s)", (offset) => {
    const result = buildResultView({ data: { records: [], total: 0 } }, { ...request, args: { ...request.args, offset } });
    expect(result.notices.join(" ")).toContain(`offset ${offset === 3 ? 3 : 0};`);
    expect(result.title).toBe(offset === 3 ? "Response received" : "No matching rows in the council dataset");
  });
});
