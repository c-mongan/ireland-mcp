import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createContext, DAY } from "../../gateway/context.js";
import { createAppServer } from "../../registry.js";
import { fakeFetch } from "../../../test/helpers/fakeFetch.js";
import { callTool } from "../../../test/helpers/callTool.js";
import { planningModule } from "../planning/index.js";
import { censusAreasModule } from "../census-areas/index.js";
import { heritageModule } from "../heritage/index.js";
import { environmentSitesModule } from "../environment-sites/index.js";
import { ARCGIS_MAX_RECORDS, queryLayer } from "./client.js";

const features = (attributes: Record<string, unknown>[]) => JSON.stringify({ features: attributes.map((a) => ({ attributes: a })) });

describe("allowlisted ArcGIS sources", () => {
  it("searches planning with validated filters and no raw caller SQL", async () => {
    const fetch = fakeFetch([
      {
        match: (url) => url.includes("IrishPlanningApplications") && url.includes("DevelopmentDescription+LIKE") && url.includes("distance=1000"),
        body: features([
          {
            PlanningAuthority: "Dublin City Council",
            ApplicationNumber: "WEB1234/24",
            DevelopmentDescription: "Apartments and shop",
            DevelopmentAddress: "Dublin 1",
            ReceivedDate: Date.UTC(2024, 0, 2),
            LinkAppDetails: "https://example.ie/planning/WEB1234"
          }
        ])
      }
    ]);
    const { body } = await callTool(
      planningModule,
      "planning_search",
      { lat: 53.3498, lon: -6.2603, text: "Apartments", from: "2024-01-01", limit: 5 },
      fetch
    );
    expect(body.data.applications[0]).toMatchObject({ council: "Dublin City Council", application_ref: "WEB1234/24", received_date: "2024-01-02" });
    expect(decodeURIComponent(fetch.calls[0]!.url).replace(/\+/g, " ")).toContain("ReceivedDate >= DATE '2024-01-01'");
  });

  it("pages planning search with an exact total and a stable order", async () => {
    const fetch = fakeFetch([
      { match: (url) => url.includes("IrishPlanningApplications") && url.includes("returnCountOnly=true"), body: JSON.stringify({ count: 325 }) },
      {
        match: (url) => url.includes("IrishPlanningApplications") && url.includes("resultOffset=300"),
        body: features([{ PlanningAuthority: "Galway City Council", ApplicationNumber: "24/1", NumResidentialUnits: 2, ReceivedDate: Date.UTC(2024, 0, 5) }])
      }
    ]);
    const { body } = await callTool(planningModule, "planning_search", { council: "Galway City Council", from: "2024-01-01", to: "2024-12-31", limit: 1, offset: 300 }, fetch);
    expect(body.data).toMatchObject({ total: 325, offset: 300, count: 1, next_offset: 301 });
    expect(body.truncated).toBe(true);
    const page = decodeURIComponent(fetch.calls.find((c) => c.url.includes("resultOffset"))!.url);
    expect(page).toContain("orderByFields=ReceivedDate+DESC,OBJECTID+DESC");
  });

  it("cites the exact planning count separately from the rows even when only the count is stale", async () => {
    const first = new Date("2026-12-05T10:00:00Z");
    let now = first;
    const fetch = fakeFetch([
      { match: url => url.includes("returnCountOnly=true") && now !== first, body: JSON.stringify({ error: { code: 500, message: "Count unavailable" } }) },
      { match: /returnCountOnly=true/, body: JSON.stringify({ count: 12 }) },
      { match: /resultOffset=0/, body: features([{ ApplicationNumber: "fixture-1" }]) },
      { match: /resultOffset=1/, body: features([{ ApplicationNumber: "fixture-2" }]) }
    ]);
    const ctx = createContext({ fetch, now: () => now });
    const args = { council: "Galway City Council", limit: 1 };
    const lookup = (offset: number) => callTool(planningModule, "planning_search", { ...args, offset }, ctx);
    expect((await lookup(0)).ok).toBe(true);
    now = new Date(first.getTime() + DAY);
    const { ok, body } = await lookup(1);
    expect(ok).toBe(true);
    expect(body.data).toMatchObject({ total: 12, applications: [{ application_ref: "fixture-2" }], next_offset: 2 });
    const countUrl = fetch.calls.find(call => call.url.includes("returnCountOnly=true"))!.url;
    const rowUrl = fetch.calls.find(call => call.url.includes("resultOffset=1"))!.url;
    expect(body.citations).toHaveLength(2);
    expect(body.citations).toEqual(expect.arrayContaining([
      expect.objectContaining({ canonical_url: countUrl, retrieved_at: first.toISOString(), stale: true }),
      expect.objectContaining({ canonical_url: rowUrl, retrieved_at: now.toISOString() })
    ]));
    expect(body.citations.find((citation: { canonical_url: string }) => citation.canonical_url === rowUrl)).not.toHaveProperty("stale");
    expect(body).toMatchObject({ url: rowUrl, stale: true, freshness_warning: expect.any(String) });
  });

  it("never points next_offset at an empty page, and trusts ArcGIS's more-rows flag over an older count", async () => {
    const fetch = fakeFetch([
      { match: (url) => url.includes("returnCountOnly=true"), body: JSON.stringify({ count: 130 }) },
      { match: (url) => url.includes("resultOffset=100"), body: features([]) },
      { match: (url) => url.includes("resultOffset=0"), body: JSON.stringify({ features: [{ attributes: { ApplicationNumber: "1" } }], exceededTransferLimit: true }) }
    ]);
    const empty = await callTool(planningModule, "planning_search", { council: "Galway City Council", limit: 30, offset: 100 }, fetch);
    expect(empty.body.data).toMatchObject({ count: 0, next_offset: null });
    expect(empty.body.truncated).toBe(false);
    const stale = await callTool(planningModule, "planning_search", { council: "Galway City Council", limit: 1 }, fakeFetch([
      { match: (url) => url.includes("returnCountOnly=true"), body: JSON.stringify({ count: 1 }) },
      { match: (url) => url.includes("resultOffset=0"), body: JSON.stringify({ features: [{ attributes: { ApplicationNumber: "1" } }], exceededTransferLimit: true }) }
    ]));
    expect(stale.body.data.next_offset).toBe(1);
  });

  it("flags an unknown total instead of failing when the count request fails", async () => {
    const fetch = fakeFetch([
      { match: (url) => url.includes("returnCountOnly=true"), body: JSON.stringify({ error: { code: 500, message: "boom" } }) },
      { match: (url) => url.includes("IrishPlanningApplications"), body: features([{ PlanningAuthority: "Carlow County Council", ApplicationNumber: "1" }]) }
    ]);
    const { body } = await callTool(planningModule, "planning_search", { council: "Carlow County Council", limit: 5 }, fetch);
    expect(body.data.total).toBeNull();
    expect(body.data.total_note).toMatch(/Total unknown/);
    expect(body.citations).toMatchObject([{ canonical_url: body.url }]);
    expect(body.truncated).toBe(false);
  });

  it("counts applications and units server-side with planning_stats", async () => {
    const fetch = fakeFetch([
      {
        match: (url) => url.includes("outStatistics") && url.includes("groupByFieldsForStatistics=PlanningAuthority"),
        body: JSON.stringify({ features: [{ attributes: { PlanningAuthority: "Cork City Council", applications: 692, residential_units: 0, units_recorded: 0 } }, { attributes: { PlanningAuthority: "Galway City Council", applications: 325, residential_units: 417, units_recorded: 300 } }] })
      },
      { match: (url) => url.includes("outStatistics"), body: JSON.stringify({ features: [{ attributes: { applications: 222, residential_units: 417, units_recorded: 222 } }] }) }
    ]);
    const grouped = await callTool(planningModule, "planning_stats", { from: "2024-01-01", to: "2024-12-31", group_by: "council" }, fetch);
    expect(grouped.body.data).toMatchObject({ applications: 1017, residential_units: 417, units_recorded: 300, group_by: "council" });
    expect(grouped.body.data.groups[1]).toEqual({ council: "Galway City Council", applications: 325, residential_units: 417, units_recorded: 300 });
    const total = await callTool(planningModule, "planning_stats", { council: "Galway City Council", min_units: 1 }, fetch);
    expect(total.body.data).toMatchObject({ applications: 222, residential_units: 417 });
    const url = decodeURIComponent(fetch.calls.at(-1)!.url).replace(/\+/g, " ");
    expect(url).toContain("(NumResidentialUnits >= 1)");
    expect(url).not.toContain("resultRecordCount");
  });

  it.each([
    ["missing aggregate fields", {}],
    ["missing application count", { residential_units: 7, units_recorded: 2 }],
    ["missing recorded-unit count", { applications: 3, residential_units: 7 }],
    ["missing unit sum", { applications: 3, units_recorded: 2 }],
    ["text application count", { applications: "3", residential_units: 7, units_recorded: 2 }],
    ["negative application count", { applications: -3, residential_units: 7, units_recorded: 2 }],
    ["fractional recorded-unit count", { applications: 3, residential_units: 7, units_recorded: 1.5 }],
    ["null recorded-unit count", { applications: 3, residential_units: 7, units_recorded: null }],
    ["null unit sum with recorded units", { applications: 3, residential_units: null, units_recorded: 2 }],
    ["text unit sum", { applications: 3, residential_units: "7", units_recorded: 2 }],
    ["null attributes", null],
    ["array attributes", []]
  ])("rejects malformed planning statistics: %s", async (_label, attributes) => {
    const fetch = fakeFetch([{ match: /outStatistics/, body: JSON.stringify({ features: [{ attributes }] }) }]);
    const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, fetch);
    expect(result.ok).toBe(false);
    expect(result.body.error).toMatchObject({ code: "UPSTREAM_DOWN", hint: expect.any(String) });
  });

  it.each([
    { label: "null", body: "null" },
    { label: "array", body: "[]" },
    { label: "text", body: '"unavailable"' },
    { label: "boolean", body: "true" }
  ])("rejects a non-object statistics root: $label", async ({ body }) => {
    const fetch = fakeFetch([{ match: /outStatistics/, body }]);
    const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, fetch);
    expect(result.ok).toBe(false);
    expect(result.body.error).toMatchObject({
      code: "UPSTREAM_DOWN",
      message: "ArcGIS returned invalid statistics.",
      hint: "Try again later; the source did not return a valid aggregate response."
    });
  });

  it("rejects a non-finite planning statistic", async () => {
    const fetch = fakeFetch([{ match: /outStatistics/, body: '{"features":[{"attributes":{"applications":3,"residential_units":1e309,"units_recorded":2}}]}' }]);
    const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, fetch);
    expect(result.ok).toBe(false);
    expect(result.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it.each([
    { label: "no rows", rows: [] },
    { label: "two rows", rows: [{ applications: 1, residential_units: 2, units_recorded: 1 }, { applications: 1, residential_units: 2, units_recorded: 1 }] }
  ])(
    "rejects an ungrouped statistics response without one aggregate row: $label", async ({ rows }) => {
      const fetch = fakeFetch([{ match: /outStatistics/, body: features(rows) }]);
      const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, fetch);
      expect(result.ok).toBe(false);
      expect(result.body.error.code).toBe("UPSTREAM_DOWN");
    }
  );

  it("does not cache malformed planning statistics before a valid retry", async () => {
    let first = true;
    const fetch = fakeFetch([
      { match: (url) => {
        if (!url.includes("outStatistics") || !first) return false;
        first = false;
        return true;
      }, body: features([{}]) },
      { match: /outStatistics/, body: features([{ applications: 3, residential_units: 7, units_recorded: 2 }]) }
    ]);
    const ctx = createContext({ fetch });
    const bad = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, ctx);
    expect(bad.ok).toBe(false);
    expect(bad.body.error.code).toBe("UPSTREAM_DOWN");
    const recovered = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, ctx);
    expect(recovered.ok).toBe(true);
    expect(recovered.body.data).toMatchObject({ applications: 3, residential_units: 7, units_recorded: 2 });
    expect(recovered.body.cached).toBe(false);
    const cached = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, ctx);
    expect(cached.ok).toBe(true);
    expect(cached.body.cached).toBe(true);
    expect(fetch.calls).toHaveLength(2);
  });

  it("refreshes malformed planning statistics from an existing cache entry", async () => {
    const fetch = fakeFetch([{ match: /outStatistics/, body: features([{ applications: 3, residential_units: 7, units_recorded: 2 }]) }]);
    const ctx = createContext({ fetch, store: {
      get: async () => ({ value: { features: [{ attributes: {} }] }, expiresAt: Date.now() + 60_000, storedAt: Date.now() }),
      set: async () => undefined
    } });
    const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, ctx);
    expect(result.ok).toBe(true);
    expect(result.body.data).toMatchObject({ applications: 3, residential_units: 7, units_recorded: 2 });
    expect(result.body.cached).toBe(false);
    expect(fetch.calls).toHaveLength(1);
  });

  it.each([
    { label: "no applications", rows: [{ applications: 0, residential_units: null, units_recorded: 0 }] },
    { label: "units not recorded", rows: [{ applications: 3, residential_units: null, units_recorded: 0 }] },
    { label: "recorded zero units", rows: [{ applications: 3, residential_units: 0, units_recorded: 3 }] }
  ])("preserves legitimate zero or null unit totals: $label", async ({ rows }) => {
    const fetch = fakeFetch([{ match: /outStatistics/, body: features(rows) }]);
    const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council" }, fetch);
    expect(result.ok).toBe(true);
    expect(result.body.data.residential_units).toBe(0);
    expect(result.body.data.note).toContain("a total of 0 can mean unknown");
  });

  it("preserves zero totals when no groups match", async () => {
    const fetch = fakeFetch([{ match: /outStatistics/, body: features([]) }]);
    const result = await callTool(planningModule, "planning_stats", { council: "Galway City Council", group_by: "council" }, fetch);
    expect(result.ok).toBe(true);
    expect(result.body.data).toMatchObject({ applications: 0, residential_units: 0, units_recorded: 0, groups: [] });
  });

  it("loads a whole planning table for ireland_query, checked against the exact count", async () => {
    const { loadTable } = await import("../../gateway/table.js");
    const rows = [1, 2, 3].map((id) => ({ OBJECTID: id, PlanningAuthority: "Galway City Council", ApplicationNumber: `A${id}`, NumResidentialUnits: id - 1 }));
    const ok = fakeFetch([
      { match: (url) => url.includes("returnCountOnly=true"), body: JSON.stringify({ count: 3 }) },
      { match: (url) => url.includes("orderByFields=OBJECTID+ASC") && url.includes("resultOffset=0"), body: features(rows) }
    ]);
    const table = await loadTable([planningModule], { source: "planning", operation: "planning_search", args: { council: "Galway City Council" } }, createContext({ fetch: ok }));
    expect(table.rows.map((r) => r.application_ref)).toEqual(["A1", "A2", "A3"]);
    expect(table.provenance).toMatchObject({ pages: 2, licence: "CC BY 4.0" });
    expect(table.citations).toMatchObject(ok.calls.map(({ url }) => ({ canonical_url: url, retrieved_at: expect.any(String) })));

    const changed = fakeFetch([
      { match: (url) => url.includes("returnCountOnly=true"), body: JSON.stringify({ count: 4 }) },
      { match: (url) => url.includes("resultOffset=0"), body: features(rows) }
    ]);
    await expect(loadTable([planningModule], { source: "planning", operation: "planning_search", args: { council: "Galway City Council" } }, createContext({ fetch: changed }))).rejects.toThrow(/may have changed/);

    const huge = fakeFetch([{ match: (url) => url.includes("returnCountOnly=true"), body: JSON.stringify({ count: 38_018 }) }]);
    await expect(loadTable([planningModule], { source: "planning", operation: "planning_search", args: { from: "2024-01-01" } }, createContext({ fetch: huge }))).rejects.toThrow(/38018 planning applications match/);
    expect(huge.calls).toHaveLength(1);
  });

  it("cites the planning count and every data page with its own retrieval time", async () => {
    const { loadTable } = await import("../../gateway/table.js");
    const start = Date.UTC(2026, 11, 5, 10);
    let now = start;
    const upstream = fakeFetch([
      { match: /returnCountOnly=true/, body: JSON.stringify({ count: ARCGIS_MAX_RECORDS + 1 }) },
      { match: /resultOffset=0/, body: features(Array.from({ length: ARCGIS_MAX_RECORDS }, (_, i) => ({ OBJECTID: i + 1 }))) },
      { match: new RegExp(`resultOffset=${ARCGIS_MAX_RECORDS}`), body: features([{ OBJECTID: ARCGIS_MAX_RECORDS + 1 }]) }
    ]);
    const ctx = createContext({ now: () => new Date(now), fetch: (url, opts) => { now += 1_000; return upstream(url, opts); } });
    const table = await loadTable([planningModule], { source: "planning", operation: "planning_search", args: { council: "Galway City Council" } }, ctx);
    expect(table.rows).toHaveLength(ARCGIS_MAX_RECORDS + 1);
    expect(table.provenance.pages).toBe(3);
    expect(table.citations).toMatchObject(upstream.calls.map(({ url }, i) => ({ canonical_url: url, retrieved_at: new Date(start + (i + 1) * 1_000).toISOString() })));
  });

  it("gets a planning application by reference through ireland_call", async () => {
    const fetch = fakeFetch([
      {
        match: (url) => url.includes("IrishPlanningApplications") && url.includes("ApplicationNumber"),
        body: features([{ PlanningAuthority: "Carlow County Council", ApplicationNumber: "20289", Decision: "CONDITIONAL" }])
      }
    ]);
    const server = createAppServer(createContext({ fetch }));
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientSide);
    const result = await client.callTool({ name: "ireland_call", arguments: { source: "planning", operation: "planning_get", args: { application_ref: "20289" } } });
    const body = JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
    expect(body.operation).toBe("planning_get");
    expect(body.data.applications[0]).toMatchObject({ application_ref: "20289", decision: "CONDITIONAL" });
    await client.close();
  });

  it("returns small-area identity and population at a point", async () => {
    const fetch = fakeFetch([
      {
        match: (url) => url.includes("SMALL_AREA_2022") && url.includes("geometry=-6.2603"),
        body: features([
          { SA_PUB2022: "268098009", SA_GEOGID_2022: "A268098009", ED_ENGLISH: "MERCHANTS QUAY A", ED_ID_STR: "268098", COUNTY_ENGLISH: "DUBLIN" }
        ])
      },
      {
        match: (url) => url.includes("CensusHub2022_T1_1_SA") && url.includes("A268098009"),
        body: features([{ SA_GEOGID_2022: "A268098009", T1_1AGETT: 254, T1_1AGETM: 134, T1_1AGETF: 120, COUNTY: "DUBLIN" }])
      }
    ]);
    const { body } = await callTool(censusAreasModule, "census_small_area_at", { lat: 53.3498, lon: -6.2603 }, fetch);
    expect(body.data.area.small_area).toMatchObject({ code: "268098009", population: 254, male: 134, female: 120 });
    expect(body.data.area.electoral_division.name).toBe("MERCHANTS QUAY A");
  });

  it("finds SMR monuments near a point", async () => {
    const fetch = fakeFetch([
      {
        match: (url) => url.includes("SMROpenData") && url.includes("distance=500"),
        body: features([{ SMRS: "DU018-020----", COUNTY: "DUBLIN", TOWNLAND: "DUBLIN SOUTH CITY", MONUMENT_CLASS: "Castle - tower house", LATITUDE: 53.34, LONGITUDE: -6.27 }])
      }
    ]);
    const { body } = await callTool(heritageModule, "heritage_monuments_near", { lat: 53.3498, lon: -6.2603, radius_m: 500, limit: 5 }, fetch);
    expect(body.data.monuments[0]).toMatchObject({ smr: "DU018-020----", class: "Castle - tower house" });
  });

  it("queries protected site layers and rejects non-allowlisted URLs", async () => {
    const fetch = fakeFetch([
      { match: (url) => url.includes("FeatureServer/0/query"), body: features([{ SITECODE: "004024", SITE_NAME: "South Dublin Bay and River Tolka Estuary SPA" }]) },
      { match: (url) => url.includes("FeatureServer/1/query"), body: features([]) },
      { match: (url) => url.includes("FeatureServer/2/query"), body: features([]) },
      { match: (url) => url.includes("FeatureServer/3/query"), body: features([{ SITECODE: "000210", SITE_NAME: "South Dublin Bay SAC" }]) }
    ]);
    const { body } = await callTool(environmentSitesModule, "protected_sites_at", { lat: 53.33, lon: -6.16, limit: 4 }, fetch);
    expect(body.data.sites.map((s: { type: string }) => s.type)).toEqual(["SPA", "SAC"]);
    await expect(queryLayer(createContext({ fetch }), "https://example.com/arcgis/rest/services/Evil/FeatureServer/0", {})).rejects.toMatchObject({ code: "BAD_ARGS" });
  });
});
