import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { fakeFetch, parseToolText, type Route } from "../../test/helpers/fakeFetch.js";
import { createContext } from "../gateway/context.js";
import { ToolError } from "../gateway/errors.js";
import type { SourceModule, ToolContext } from "../gateway/module.js";
import { runTool } from "../gateway/server.js";
import { sourceModules } from "../registry.js";
import { epaModule } from "../sources/epa/index.js";
import { BOUNDARY_LAYERS } from "../sources/geohive/index.js";
import { pobalModule } from "../sources/pobal/index.js";
import { tedModule } from "../sources/ted/index.js";
import { worldBankModule } from "../sources/world-bank/index.js";
import { SEARCH_TIMEOUT_MS, crossSourceTools, interleave } from "./index.js";
import { findPlace } from "./places.js";

const fx = (dir: string, name: string) => fileURLToPath(new URL(`../sources/${dir}/fixtures/${name}`, import.meta.url));
const routes: Route[] = [
  ...BOUNDARY_LAYERS.map((layer) => ({
    match: (url: string) => url.includes(`/services/${layer.service}/`) && url.includes("geometry=-6.2603"),
    file: fx("geohive", `point-${layer.service}.json`)
  })),
  { match: /locationforecast\?lat=53\.3498;long=-6\.2603$/, file: fx("met-eireann", "forecast-dublin.xml") },
  { match: /prodapi\.met\.ie\/v2\/warnings\//, file: fx("met-eireann", "warnings-synthetic.json") },
  { match: /ReadMetadata\/F1001\//, file: fx("cso", "metadata-F1001.json") },
  { match: (url, init) => url.includes("api.jsonrpc") && String(init?.body).includes("ReadDataset"), file: fx("cso", "data-F1001-dublin.json") }
];

function call(tools: ReturnType<typeof crossSourceTools>, name: string, args: unknown, ctx: ToolContext) {
  const tool = tools.find((t) => t.name === name)!;
  return runTool(tool, "cross", args, ctx).then((r) => ({ ok: !r.isError, body: parseToolText<any>(r) })); // eslint-disable-line @typescript-eslint/no-explicit-any
}

const fakeModule = (id: string, hits: number, fail = false): SourceModule => ({
  info: { id, name: id.toUpperCase(), licence: "CC BY 4.0", attribution: id, homepage: `https://${id}.example` },
  summary: id,
  tools: [],
  search: async (q) => {
    if (fail) throw new ToolError("UPSTREAM_DOWN", `${id} down`);
    return Array.from({ length: hits }, (_, i) => ({ id: `${id}:${q}-${i}`, title: `${id} ${i}`, url: `https://${id}.example/${i}` }));
  },
  fetchById: async (key) => ({ id: `${id}:${key}`, title: key, text: `text of ${key}`, url: `https://${id}.example/${key}`, metadata: {} })
});

describe("cross-source tools", () => {
  const ctx = createContext({ fetch: fakeFetch([]) });

  it("search interleaves sources, tolerates one failing, and returns the raw ChatGPT shape", async () => {
    const tools = crossSourceTools([fakeModule("a", 3), fakeModule("b", 1), fakeModule("c", 2, true)]);
    const { ok, body } = await call(tools, "search", { query: "x" }, ctx);
    expect(ok).toBe(true);
    expect(Object.keys(body)).toEqual(["results"]);
    expect(body.results.map((r: { id: string }) => r.id)).toEqual(["a:x-0", "b:x-0", "a:x-1", "a:x-2"]);
  });

  it("search returns only the link for a handoff question without research words, and calls no source", async () => {
    const seen: string[] = [];
    const counting: SourceModule = { ...fakeModule("a", 1), search: async (q) => { seen.push(q); return []; } };
    for (const query of ["Has a food product been recalled?", "My water is off at 12 Example Road", "My water meter is not working at 12 Example Road"]) {
      const { ok, body } = await call(crossSourceTools([counting]), "search", { query }, ctx);
      expect(ok).toBe(true);
      expect(body.results).toEqual([expect.objectContaining({ id: expect.stringMatching(/^official-service:/) })]);
    }
    expect(seen).toEqual([]);
  });

  it("search sends only the sanitised topic and research words beside the link", async () => {
    const seen: string[] = [];
    const recording: SourceModule = { ...fakeModule("a", 1), search: async (q) => { seen.push(q); return [{ id: `a:${q}`, title: q, url: "https://a.example/" }]; } };
    const { body } = await call(crossSourceTools([recording]), "search", { query: "Water supply interrupted at D02 X285 near Mary's house: any Dáil debate?" }, ctx);
    expect(seen).toEqual(["water supply dail debate"]);
    expect(body.results.map((r: { id: string }) => r.id)).toEqual(["official-service:water-supply", "a:water supply dail debate"]);
  });

  it("search still returns the link when every source fails for a sanitised research query", async () => {
    const { ok, body } = await call(crossSourceTools([fakeModule("c", 1, true)]), "search", { query: "food recall statistics" }, ctx);
    expect(ok).toBe(true);
    expect(body.results).toEqual([expect.objectContaining({ id: "official-service:food-alerts" })]);
  });

  it("search withholds a pending-review link: research queries search without it, others fail closed", async () => {
    const mutable = (await import("../gateway/serviceLinks.js")).serviceRecords as unknown as Array<{ reviewed: boolean }>;
    const original = mutable.map((record) => record.reviewed);
    try {
      for (const record of mutable) record.reviewed = false;
      const research = await call(crossSourceTools([fakeModule("a", 1)]), "search", { query: "food recall statistics" }, ctx);
      expect(research.body.results.map((r: { id: string }) => r.id)).toEqual(["a:food recall statistics-0"]);
      const status = await call(crossSourceTools([fakeModule("a", 1)]), "search", { query: "Has a food product been recalled?" }, ctx);
      expect(status.ok).toBe(false);
      expect(status.body.error.code).toBe("NOT_FOUND");
    } finally {
      mutable.forEach((record, i) => { record.reviewed = original[i]!; });
    }
  });

  it("search sanitises an outage statistics question and lists the link", async () => {
    const seen: string[] = [];
    const recording: SourceModule = { ...fakeModule("a", 1), search: async (q) => { seen.push(q); return []; } };
    const { body } = await call(crossSourceTools([recording]), "search", { query: "Water outage statistics for D02 X285 near Mary's house" }, ctx);
    expect(seen).toEqual(["water outage statistics"]);
    expect(body.results).toEqual([expect.objectContaining({ id: "official-service:water-supply" })]);
  });

  it.each(["On Water Street, is the gas supply cut off?", "Was the electricity shut off at the water treatment plant?", "Was the water quality monitoring station shut off in 2024?", "FSAI enforcement orders", "electricity outage"])(
    "search forwards a non-handoff question unchanged: %s",
    async (query) => {
      const seen: string[] = [];
      const recording: SourceModule = { ...fakeModule("a", 1), search: async (q) => { seen.push(q); return []; } };
      await call(crossSourceTools([recording]), "search", { query }, ctx);
      expect(seen).toEqual([query]);
    }
  );

  it("search reports no searchable sources rather than an empty list when a research query has no link", async () => {
    const mutable = (await import("../gateway/serviceLinks.js")).serviceRecords as unknown as Array<{ reviewed: boolean }>;
    const original = mutable.map((record) => record.reviewed);
    try {
      for (const record of mutable) record.reviewed = false;
      const { ok, body } = await call(crossSourceTools([]), "search", { query: "food recall statistics" }, ctx);
      expect(ok).toBe(false);
      expect(body.error.message).toContain("No searchable sources");
    } finally {
      mutable.forEach((record, i) => { record.reviewed = original[i]!; });
    }
  });

  it("search forwards an unrelated query unchanged", async () => {
    const seen: string[] = [];
    const recording: SourceModule = { ...fakeModule("a", 1), search: async (q) => { seen.push(q); return []; } };
    await call(crossSourceTools([recording]), "search", { query: "housing bill 2024" }, ctx);
    expect(seen).toEqual(["housing bill 2024"]);
  });

  it("search answers within the per-source deadline when one source hangs", async () => {
    vi.useFakeTimers();
    try {
      const hanging: SourceModule = { ...fakeModule("slow", 1), search: () => new Promise(() => {}) };
      const pending = call(crossSourceTools([fakeModule("a", 2), hanging]), "search", { query: "x" }, ctx);
      await vi.advanceTimersByTimeAsync(SEARCH_TIMEOUT_MS + 10);
      const { ok, body } = await pending;
      expect(SEARCH_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
      expect(ok).toBe(true);
      expect(body.results.map((r: { id: string }) => r.id)).toEqual(["a:x-0", "a:x-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("search fails cleanly only when every source fails", async () => {
    const { ok, body } = await call(crossSourceTools([fakeModule("c", 1, true)]), "search", { query: "x" }, ctx);
    expect(ok).toBe(false);
    expect(body.error.code).toBe("UPSTREAM_DOWN");
  });

  it("search with no searchable sources fails cleanly instead of crashing", async () => {
    const searchless: SourceModule = { ...fakeModule("x", 1), search: undefined };
    for (const modules of [[], [searchless]]) {
      const { ok, body } = await call(crossSourceTools(modules), "search", { query: "x" }, ctx);
      expect(ok).toBe(false);
      expect(body.error.code).toBe("NOT_FOUND");
      expect(body.error.message).toContain("No searchable sources");
    }
  });

  it("search names every failed source when all of them fail", async () => {
    const { ok, body } = await call(crossSourceTools([fakeModule("c", 1, true), fakeModule("d", 1, true)]), "search", { query: "x" }, ctx);
    expect(ok).toBe(false);
    expect(body.error.code).toBe("UPSTREAM_DOWN");
    expect(body.error.message).toContain("C, D");
  });

  it("search logs per-source outcomes when results are partial, without the query", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => void lines.push(String(line)));
    vi.useFakeTimers();
    try {
      const hanging: SourceModule = { ...fakeModule("slow", 1), search: () => new Promise(() => {}) };
      const upstreamTimeout: SourceModule = { ...fakeModule("u", 1), search: async () => { throw new ToolError("UPSTREAM_DOWN", "u timed out."); } };
      const tools = crossSourceTools([fakeModule("a", 1), fakeModule("c", 1, true), hanging, upstreamTimeout]);
      const pending = call(tools, "search", { query: "secret query" }, ctx);
      await vi.advanceTimersByTimeAsync(SEARCH_TIMEOUT_MS + 10);
      const { ok, body } = await pending;
      expect(ok).toBe(true);
      expect(Object.keys(body)).toEqual(["results"]);
      const events = lines.map((l) => JSON.parse(l)).filter((e) => e.type === "search_sources");
      expect(events).toEqual([{ type: "search_sources", ok: 1, failed: 2, timeout: 1, outcomes: { a: "ok", c: "failed", slow: "timeout", u: "failed" } }]);
      expect(lines.join("\n")).not.toContain("secret query");

      lines.length = 0;
      await call(crossSourceTools([fakeModule("a", 1)]), "search", { query: "x" }, ctx);
      process.env.IRELAND_MCP_TELEMETRY = "off";
      await call(crossSourceTools([fakeModule("c", 1, true), fakeModule("a", 1)]), "search", { query: "x" }, ctx);
      expect(lines.filter((l) => l.includes("search_sources"))).toEqual([]);
    } finally {
      delete process.env.IRELAND_MCP_TELEMETRY;
      vi.useRealTimers();
      spy.mockRestore();
    }
  });

  it("fetch routes by the source prefix and rejects unknown ids", async () => {
    const tools = crossSourceTools([fakeModule("a", 1), fakeModule("b", 1)]);
    const { body } = await call(tools, "fetch", { id: "b:doc:with:colons" }, ctx);
    expect(body).toEqual({ id: "b:doc:with:colons", title: "doc:with:colons", text: "text of doc:with:colons", url: "https://b.example/doc:with:colons", metadata: { licence: "CC BY 4.0", attribution: "b" } });
    expect((await call(tools, "fetch", { id: "zzz:1" }, ctx)).body.error.code).toBe("NOT_FOUND");
  });

  it("fetch rejects an empty key and lists only fetchable sources in its hint", async () => {
    const searchOnly: SourceModule = { ...fakeModule("s", 1), fetchById: undefined };
    const tools = crossSourceTools([fakeModule("a", 1), searchOnly]);
    for (const id of ["a:", "a:   "]) {
      const { body } = await call(tools, "fetch", { id }, ctx);
      expect(body.error.code).toBe("BAD_ARGS");
    }
    const unknown = (await call(tools, "fetch", { id: "nope:1" }, ctx)).body;
    expect(unknown.error.code).toBe("NOT_FOUND");
    expect(unknown.error.hint).toContain("Fetchable sources: a.");
  });

  it.each([
    { mod: epaModule, key: "wfd:IE_SE_16B020080", route: { match: /\/api\/waterbody\/IE_SE_16B020080$/, file: fx("epa", "waterbody-blackwater.json") } },
    { mod: pobalModule, key: "128020", route: { match: /datastore_search/, file: fx("pobal", "deprivation-galvone.json") } },
    { mod: tedModule, key: "646747-2026", route: { match: /api\.ted\.europa\.eu\/v3\/notices\/search/, file: fx("ted", "search-bicycle.json") } },
    { mod: worldBankModule, key: "SP.POP.TOTL", route: { match: /WB_WDI_SP_POP_TOTL/, file: fx("world-bank", "population-irl.json") } }
  ])("$mod.info.id fetchById documents carry licence and attribution", async ({ mod, key, route }) => {
    const doc = await mod.fetchById!(key, createContext({ fetch: fakeFetch([route]) }));
    expect(doc.metadata).toMatchObject({ licence: mod.info.licence, attribution: mod.info.attribution });
  });

  it("fetch fills a missing licence or attribution from the source, keeping document-level values and explicit nulls", async () => {
    const withMeta = (metadata: Record<string, unknown> | undefined): SourceModule => ({
      ...fakeModule("a", 1),
      fetchById: async (key) => ({ id: `a:${key}`, title: key, text: key, url: "https://a.example", metadata: metadata as Record<string, unknown> })
    });
    const cases: Array<[Record<string, unknown> | undefined, Record<string, unknown>]> = [
      [undefined, { licence: "CC BY 4.0", attribution: "a" }],
      [{}, { licence: "CC BY 4.0", attribution: "a" }],
      [{ licence: null }, { licence: null, attribution: "a" }],
      [{ licence: "OGL", code: 1 }, { licence: "OGL", attribution: "a", code: 1 }],
      [{ attribution: "Dataset publisher" }, { licence: "CC BY 4.0", attribution: "Dataset publisher" }]
    ];
    for (const [metadata, expected] of cases) {
      const { body } = await call(crossSourceTools([withMeta(metadata)]), "fetch", { id: "a:1" }, ctx);
      expect(body.metadata).toEqual(expected);
    }
  });

  it("every registered searchable source can fetch the ids its search returns", () => {
    expect(sourceModules.filter((m) => m.search && !m.fetchById).map((m) => m.info.id)).toEqual([]);
  });

  it("list_sources covers every registered module with licences and tools", async () => {
    const { body } = await call(crossSourceTools(sourceModules), "list_sources", { max_tokens: 8000 }, ctx);
    expect(body.truncated).toBe(false);
    expect(body.data.sources.map((s: { id: string }) => s.id)).toEqual(sourceModules.map((m) => m.info.id));
    for (const s of body.data.sources) expect(s.licence && s.attribution && s.tools.length).toBeTruthy();
  });

  it("ireland_snapshot combines CSO, GeoHive and Met Éireann for a named place", async () => {
    const live = createContext({ fetch: fakeFetch(routes) });
    const { ok, body } = await call(crossSourceTools(sourceModules), "ireland_snapshot", { place: "Co. Dublin" }, live);
    expect(ok).toBe(true);
    expect(body.data).toMatchObject({ place: "Dublin", county: "Dublin", nearest_met_station: { name: "Phoenix Park" } });
    expect(body.data.population.area).toBe("Dublin");
    expect(body.data.boundaries.county.name).toBe("Dublin");
    expect(body.data.forecast.hours.length).toBe(6);
    expect(body.data.national_warnings).toHaveLength(1);
    expect(body.data.national_warnings[0].type).toBe("Wind");
    expect(body.truncated).toBe(false);
    expect(body.data.codes).toMatchObject({ ed: { id: "268106" }, lea: "North Inner City", dail_constituency: "Dublin Central", nuts3: "IE061 Dublin" });
    expect(body.data.sources.map((s: { source: string }) => s.source)).toHaveLength(4);
  });

  it("ireland_snapshot finds places outside the built-in list through the Tailte Éireann gazetteer", async () => {
    const gazetteer = JSON.stringify({
      features: [{ attributes: { English_Na: "Ballymun", Irish_Name: "Baile Munna", County: "DUBLIN", Classifica: "CoP" }, geometry: { x: -6.2603, y: 53.3498 } }]
    });
    const withGazetteer: Route[] = [{ match: (url) => url.includes("Placenames_Gazetteer") && url.includes("BALLYMUN"), body: gazetteer }, ...routes];
    const { ok, body } = await call(crossSourceTools(sourceModules), "ireland_snapshot", { place: "Ballymun" }, createContext({ fetch: fakeFetch(withGazetteer) }));
    expect(ok).toBe(true);
    expect(body.data).toMatchObject({ place: "Ballymun", county: "Dublin", lat: 53.3498, lon: -6.2603 });
    expect(body.data.population.area).toBe("Dublin");
  });

  it("ireland_snapshot reports unknown places and partial upstream failures", async () => {
    const tools = crossSourceTools(sourceModules);
    const unknown = await call(tools, "ireland_snapshot", { place: "Atlantis" }, ctx);
    expect(unknown.body.error).toMatchObject({ code: "NOT_FOUND" });
    expect((await call(tools, "ireland_snapshot", {}, ctx)).body.error.code).toBe("BAD_ARGS");

    const noMet = createContext({ fetch: fakeFetch(routes.filter((r) => !String(r.file ?? "").includes("met-eireann"))) });
    const { ok, body } = await call(tools, "ireland_snapshot", { place: "Dublin" }, noMet);
    expect(ok).toBe(true);
    expect(body.data.forecast.error.code).toBe("UPSTREAM_DOWN");
    expect(body.data.population.area).toBe("Dublin");
  });

  it("nearby returns boundaries, nearest station and forecast; rejects points outside Ireland", async () => {
    const tools = crossSourceTools(sourceModules);
    const { body } = await call(tools, "nearby", { lat: 53.3498, lon: -6.2603, hours: 3 }, createContext({ fetch: fakeFetch(routes) }));
    expect(body.data.boundaries.local_authority).toBeTruthy();
    expect(body.data.codes).toMatchObject({ ed: { id: "268106", name: "North City" }, local_authority: "Dublin City Council", county: "Dublin" });
    expect(body.data.forecast.hours).toHaveLength(3);
    expect(body.data.monuments.error).toBeTruthy();
    const far = await call(tools, "nearby", { lat: 48.85, lon: 2.35 }, ctx);
    expect(far.body.data.boundaries.error.code).toBe("BAD_ARGS");
    expect(far.body.data.codes).toBeNull();
  });

  it("nearby adds monuments within 500 m and the protected sites at the point, with citations", async () => {
    const features = (rows: Record<string, unknown>[]) => JSON.stringify({ features: rows.map((attributes) => ({ attributes })) });
    const withMaps: Route[] = [
      ...routes,
      {
        match: (url: string) => url.includes("SMROpenData") && url.includes("distance=500"),
        body: features([{ SMRS: "DU018-020", COUNTY: "DUBLIN", TOWNLAND: "Dublin North City", MONUMENT_CLASS: "Historic town", WEBSITE_LINK: "https://example.ie/DU018-020" }])
      },
      { match: (url: string) => url.includes("NPWSDesignatedAreas/FeatureServer/3/query"), body: features([{ SITECODE: "000210", SITE_NAME: "South Dublin Bay SAC" }]) },
      { match: (url: string) => url.includes("NPWSDesignatedAreas/FeatureServer/"), body: features([]) }
    ];
    const tools = crossSourceTools(sourceModules);
    const { ok, body } = await call(tools, "nearby", { lat: 53.3498, lon: -6.2603, hours: 3 }, createContext({ fetch: fakeFetch(withMaps) }));
    expect(ok).toBe(true);
    expect(body.data.monuments).toMatchObject({ radius_m: 500, count: 1, items: [{ smr: "DU018-020", class: "Historic town" }] });
    expect(body.data.protected_sites).toMatchObject({ count: 1, items: [{ code: "000210", name: "South Dublin Bay SAC" }] });
    const cited = body.data.sources.map((s: { source: string }) => s.source);
    expect(cited).toEqual(expect.arrayContaining(["National Monuments Service SMR", "NPWS designated protected sites"]));
  });

  it("finds places by county, alias and Irish name", () => {
    expect(findPlace("county kerry")?.name).toBe("Tralee");
    expect(findPlace("Baile Átha Cliath")?.county).toBe("Dublin");
    expect(findPlace("dun laoghaire")?.name).toBe("Dún Laoghaire");
    expect(interleave([[1, 2], [3]], 2)).toEqual([1, 3]);
  });
});

it.each([
  ["heritage", "heritage_monuments_near", "nearby", { lat: 53.3498, lon: -6.2603 }],
  ["environment-sites", "protected_sites_at", "nearby", { lat: 53.3498, lon: -6.2603 }],
  ["cso", "cso_area_profile", "ireland_snapshot", { place: "Dublin" }]
] as const)("preserves stale evidence from %s in %s", async (source, operation, tool, args) => {
  const modules = sourceModules.map((module) => module.info.id !== source ? module : {
    ...module,
    tools: module.tools.map((entry) => entry.name !== operation ? entry : {
      ...entry, handler: async () => ({ data: { count: 0, monuments: [], sites: [], area: "Dublin" }, url: module.info.homepage, cached: true, stale: true })
    })
  });
  const { body } = await call(crossSourceTools(modules), tool, args, createContext({ fetch: fakeFetch(routes) }));
  expect(body.stale).toBe(true);
});
