import { describe, expect, it } from "vitest";
import { callTool } from "../../../test/helpers/callTool.js";
import { fakeFetch } from "../../../test/helpers/fakeFetch.js";
import { connectClient } from "../../../test/helpers/mcpClient.js";
import { createContext } from "../../gateway/context.js";
import { DEFAULT_MAX_TOKENS, estimateTokens } from "../../gateway/envelope.js";
import { createAppServer } from "../../registry.js";
import { COUNTIES } from "../ppr/parse.js";
import snapshot from "./housing-2022.json" with { type: "json" };
import { dataGovIeModule } from "./index.js";

const operation = "datagov_housing_affordability";
const read = (args: unknown) => callTool(dataGovIeModule, operation, args, fakeFetch([]));

describe("county housing affordability", () => {
  it("returns all counties with evidence and reconciled ratios under the default ireland_call budget", async () => {
    const fetch = fakeFetch([]);
    const client = await connectClient(createAppServer(createContext({ fetch })));
    try {
      const result = await client.callTool({ name: "ireland_call", arguments: { source: "data-gov-ie", operation, args: {} } });
      expect(result.isError).not.toBe(true);
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      expect(estimateTokens(text)).toBeLessThanOrEqual(DEFAULT_MAX_TOKENS);
      const body = JSON.parse(text);
      expect(body).toMatchObject({ operation, truncated: false, cached: true, data: { year: 2022 } });
      expect(body.retrieved_at).toBe(snapshot.retrieved_at);
      expect(body.data.as_of).toBe(snapshot.as_of);
      expect(Date.parse(body.retrieved_at)).toBeGreaterThanOrEqual(Date.parse(body.data.as_of));
      expect(body.data.method).toMatch(/gross/i);
      expect(body.data.method).toMatch(/historical/i);
      expect(body.data.method).toMatch(/Frontier Series/);
      expect(body.data.method).toMatch(/average monthly registered rent/);
      expect(body.data.sources.map((s: { table: string }) => s.table).sort()).toEqual(["GPIIA05", "HPA02", "RIA02"]);
      for (const source of body.data.sources) expect(source.url).toMatch(/^https:\/\//);
      expect(body.data.counties.map((row: { county: string }) => row.county)).toEqual(COUNTIES);
      for (const row of body.data.counties) {
        expect(row.net_eur).toBeGreaterThan(0);
        expect(row.gross_eur).toBeGreaterThan(row.net_eur);
        expect(row.price_to_income).toBe(Number((row.price_eur / row.gross_eur).toFixed(2)));
        expect(row.rent_pct).toBe(Number((row.rent_eur * 1200 / row.gross_eur).toFixed(1)));
      }
      expect(fetch.calls).toHaveLength(0);
    } finally { await client.close(); }
  });

  it("filters by name or list, ignoring case, whitespace and duplicates", async () => {
    expect((await read({ county: " dUbLiN " })).body.data.counties).toEqual([{
      county: "Dublin", gross_eur: 71123, net_eur: 58992, price_eur: 430000,
      rent_eur: 1856.43, price_to_income: 6.05, rent_pct: 31.3
    }]);
    const result = await read({ counties: ["Sligo", "CORK", "sligo"] });
    expect(result.body.data.counties).toEqual([expect.objectContaining({ county: "Cork" }), expect.objectContaining({ county: "Sligo" })]);
  });

  it.each([
    { county: " " }, { counties: [] }, { county: "Sligo", counties: ["Meath"] },
    { counties: ["Cork", "Atlantis"] }, { county: "Belfast" }, { counties: Array(27).fill("Cork") }
  ])("rejects invalid filters instead of returning a partial comparison (%#)", async (args) => {
    const result = await read(args);
    expect(result.ok).toBe(false);
    expect(result.body.error).toMatchObject({ code: "BAD_ARGS", hint: expect.any(String) });
  });
});
