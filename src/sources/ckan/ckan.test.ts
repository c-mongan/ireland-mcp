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

  it("refreshes a fresh malformed datastore entry from an older cache", async () => {
    const resourceId = "330d9b75-0e85-4c95-b948-58b86acaa577";
    const url = `https://data.smartdublin.ie/api/3/action/datastore_search?resource_id=${resourceId}&limit=50&offset=0`;
    const cache = new TieredCache({ now: () => 0 });
    await cache.getOrLoad(`GET ${url} `, 60_000, async () => ({ success: true, result: { total: 0 } }));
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
    { notes: 4 },
    { resources: [null] },
    { resources: [{ id: "resource", format: 4 }] }
  ])("rejects malformed nested CKAN package metadata: %j", async (fields) => {
    const result = {
      id: "moby-bikes",
      name: "moby-bikes",
      title: "Moby Bikes",
      resources: [],
      ...fields
    };
    const fetch = fakeFetch([{ match: /package_show/, body: JSON.stringify({ success: true, result }) }]);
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
