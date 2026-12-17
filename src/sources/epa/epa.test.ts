import { describe, expect, it } from "vitest";
import { callTool, fixturePath } from "../../../test/helpers/callTool.js";
import { fakeFetch } from "../../../test/helpers/fakeFetch.js";
import { createContext } from "../../gateway/context.js";
import { epaModule } from "./index.js";

type SearchBody = { data: { total: number; results: Array<{ name: string; type: string; code: string }> } };
type WaterbodyBody = { data: { code: string; name: string; tier1_risk: string; status_cycles: unknown[] } };
const fx = (name: string) => fixturePath(import.meta.url, name);

describe("epa", () => {
  it("searches WFD catchments and waterbodies", async () => {
    const fetch = fakeFetch([{ match: /\/api\/search\?v=Suir&page=1&size=5/, file: fx("wfd-search-suir.json") }]);
    const result = await callTool<SearchBody>(epaModule, "epa_wfd_search", { query: "Suir", limit: 5 }, fetch);
    expect(result.ok).toBe(true);
    expect(result.body.data.total).toBe(45);
    expect(result.body.data.results[0]).toMatchObject({ name: "Suir", type: "Catchment", code: "16" });
  });

  it("returns compact waterbody risk and status cycles", async () => {
    const fetch = fakeFetch([{ match: /\/api\/waterbody\/IE_SE_16B020080$/, file: fx("waterbody-blackwater.json") }]);
    const result = await callTool<WaterbodyBody>(epaModule, "epa_wfd_waterbody", { code: "IE_SE_16B020080" }, fetch);
    expect(result.ok).toBe(true);
    expect(result.body.data).toMatchObject({ code: "IE_SE_16B020080", name: "BLACKWATER (KILMACOW)_010", tier1_risk: "Not at risk" });
    expect(result.body.data.status_cycles.length).toBeGreaterThan(0);
  });

  it("refuses to cite a waterbody response for a different code", async () => {
    const wrong = JSON.stringify({ Code: "IE_SE_16B020081", Name: "Other" });
    const fetch = fakeFetch([{ match: /\/api\/waterbody\//, body: wrong }]);
    const { ok, body } = await callTool(epaModule, "epa_wfd_waterbody", { code: "IE_SE_16B020080" }, fetch);
    expect(ok).toBe(false);
    expect(body.error.code).toBe("NOT_FOUND");
    await expect(epaModule.fetchById!("wfd:IE_SE_16B020080", createContext({ fetch }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    const numeric = fakeFetch([{ match: /\/api\/waterbody\/17$/, body: JSON.stringify({ Code: 16, Name: "Suir" }) }]);
    await expect(epaModule.fetchById!("wfd:17", createContext({ fetch: numeric }))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
