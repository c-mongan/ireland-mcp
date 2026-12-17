import { describe, expect, it } from "vitest";
import { fakeFetch, type Route } from "../../../test/helpers/fakeFetch.js";
import { callTool, fixturePath } from "../../../test/helpers/callTool.js";
import { TieredCache } from "../../gateway/cache.js";
import { createContext } from "../../gateway/context.js";
import { dataGovIeModule } from "../data-gov-ie/index.js";
import { smartDublinModule } from "../smart-dublin/index.js";

const f = (name: string) => fixturePath(import.meta.url, name);
const routes: Route[] = [
  { match: /data\.gov\.ie\/api\/3\/action\/package_search/, file: f("search-data.gov.ie.json") },
  { match: /smartdublin\.ie\/api\/3\/action\/package_search/, file: f("search-data.smartdublin.ie.json") },
  { match: /package_show\?id=moby-bikes/, file: f("show-moby-bikes.json") },
  { match: /package_show\?id=missing/, status: 404, body: '{"success":false,"error":{"__type":"Not Found Error","message":"Not found"}}' },
  { match: /datastore_search/, file: f("datastore.json") }
];

describe("CKAN modules", () => {
  it("searches data.gov.ie with filters", async () => {
    const fetch = fakeFetch(routes);
    const { ok, body } = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bike", format: "CSV", organization: "dublin-city-council", limit: 1 }, fetch);
    expect(ok).toBe(true);
    expect(body.data.datasets).toHaveLength(1);
    expect(body.data.datasets[0]).toMatchObject({ id: "moby-bikes", publisher: "Dublin City Council" });
    expect(body.truncated).toBe(true);
    const url = decodeURIComponent(fetch.calls[0]!.url).replace(/\+/g, " ");
    expect(url).toContain('fq=organization:dublin-city-council AND res_format:"CSV"');
  });

  it("gets a dataset with resources and maps not-found", async () => {
    const { body } = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, fakeFetch(routes));
    expect(body.data.resources.length).toBeGreaterThan(0);
    expect(body.url).toBe("https://data.gov.ie/dataset/moby-bikes");
    const missing = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "missing" }, fakeFetch(routes));
    expect(missing.body.error.code).toBe("NOT_FOUND");
    const bad = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "../x" }, fakeFetch(routes));
    expect(bad.body.error.code).toBe("BAD_ARGS");
  });

  it("cites the CKAN dataset publisher, licence and metadata revision", async () => {
    const stored = "2026-10-26T12:00:00.000Z";
    let now = new Date(stored);
    const ctx = createContext({ fetch: fakeFetch(routes), now: () => now, env: {} });
    const expected = {
      kind: "dataset", record_id: "177e32de-cb85-4c1c-bb12-7188c6c49aa1", canonical_url: "https://data.gov.ie/dataset/moby-bikes",
      publisher: "Dublin City Council", licence: "Creative Commons Attribution 4.0", as_of: "2026-09-22T08:33:45.696631",
      snippet: expect.stringMatching(/^Moby is a licensed dockless bike-share scheme within the Dublin region\./), retrieved_at: stored
    };
    const { body } = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, ctx);
    expect(body.citations).toEqual([expect.objectContaining(expected)]);
    now = new Date("2026-10-26T12:05:00Z");
    const doc = await dataGovIeModule.fetchById!("moby-bikes", ctx);
    expect(doc.citation).toMatchObject({ publisher: expected.publisher, licence: expected.licence, as_of: expected.as_of, snippet: expected.snippet, retrieved_at: stored, stale: false });
    // The ChatGPT-shaped document metadata keeps its established fields.
    expect(Object.keys(doc.metadata).sort()).toEqual(["licence", "modified", "publisher", "source"]);
  });

  it("cites a supplied CKAN version without assuming an unstated licence or publication date", async () => {
    const fetch = fakeFetch([{
      match: /package_show\?id=versioned-data/,
      body: JSON.stringify({ success: true, result: { id: "versioned-id", name: "versioned-data", title: "Versioned data", version: "2.1" } })
    }]);
    const ctx = createContext({ fetch, env: {} });
    const { body } = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "versioned-data" }, ctx);
    expect(body.citations[0]).toMatchObject({ version: "2.1", licence: null, as_of: null });
    expect(body.citations[0]).not.toHaveProperty("snippet");
    const doc = await dataGovIeModule.fetchById!("versioned-data", ctx);
    expect(doc.citation).toMatchObject({ version: "2.1", licence: null, as_of: null });
    expect(doc.metadata).toEqual({ source: "data-gov-ie", publisher: null, licence: null, modified: null });
  });

  it("refuses to cite a different dataset than the one requested", async () => {
    const fetch = fakeFetch([{ match: /package_show\?id=asked-for/, body: JSON.stringify({ success: true, result: { id: "other-id", name: "something-else", title: "Something else" } }) }]);
    const { ok, body } = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "asked-for" }, fetch);
    expect(ok).toBe(false);
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("rejects a dataset whose URL name is not a plain CKAN name", async () => {
    const fetch = fakeFetch([{ match: /package_show\?id=asked-for/, body: JSON.stringify({ success: true, result: { id: "asked-for", name: "../evil/path", title: "Evil" } }) }]);
    const { ok } = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "asked-for" }, fetch);
    expect(ok).toBe(false);
  });

  it("queries a Smart Dublin datastore table", async () => {
    const fetch = fakeFetch(routes);
    const { body } = await callTool(
      smartDublinModule,
      "smartdublin_query_datastore",
      { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577", filters: { Time: "2026-01-01T00:00:00" }, limit: 3 },
      fetch
    );
    expect(body.data.total).toBe(5880);
    expect(body.data.records).toHaveLength(3);
    expect(body.data.fields[0]).toEqual({ name: "Time", type: "timestamp" });
    expect(body.truncated).toBe(true);
    expect(decodeURIComponent(fetch.calls[0]!.url)).toContain('filters={"Time":"2026-01-01T00:00:00"}');
  });

  it.each([
    '{"success":true}',
    '{"success":true,"result":{"total":0}}',
    '{"success":"false","result":{"records":[],"total":0}}'
  ])("rejects a malformed CKAN success body: %s", async (payload) => {
    const malformed = fakeFetch([{ match: /datastore_search/, body: payload }]);
    const { body } = await callTool(
      smartDublinModule,
      "smartdublin_query_datastore",
      { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577" },
      malformed
    );
    expect(body.error).toMatchObject({ code: "UPSTREAM_DOWN" });
    expect(body.error.message).toMatch(/malformed (?:CKAN|datastore)/);
  });

  it("refreshes a fresh malformed datastore entry from an older persisted cache", async () => {
    const resourceId = "330d9b75-0e85-4c95-b948-58b86acaa577";
    const cache = new TieredCache({ now: () => 0, store: {
      get: async () => ({ value: { success: true, result: { total: 0 } }, expiresAt: 60_000, storedAt: 0 }),
      set: async () => undefined
    } });
    const fetch = fakeFetch([{ match: /datastore_search/, body: '{"success":true,"result":{"records":[],"total":0}}' }]);
    const result = await callTool(
      smartDublinModule,
      "smartdublin_query_datastore",
      { resource_id: resourceId },
      createContext({ cache, fetch })
    );
    expect(result.ok).toBe(true);
    expect(result.body.data).toMatchObject({ records: [], total: 0 });
    expect(fetch.calls).toHaveLength(1);
  });

  it("does not cache an incomplete CKAN package response", async () => {
    let invalid = true;
    const fetch = fakeFetch([{
      match: (url) => {
        if (!url.includes("package_show?id=moby-bikes") || !invalid) return false;
        invalid = false;
        return true;
      },
      body: '{"success":true,"result":{}}'
    }, {
      match: /package_show\?id=moby-bikes/,
      body: '{"success":true,"result":{"id":"moby-bikes","name":"moby-bikes","title":"Moby Bikes","resources":[]}}'
    }]);
    const ctx = createContext({ fetch });
    const first = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, ctx);
    expect(first.ok).toBe(false);
    expect(first.body.error.code).toBe("UPSTREAM_DOWN");
    const recovered = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, ctx);
    expect(recovered.ok).toBe(true);
    expect(recovered.body.url).toBe("https://data.gov.ie/dataset/moby-bikes");
    expect(fetch.calls).toHaveLength(2);
  });

  it.each([
    [{ notes: 4 }, { description: "" }],
    [{ resources: [null, { id: "kept" }] }, { resources: [{ id: "kept" }] }],
    [{ resources: [{ id: "resource", format: 4, datastore_active: "true" }] }, { resources: [{ id: "resource", format: null, datastore: true }] }],
    [{ organization: { name: "dlr", title: null } }, { publisher: "dlr" }]
  ])("drops malformed optional CKAN package fields instead of hiding the dataset: %j", async (fields, expected) => {
    const result = {
      id: "moby-bikes",
      name: "moby-bikes",
      title: "Moby Bikes",
      resources: [],
      ...fields
    };
    const fetch = fakeFetch([{ match: /package_show/, body: JSON.stringify({ success: true, result }) }]);
    const call = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, fetch);
    expect(call.ok).toBe(true);
    expect(call.body.data).toMatchObject(expected);
  });

  it.each([{ id: "" }, { name: 4 }, { id: undefined }])("rejects a CKAN package without a usable id and name: %j", async (fields) => {
    const fetch = fakeFetch([{ match: /package_show/, body: JSON.stringify({ success: true, result: { id: "moby-bikes", name: "moby-bikes", title: "Moby Bikes", ...fields } }) }]);
    const call = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, fetch);
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it("passes the live data.gov.ie 'population' search, which includes untitled census datasets", async () => {
    // Trimmed from https://data.gov.ie/api/3/action/package_search?q=population&rows=3 (2026-12-01).
    const fetch = fakeFetch([{ match: /package_search/, file: f("package-search-population-untitled.json") }]);
    const call = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "population", limit: 3 }, fetch);
    expect(call.ok).toBe(true);
    expect(call.body.data.total).toBeGreaterThan(0);
    expect(call.body.data.datasets.map((d: { id: string; title: string }) => [d.id, d.title])).toEqual([
      ["population-classified-by-area", "Population Distribution and Movements"],
      ["census-2011-results", "census-2011-results"],
      ["census-2006-results", "census-2006-results"]
    ]);
  });

  it("keeps live CKAN datasets that have an empty title, labelled by their URL name", async () => {
    // data.gov.ie returns datasets such as census-2011-results with title "".
    const untitled = { id: "census-2011-results", name: "census-2011-results", title: "", resources: [] };
    const result = { count: 2, results: [{ id: "moby-bikes", name: "moby-bikes", title: "Moby Bikes", resources: [] }, untitled] };
    const fetch = fakeFetch([
      { match: /package_search/, body: JSON.stringify({ success: true, result }) },
      { match: /package_show/, body: JSON.stringify({ success: true, result: untitled }) }
    ]);
    const ctx = createContext({ fetch });
    const search = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "population" }, ctx);
    expect(search.ok).toBe(true);
    expect(JSON.stringify(search.body.data)).toContain('"title":"census-2011-results"');
    const show = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "census-2011-results" }, ctx);
    expect(show.ok).toBe(true);
    expect(show.body.data).toMatchObject({ id: "census-2011-results", title: "census-2011-results" });
  });

  it("skips one malformed dataset in a search instead of failing the whole page", async () => {
    const result = {
      count: 2,
      results: [{ id: "moby-bikes", name: "moby-bikes", title: "Moby Bikes", resources: [] }, { id: "broken", title: "Broken", resources: [] }]
    };
    const fetch = fakeFetch([{ match: /package_search/, body: JSON.stringify({ success: true, result }) }]);
    const call = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bike" }, fetch);
    expect(call.ok).toBe(true);
    expect(call.body.data.datasets.map((d: { id: string }) => d.id)).toEqual(["moby-bikes"]);
    expect(call.body.data.skipped_malformed).toBe(1);
    expect(call.body.data.total).toBe(2);
    expect(call.body.truncated).toBe(false);
  });

  it("accepts a datastore page longer than an estimated total and marks a full page as possibly truncated", async () => {
    const fetch = fakeFetch([{ match: /datastore_search/, body: '{"success":true,"result":{"records":[{"a":1},{"a":2}],"total":1,"total_was_estimated":true}}' }]);
    const call = await callTool(smartDublinModule, "smartdublin_query_datastore", { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577", limit: 2 }, fetch);
    expect(call.ok).toBe(true);
    expect(call.body.data).toMatchObject({ total: 1, total_is_estimate: true });
    expect(call.body.truncated).toBe(true);
  });

  it("fails, rather than caching an empty page, when every dataset on a search page is malformed", async () => {
    const result = { count: 1, results: [{ id: "broken", title: "Broken" }] };
    const fetch = fakeFetch([{ match: /package_search/, body: JSON.stringify({ success: true, result }) }]);
    const call = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bike" }, fetch);
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it.each([
    { estimated: "true", offset: 0, ok: true },
    { estimated: "TRUE", offset: 50, ok: true },
    { estimated: false, offset: 0, ok: false },
    { estimated: false, offset: 50, ok: false }
  ])("handles an empty datastore page under a total of 500: %j", async ({ estimated, offset, ok }) => {
    const body = JSON.stringify({ success: true, result: { records: [], total: 500, total_was_estimated: estimated } });
    const fetch = fakeFetch([{ match: /datastore_search/, body }]);
    const ctx = createContext({ fetch });
    const args = { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577", offset };
    const call = await callTool(smartDublinModule, "smartdublin_query_datastore", args, ctx);
    if (ok) {
      expect(call.ok).toBe(true);
      expect(call.body.data).toMatchObject({ records: [], total_is_estimate: true });
      expect(call.body.truncated).toBe(false);
      // An empty page under an estimate is never cached: the next call fetches again.
      const again = await callTool(smartDublinModule, "smartdublin_query_datastore", args, ctx);
      expect(again.body.cached).toBe(false);
      expect(fetch.calls).toHaveLength(2);
    } else {
      expect(call.body.error.code).toBe("UPSTREAM_DOWN");
    }
  });

  it.each(["True", "TRUE", " true "])("reads a queryable flag of %j as true", async (active) => {
    const fetch = fakeFetch([{ match: /package_show/, body: JSON.stringify({ success: true, result: { id: "moby-bikes", name: "moby-bikes", title: "Moby Bikes", resources: [{ id: "r", datastore_active: active }] } }) }]);
    const call = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, fetch);
    expect(call.body.data.resources).toEqual([expect.objectContaining({ id: "r", datastore: true })]);
  });

  it("fails when every dataset on a page of a larger result set is malformed", async () => {
    const result = { count: 5, results: [{ id: "broken", title: "Broken" }] };
    const fetch = fakeFetch([{ match: /package_search/, body: JSON.stringify({ success: true, result }) }]);
    const call = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bike" }, fetch);
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it.each([{ resources: "none" }, { resources: null }, { resources: [null, { format: "CSV" }] }])("rejects a dataset whose resource list is unusable: %j", async (fields) => {
    const fetch = fakeFetch([{ match: /package_show/, body: JSON.stringify({ success: true, result: { id: "moby-bikes", name: "moby-bikes", title: "Moby Bikes", ...fields } }) }]);
    const call = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "moby-bikes" }, fetch);
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it("rejects an impossible CKAN package search count", async () => {
    const result = {
      count: 0,
      results: [{ id: "moby-bikes", name: "moby-bikes", title: "Moby Bikes", resources: [] }]
    };
    const fetch = fakeFetch([{ match: /package_search/, body: JSON.stringify({ success: true, result }) }]);
    const call = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bike" }, fetch);
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it("rejects an empty first package search page with a positive count", async () => {
    const fetch = fakeFetch([{ match: /package_search/, body: '{"success":true,"result":{"count":1,"results":[]}}' }]);
    const call = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bike", limit: 1 }, fetch);
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it.each([
    { total: 2, records: [], offset: 0 },
    { total: 2, records: [{ _id: 3, value: "x" }], offset: 2 }
  ])("rejects contradictory datastore pages: $offset", async ({ total, records, offset }) => {
    const fetch = fakeFetch([{ match: /datastore_search/, body: JSON.stringify({ success: true, result: { total, records } }) }]);
    const call = await callTool(
      smartDublinModule,
      "smartdublin_query_datastore",
      { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577", offset },
      fetch
    );
    expect(call.body.error.code).toBe("UPSTREAM_DOWN");
  });

  it("accepts an exhausted datastore page beyond the matching total", async () => {
    const fetch = fakeFetch([{ match: /datastore_search/, body: '{"success":true,"result":{"total":2,"records":[]}}' }]);
    const call = await callTool(
      smartDublinModule,
      "smartdublin_query_datastore",
      { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577", offset: 50 },
      fetch
    );
    expect(call.ok).toBe(true);
    expect(call.body.data).toMatchObject({ total: 2, records: [] });
  });

  it("participates in cross-source search and fetch", async () => {
    const ctx = createContext({ fetch: fakeFetch(routes) });
    const hits = await smartDublinModule.search!("bike", 2, ctx);
    expect(hits[0]).toEqual({
      id: "smart-dublin:dublin-city-centre-cycle-counts",
      title: expect.stringContaining("Smart Dublin"),
      url: "https://data.smartdublin.ie/dataset/dublin-city-centre-cycle-counts"
    });
    const doc = await dataGovIeModule.fetchById!("moby-bikes", ctx);
    expect(doc.id).toBe("data-gov-ie:moby-bikes");
    expect(doc.text).toContain("Resources:");
  });

  it("does not cache CKAN success:false bodies but still caches good ones", async () => {
    const rejection = '{"success":false,"error":{"__type":"Validation Error","message":"bad query"}}';
    const fetch = fakeFetch([
      { match: /package_search\?q=bad/, body: rejection },
      { match: /package_show\?id=bad-id/, body: rejection },
      { match: /datastore_search/, body: rejection },
      { match: /package_search\?q=good/, file: f("search-data.gov.ie.json") }
    ]);
    const ctx = createContext({ fetch });
    const datastore = { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577" };
    for (const [tool, args] of [["datagov_search_datasets", { query: "bad" }], ["datagov_get_dataset", { id: "bad-id" }], ["datagov_query_datastore", datastore]] as const) {
      const before = fetch.calls.length;
      for (let i = 0; i < 2; i++) {
        const { body } = await callTool(dataGovIeModule, tool, args, ctx);
        expect(body.error.code).toBe("BAD_ARGS");
      }
      expect(fetch.calls.length - before).toBe(2);
    }
    const before = fetch.calls.length;
    for (let i = 0; i < 2; i++) expect((await callTool(dataGovIeModule, "datagov_search_datasets", { query: "good" }, ctx)).ok).toBe(true);
    expect(fetch.calls.length - before).toBe(1);
  });

  it("handles CKAN rejections and sparse packages", async () => {
    const sparse = { success: true, result: { count: 1, results: [{ id: "x", name: "sparse", title: "Sparse", organization: null, notes: null }] } };
    const extra: Route[] = [
      { match: /package_search\?q=bad/, body: '{"success":false,"error":{"__type":"Validation Error","message":"bad query"}}' },
      { match: /package_search\?q=sparse/, body: JSON.stringify(sparse) },
      { match: /package_show\?id=sparse/, body: JSON.stringify({ success: true, result: sparse.result.results[0] }) }
    ];
    const rejected = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "bad" }, fakeFetch(extra));
    expect(rejected.body.error.code).toBe("BAD_ARGS");
    expect(rejected.body.error.message).toContain("bad query");
    const found = await callTool(dataGovIeModule, "datagov_search_datasets", { query: "sparse" }, fakeFetch(extra));
    expect(found.body.data.datasets[0]).toMatchObject({ publisher: null, licence: null, description: "", formats: [] });
    expect(found.body.truncated).toBe(false);
    const shown = await callTool(dataGovIeModule, "datagov_get_dataset", { id: "sparse" }, fakeFetch(extra));
    expect(shown.body.data).toMatchObject({ resources: [], tags: [], licence_url: null });
  });
});
