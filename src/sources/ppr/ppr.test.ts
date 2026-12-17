import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { fakeFetch, type Route } from "../../../test/helpers/fakeFetch.js";
import { callTool, fixturePath } from "../../../test/helpers/callTool.js";
import { createContext } from "../../gateway/context.js";
import { buildPprIndex } from "./build.js";
import { createPprModule } from "./index.js";
import { decodeIndex, encodeIndex, MemoryIndexStore } from "./indexStore.js";
import { csvUrl, parsePprCsv, splitCsvLine } from "./parse.js";

const csv = fixturePath(import.meta.url, "ppr-sample-1252.csv");
const now = () => new Date("2026-10-05T12:00:00Z");
const routes: Route[] = [{ match: /PPR-20\d\d(-[A-Za-z]+)?\.csv\/\$FILE/, file: csv }];

describe("PPR parsing", () => {
  it("decodes Windows-1252, normalises dates and euro prices", async () => {
    const rows = parsePprCsv(await readFile(csv));
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual(["2026-01-05", "1 FICTIONAL TERRACE, ORANMORE, GALWAY", "Galway", "H91X001", 200000, 0, "Second-Hand Dwelling house /Apartment", ""]);
    expect(rows[2]![5]).toBe(2);
    expect(rows[3]![5]).toBe(1);
    expect(rows[5]![1]).toContain("BÓTHAR NA TRÁ");
    expect(rows[4]![4]).toBe(725500);
  });

  it("splits quoted CSV fields with commas and doubled quotes", () => {
    expect(splitCsvLine('"a, b","c ""d""",e')).toEqual(["a, b", 'c "d"', "e"]);
  });
});

describe("PPR module", () => {
  it("searches a county live when no index exists", async () => {
    const mod = createPprModule({ store: new MemoryIndexStore() });
    const fetch = fakeFetch(routes);
    const { body } = await callTool(mod, "ppr_search_sales", { county: "Galway", address: "oranmore", from: "2026-01-01" }, createContext({ fetch, now }));
    expect(body.data.total).toBe(1);
    expect(body.data.sales[0]).toMatchObject({ date: "2026-01-05", price_eur: 200000, eircode: "H91X001", not_full_market_price: false });
    expect(fetch.calls[0]!.url).toContain("PPR-2026-Galway.csv");
  });

  it("attributes both years of county search and stats to the files and retrievals used", async () => {
    const mod = createPprModule({ store: new MemoryIndexStore() });
    const old = now().getTime();
    let clock = old;
    const urls = [csvUrl(2025, "Galway"), csvUrl(2026, "Galway")];
    const fetch = fakeFetch(urls.map((url, i) => ({
      match: (actual: string) => actual === url,
      body: `date,address,county,eircode,price,non-market,VAT,description,size\n05/01/${2025 + i},FICTIONAL TERRACE,Galway,,${200000 + i * 100000},No,No,Second-Hand,`
    })));
    const ctx = createContext({ fetch, now: () => new Date(clock) });
    await callTool(mod, "ppr_price_stats", { county: "Galway", to: "2025-12-31" }, ctx);
    clock += 3_600_000;

    const args = { county: "Galway", from: "2025-01-01", to: "2026-12-31" };
    const { body: search } = await callTool(mod, "ppr_search_sales", { ...args, limit: 1 }, ctx);
    const current = clock;
    clock += 3_600_000;
    const { body: stats } = await callTool(mod, "ppr_price_stats", args, ctx);
    expect(fetch.calls.map(call => call.url)).toEqual(urls);
    expect(search.data).toMatchObject({ total: 2, next_offset: 1, sales: [{ date: "2026-01-05" }] });
    expect(stats.data).toMatchObject({ count: 2, median_eur: 250000 });
    expect(search.cached).toBe(false);
    expect(stats.cached).toBe(true);
    for (const body of [search, stats]) {
      // The legacy url stays the latest direct CSV, as before citations; every file read is cited.
      expect(body.url).toBe(urls[1]);
      expect(body.retrieved_at).toBe(new Date(old).toISOString());
      expect(body.citations).toMatchObject(urls.map((url, i) => ({
        kind: "dataset", canonical_url: url, retrieved_at: new Date(i === 0 ? old : current).toISOString()
      })));
    }
  });

  it("serves an indexed range that ends after the published years, as before citations", async () => {
    const store = new MemoryIndexStore({ built_at: "2026-10-04T12:00:00Z", years: [2025, 2026], rows: [] });
    const { ok } = await callTool(createPprModule({ store }), "ppr_price_stats", { to: "2027-01-01", from: "2027-01-01" }, createContext({ fetch: fakeFetch([]), now }));
    expect(ok).toBe(true);
  });

  it("requires a county without an index and rejects long live ranges", async () => {
    const mod = createPprModule({ store: new MemoryIndexStore() });
    const ctx = createContext({ fetch: fakeFetch(routes), now });
    expect((await callTool(mod, "ppr_price_stats", {}, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "ppr_price_stats", { county: "Cork", from: "2015-01-01" }, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "ppr_price_stats", { county: "Cork", to: "2027-01-01" }, ctx)).body.error.code).toBe("BAD_ARGS");
  });

  it("builds a national index and answers stats from it", async () => {
    const store = new MemoryIndexStore();
    const fetch = fakeFetch(routes);
    const timeAt = (hours: number) => new Date(now().getTime() + hours * 3_600_000);
    const buildCtx = createContext({ fetch, now: () => timeAt(fetch.calls.length) });
    const index = await buildPprIndex(buildCtx, store, [2025, 2026]);
    expect(index.rows[0]![0]).toBe("2026-04-02");
    const persisted = decodeIndex(encodeIndex(index));
    expect(persisted.rows).toHaveLength(6);

    const mod = createPprModule({ store: new MemoryIndexStore(persisted) });
    const ctx = createContext({ fetch, now: () => timeAt(3) });
    const { body } = await callTool(mod, "ppr_price_stats", { eircode: "d03" }, ctx);
    expect(body.data).toMatchObject({ count: 2, median_eur: 667750, min_eur: 610000, max_eur: 725500, second_hand_count: 2 });
    expect(body.data.source).toContain("index built");
    expect(body.retrieved_at).toBe(timeAt(1).toISOString());
    expect(body.citations).toMatchObject([2025, 2026].map((year, i) => ({
      kind: "dataset", canonical_url: csvUrl(year), retrieved_at: timeAt(i + 1).toISOString()
    })));
    const narrow = await callTool(mod, "ppr_price_stats", { from: "2026-01-01" }, ctx);
    expect(narrow.body.citations).toMatchObject([{ canonical_url: csvUrl(2026) }]);
    expect(fetch.calls.map(call => call.url)).toEqual([csvUrl(2025), csvUrl(2026)]);
  });

  it("qualifies legacy indices without recorded CSV retrievals", async () => {
    const store = new MemoryIndexStore({ built_at: "2026-10-04T12:00:00Z", years: [2025, 2026], rows: [] });
    const mod = createPprModule({ store });
    const fetch = fakeFetch([]);
    const { body } = await callTool(mod, "ppr_price_stats", { from: "2025-01-01" }, createContext({ fetch, now }));
    expect(fetch.calls).toHaveLength(0);
    expect(body.data.source).toBe("index built 2026-10-04T12:00:00Z");
    expect(body.citations).toMatchObject([{ kind: "lookup", canonical_url: body.url, retrieved_at: null }]);
    expect(body.url).not.toContain(".csv");
  });

  it.each([
    { url: csvUrl(2025), retrieved_at: now().toISOString() },
    { url: csvUrl(2026), retrieved_at: "not a timestamp" }
  ])("qualifies incomplete indexed provenance without dropping valid files (%o)", async (badFile) => {
    const store = new MemoryIndexStore({
      built_at: now().toISOString(), years: [2025, 2026], rows: [],
      files: { 2025: { url: csvUrl(2025), retrieved_at: now().toISOString() }, 2026: badFile }
    });
    const mod = createPprModule({ store });
    const { body } = await callTool(mod, "ppr_price_stats", { from: "2025-01-01" }, createContext({ fetch: fakeFetch([]), now }));
    expect(body.citations).toMatchObject([
      { kind: "dataset", canonical_url: csvUrl(2025), retrieved_at: now().toISOString() },
      { kind: "lookup", canonical_url: body.url, retrieved_at: null }
    ]);
  });

  it("sorts and filters by price and property type", async () => {
    const store = new MemoryIndexStore();
    const ctx = createContext({ fetch: fakeFetch(routes), now });
    await buildPprIndex(ctx, store, [2026]);
    const mod = createPprModule({ store });
    const { body } = await callTool(mod, "ppr_search_sales", { include_non_market: true, sort: "price_asc", limit: 2 }, ctx);
    expect(body.data.sales.map((s: { price_eur: number }) => s.price_eur)).toEqual([95000, 200000]);
    expect(body.truncated).toBe(true);
    expect(body.data).toMatchObject({ offset: 0, next_offset: 2 });
    const next = await callTool(mod, "ppr_search_sales", { include_non_market: true, sort: "price_asc", limit: 2, offset: 1 }, ctx);
    expect(next.body.data.sales[0].price_eur).toBe(200000);
    const fresh = await callTool(mod, "ppr_search_sales", { property: "new" }, ctx);
    expect(fresh.body.data.sales[0]).toMatchObject({ vat_exclusive: true, size: "less than 38 sq metres" });
  });
});
