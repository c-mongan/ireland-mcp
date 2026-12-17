import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { connectClient } from "../../test/helpers/mcpClient.js";
import { fakeFetch } from "../../test/helpers/fakeFetch.js";
import { createAppServer } from "../registry.js";
import { ToolError } from "./errors.js";
import { createContext, DAY } from "./context.js";
import { applyBudget, envelope } from "./envelope.js";
import { makeCitation, publicCitationUrl } from "./citations.js";
import { buildServer } from "./server.js";
import type { SourceModule } from "./module.js";

const date = new Date("2026-12-05T10:00:00Z");
const info = { id: "test", name: "Fixture source", homepage: "https://example.ie", licence: "CC BY 4.0", attribution: "From the fixture publisher." };
const metadata = fileURLToPath(new URL("../sources/cso/fixtures/metadata-F1001.json", import.meta.url));
const tableUrl = "https://data.cso.ie/table/F1001";

async function usingClient(run: (call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>) => Promise<void>) {
  const context = createContext({ now: () => date, fetch: fakeFetch([{ match: /ReadMetadata\/F1001\//, file: metadata }]) });
  const client = await connectClient(createAppServer(context, undefined, "cso"));
  try {
    await run(async (name, args = {}) => {
      const output = await client.callTool({ name, arguments: args });
      expect(output.isError).not.toBe(true);
      expect(output.structuredContent).toBeDefined();
      return output.structuredContent as Record<string, unknown>;
    });
  } finally {
    await client.close();
  }
}

describe("fixture citation evaluation", () => {
  it("keeps precision, retrieval, date, and a bounded snippet separate", () => {
    const result = envelope(info, {
      data: {}, url: "https://example.ie/api", retrievedAt: date, stale: true,
      citation: { kind: "record", record_id: "A1", canonical_url: "https://example.ie/record#a1", publisher: "Fixture Publisher", as_of: "2026-12-04", snippet: Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ") }
    });
    expect(result).toMatchObject({
      citations: [{ source: info.name, publisher: "Fixture Publisher", record_id: "A1", canonical_url: "https://example.ie/record#a1", licence: info.licence, retrieved_at: date.toISOString(), as_of: "2026-12-04", snippet: Array.from({ length: 25 }, (_, i) => `word${i}`).join(" "), stale: true, attribution: info.attribution }],
      freshness_warning: expect.stringMatching(/cached/i)
    });
    // At a tiny budget the data keeps its pre-citation budget and the citation survives in compact form (no snippet).
    const { snippet: _snippet, ...compact } = result.citations[0]!;
    expect(_snippet).toBeDefined();
    expect(applyBudget(result, 100)).toMatchObject({ data: {}, citations: [compact], stale: true });
  });

  it("exposes the same dataset citation through typed, dispatched, and fetch surfaces", async () => {
    await usingClient(async call => {
      const args = { table_code: "F1001" };
      for (const [name, input] of [
        ["cso_get_table_metadata", args],
        ["ireland_call", { source: "cso", operation: "cso_get_table_metadata", args }],
        ["fetch", { id: "cso:F1001" }]
      ] as const) {
        expect(await call(name, input)).toMatchObject({
          citations: [expect.objectContaining({ canonical_url: tableUrl, licence: "CC BY 4.0", retrieved_at: date.toISOString(), as_of: expect.any(String), attribution: expect.any(String) })]
        });
      }
    });
  });
});


describe("citation transport and freshness", () => {
  it("preserves text-only ChatGPT results and puts handoff citations in structuredContent", async () => {
    const upstream = fakeFetch([]);
    const client = await connectClient(createAppServer(createContext({ fetch: upstream, now: () => date })));
    try {
      const output = await client.callTool({ name: "search", arguments: { query: "Is there a water outage?" } });
      const text = output.content as [{ text: string }];
      expect(Object.keys(JSON.parse(text[0].text))).toEqual(["results"]);
      expect(output.structuredContent).toMatchObject({ citations: [{ canonical_url: "https://www.water.ie/help/supply", record_id: "official-service:water-supply", kind: "documentation", retrieved_at: null }] });
      const description = await client.callTool({ name: "ireland_describe", arguments: { source: "cso" } });
      expect(description.content).toContainEqual(expect.objectContaining({ type: "resource_link", uri: "ireland://sources/cso" }));
      expect(upstream.calls).toHaveLength(0);
    } finally { await client.close(); }
  });

  it("retains the first retrieval on a cache hit and marks a stale fallback", async () => {
    let now = date;
    let offline = false;
    let requests = 0;
    const upstream = fakeFetch([{ match: /ReadMetadata\/F1001\//, file: metadata }]);
    const fetch = (...args: Parameters<typeof upstream>) => {
      requests += 1;
      if (offline) throw new ToolError("UPSTREAM_DOWN", "fixture publisher unavailable");
      return upstream(...args);
    };
    const client = await connectClient(createAppServer(createContext({ fetch, now: () => now }), undefined, "cso"));
    const lookup = () => client.callTool({ name: "cso_get_table_metadata", arguments: { table_code: "F1001" } });
    try {
      expect((await lookup()).isError).not.toBe(true);
      now = new Date(date.getTime() + 1000);
      expect((await lookup()).structuredContent).toMatchObject({ cached: true, citations: [{ retrieved_at: date.toISOString() }] });
      expect(requests).toBe(1);
      offline = true;
      now = new Date(date.getTime() + 10 * DAY);
      expect((await lookup()).structuredContent).toMatchObject({ stale: true, freshness_warning: expect.any(String), citations: [{ retrieved_at: date.toISOString(), stale: true }] });
    } finally { await client.close(); }
  });
});

describe("citation review regressions", () => {
  it("never uses a URL that carries credentials as a citation link", () => {
    for (const url of [
      "https://example.ie/a?client_secret=x", "https://example.ie/a?x-api-key=x", "https://example.ie/a?apikey=x",
      "https://example.ie/a?access_token=x", "https://example.ie/a#access_token=x", "https://example.ie/a#bearer=x", "https://example.ie/a#x y", "https://user:pw@example.ie/a", "ftp://example.ie/a"
    ]) expect(publicCitationUrl(url)).toBeUndefined();
    for (const url of ["https://example.ie/a?q=housing", "https://example.ie/act#sec2", "https://example.ie/a?keyword=x"]) expect(publicCitationUrl(url)).toBe(url);
    expect(makeCitation(info, "https://example.ie/a?token=x")).toMatchObject({ canonical_url: "https://example.ie", kind: "documentation", record_id: null });
  });

  it("keeps publisher-supplied links only on the source's own site, and marks a homepage as documentation", () => {
    expect(makeCitation(info, "https://elsewhere.example.com/x", { untrusted_url: true, kind: "record", record_id: "r1" })).toMatchObject({ canonical_url: "https://example.ie", kind: "documentation", record_id: null });
    expect(makeCitation(info, "https://data.example.ie/x", { untrusted_url: true, kind: "record" })).toMatchObject({ canonical_url: "https://data.example.ie/x", kind: "record" });
    expect(makeCitation(info, "https://example.ie/", { kind: "record" })).toMatchObject({ kind: "documentation" });
  });

  it("drops surplus citations before data and keeps legacy evidence when nothing else fits", () => {
    const citations = Array.from({ length: 10 }, (_, i) => makeCitation(info, `https://example.ie/record/${i}`, { kind: "record", record_id: `r${i}`, retrieved_at: date.toISOString() }));
    const result = { ...envelope(info, { data: { value: 42 }, url: "https://example.ie/api", retrievedAt: date }), citations };
    const budgeted = applyBudget(result, 300) as Record<string, unknown>;
    expect(budgeted).toMatchObject({ data: { value: 42 }, source: info.name, licence: info.licence, citations_omitted: expect.any(Number) });
    expect((budgeted.citations as unknown[]).length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(budgeted).length).toBeLessThanOrEqual(1200);
    const hopeless = applyBudget({ ...result, data: { a: "x".repeat(50), b: "y".repeat(50) }, flags: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, i])) }, 100) as Record<string, unknown>;
    expect(hopeless).toMatchObject({ truncated: true, citations: [citations[0]], citations_omitted: 9 });
    // With room to spare, the legacy evidence fields stay alongside the citation.
    const roomy = applyBudget({ ...result, data: { a: "x".repeat(50) }, flags: Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`f${i}`, i])) }, 1000) as Record<string, unknown>;
    expect(roomy).toMatchObject({ truncated: true, source: info.name, url: "https://example.ie/api", licence: info.licence, attribution: info.attribution });
    expect(JSON.stringify(roomy).length).toBeLessThanOrEqual(4000);
  });

  it("does not stamp a packaged snapshot with the request time, and cites search hits as lookups", async () => {
    const snapshot: SourceModule = {
      info: { ...info, id: "snap" }, summary: "Packaged snapshot.", domain: "stats", tools: [],
      search: async () => [{ id: "snap:1", title: "One", url: "https://example.ie/records/1" }, { id: "snap:2", title: "Two", url: "https://example.ie" }],
      fetchById: async (key) => ({ id: `snap:${key}`, title: key, text: "packaged text", url: `https://example.ie/records/${key}`, metadata: {} })
    };
    const context = createContext({ fetch: fakeFetch([]), now: () => date });
    const { crossSourceTools } = await import("../cross/index.js");
    const client = await connectClient(buildServer({ modules: [snapshot], extraTools: crossSourceTools([snapshot]), context }));
    try {
      const fetched = await client.callTool({ name: "fetch", arguments: { id: "snap:1" } });
      expect(fetched.structuredContent).toMatchObject({ citations: [{ record_id: "snap:1", kind: "record", retrieved_at: null }] });
      const searched = await client.callTool({ name: "search", arguments: { query: "one" } });
      expect(searched.structuredContent).toMatchObject({ citations: [{ record_id: "snap:1", kind: "lookup" }, { record_id: "snap:2", kind: "documentation", canonical_url: "https://example.ie" }] });
    } finally { await client.close(); }
  });

  it("keeps data intact when it fits beside one compact citation", () => {
    const citations = Array.from({ length: 8 }, (_, i) => makeCitation(info, `https://example.ie/record/${i}`, { kind: "record", record_id: `r${i}`, retrieved_at: date.toISOString() }));
    const data = { rows: Array.from({ length: 12 }, (_, i) => ({ i, label: `row ${i}` })) };
    const result = { ...envelope(info, { data, url: "https://example.ie/api", retrievedAt: date }), citations };
    const budgeted = applyBudget(result, 500) as Record<string, unknown>;
    expect(budgeted.data).toEqual(data);
    expect(budgeted).not.toHaveProperty("truncated_at");
    expect((budgeted.citations as unknown[]).length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(budgeted).length).toBeLessThanOrEqual(2000);
  });

  it("rejects publisher links on a shared parent domain that is not the source's host", () => {
    const eu = { ...info, homepage: "https://ted.europa.eu/" };
    expect(makeCitation(eu, "https://other.europa.eu/x", { untrusted_url: true, kind: "record" })).toMatchObject({ kind: "documentation", canonical_url: "https://ted.europa.eu/" });
    expect(makeCitation({ ...eu, citationHosts: ["other.europa.eu"] }, "https://other.europa.eu/x", { untrusted_url: true, kind: "record" })).toMatchObject({ kind: "record" });
  });

  it("never returns less data than the same result without citations", () => {
    for (const stale of [false, true]) {
    const base = envelope(info, { data: { dims: Array.from({ length: 4 }, (_, i) => ({ code: `D${i}`, label: "x".repeat(120) })) }, url: "https://example.ie/api", retrievedAt: date, stale });
    const citations = Array.from({ length: 3 }, (_, i) => makeCitation(info, `https://example.ie/record/${i}`, { kind: "record", record_id: `r${i}`, retrieved_at: date.toISOString() }));
    for (const tokens of [150, 275, 325, 500]) {
      // origin/main had neither citations nor the freshness warning.
      const legacy: Record<string, unknown> = { ...base };
      delete legacy.citations;
      delete legacy.freshness_warning;
      const without = applyBudget(legacy, tokens) as Record<string, unknown>;
      const withCitations = applyBudget({ ...base, citations }, tokens) as Record<string, unknown>;
      expect(withCitations.data).toEqual(without.data);
      expect((withCitations.citations as unknown[]).length).toBeGreaterThanOrEqual(1);
      if (stale) expect(withCitations.freshness_warning).toEqual(expect.any(String));
    }
    }
  });

  it("treats a publisher field named citations inside data as ordinary data", () => {
    const result = envelope(info, { data: { notice: { id: "n1", citations: Array.from({ length: 20 }, (_, i) => `${i} ${"c".repeat(150)}`) } }, url: "https://example.ie/api", retrievedAt: date });
    const budgeted = applyBudget(result, 500) as { data?: { notice?: { id: string; citations: unknown[] } } };
    expect(budgeted.data?.notice?.id).toBe("n1");
    expect(budgeted.data?.notice?.citations.length).toBeGreaterThan(0);
  });
});
