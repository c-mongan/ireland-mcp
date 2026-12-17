import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fakeFetch, type Route } from "../../../test/helpers/fakeFetch.js";
import { callTool, fixturePath } from "../../../test/helpers/callTool.js";
import { createContext } from "../../gateway/context.js";
import { legislationModule as mod, toText } from "./index.js";

const f = (n: string) => fixturePath(import.meta.url, n);
const routes: Route[] = [
  { match: /eli\/2018\/act\/7\/enacted\/en\/xml$/, file: f("act-2018-7.xml") },
  { match: /eli\/2018\/act\/$/, file: f("year-2018.html") },
  { match: /eli\/2025\/act\/$/, file: f("year-2025-multiline.html") },
  { match: /eli\/\d{4}\/act\/$/, body: "<html><table></table></html>" },
  { match: /eli\/2018\/act\/99\/enacted\/en\/xml$/, status: 404, body: "" }
];

describe("legislation module", () => {
  it("lists and filters Acts for a year", async () => {
    const { body } = await callTool(mod, "legislation_list_acts", { year: 2018, query: "data protection" }, fakeFetch(routes));
    expect(body.data.acts).toEqual([{ number: 7, title: "Data Protection Act 2018", url: "https://www.irishstatutebook.ie/eli/2018/act/7/enacted/en/html" }]);
  });

  it("parses the multi-line listing layout used for recent years", async () => {
    const { body } = await callTool(mod, "legislation_list_acts", { year: 2025 }, fakeFetch(routes));
    expect(body.data.total).toBe(2);
    expect(body.data.acts[1]).toMatchObject({ number: 2, url: "https://www.irishstatutebook.ie/eli/2025/act/2/enacted/en/html" });
    expect(body.data.acts[0].title).toMatch(/Act 2025$/);
  });

  it("returns act metadata and the table of sections", async () => {
    const { body } = await callTool(mod, "legislation_get_act", { year: 2018, number: 7 }, fakeFetch(routes));
    expect(body.data).toMatchObject({ title: "Data Protection Act 2018", enacted: "2018-05-24" });
    expect(body.data.sections.slice(0, 2)).toEqual([
      { id: "1", number: "1", heading: "Short title, citation and commencement" },
      { id: "2", number: "2", heading: "Interpretation" }
    ]);
  });

  it("returns readable section text without footnotes", async () => {
    const { body } = await callTool(mod, "legislation_get_section", { year: 2018, number: 7, section: "2" }, fakeFetch(routes));
    expect(body.data.heading).toBe("Interpretation");
    expect(body.data.text).toContain("“Act of 1988” means the Data Protection Act 1988;");
    expect(body.data.text).not.toContain("OJ No. L 119");
    expect(body.data.text).not.toContain("Designation by appropriate authority");
    const missing = await callTool(mod, "legislation_get_section", { year: 2018, number: 7, section: "999" }, fakeFetch(routes));
    expect(missing.body.error.code).toBe("NOT_FOUND");
  });

  it("cites the enacted provision, including its ELI and a short quotation from that section", async () => {
    const stored = "2026-10-26T12:00:00.000Z";
    const ctx = createContext({ fetch: fakeFetch(routes), now: () => new Date(stored), env: {} });
    const { body } = await callTool(mod, "legislation_get_section", { year: 2018, number: 7, section: "2" }, ctx);
    const expected = {
      kind: "record", record_id: "2018/7/s2", publisher: "Office of the Attorney General",
      canonical_url: "https://www.irishstatutebook.ie/eli/2018/act/7/section/2/enacted/en/html",
      as_of: "2018-05-24", version: "enacted", retrieved_at: stored,
      snippet: expect.stringContaining("“Act of 1988” means the Data Protection Act 1988;")
    };
    expect(body.citations).toEqual([expect.objectContaining(expected)]);
    const doc = await mod.fetchById!("2018/7/s2", ctx);
    expect(doc.citation).toMatchObject({ publisher: expected.publisher, as_of: expected.as_of, version: "enacted", retrieved_at: stored, stale: false, snippet: expected.snippet });
    expect(String(doc.citation?.snippet).split(/\s+/)).toHaveLength(25);
    expect(doc.metadata).toEqual({ year: 2018, number: 7, section: "2", licence: expect.any(String) });
  });

  it.each([
    ["year", "<year>2018</year>", "<year>2019</year>"],
    ["number", "<number>7</number>", "<number>8</number>"],
    ["type", "<act>", "<si><act>"],
    ["conflicting declared type", "<!DOCTYPE act", "<!DOCTYPE si"],
    ["missing number", "<number>7</number>", ""],
    ["duplicate number", "<number>7</number>", "<number>7</number><number>8</number>"]
  ])("rejects an Act with an unverifiable %s before citing or caching it", async (_field, from, to) => {
    const xml = readFileSync(f("act-2018-7.xml"), "utf8");
    expect(xml).toContain(from);
    const fetch = fakeFetch([{ match: /\/act\/7\/enacted\/en\/xml$/, body: xml.replace(from, to) }]);
    const ctx = createContext({ fetch, env: {} });
    const args = { year: 2018, number: 7 };
    for (const [tool, input] of [["legislation_get_act", args], ["legislation_get_section", { ...args, section: "2" }]] as const) {
      const { body } = await callTool(mod, tool, input, ctx);
      expect(body.error).toMatchObject({ code: "UPSTREAM_DOWN", message: expect.stringMatching(/verify.*identity/i) });
      expect(body.citations).toBeUndefined();
    }
    await expect(mod.fetchById!("2018/7", ctx)).rejects.toMatchObject({ code: "UPSTREAM_DOWN" });
    await expect(mod.fetchById!("2018/7/s2", ctx)).rejects.toMatchObject({ code: "UPSTREAM_DOWN" });
    expect(fetch.calls).toHaveLength(4);
  });

  it("rejects section text when its printed number conflicts with the section ID", async () => {
    const xml = readFileSync(f("act-2018-7.xml"), "utf8");
    const wrongNumber = /(<sect id="SEC2">\s*<number>)2\./;
    expect(xml).toMatch(wrongNumber);
    const ctx = createContext({ fetch: fakeFetch([{ match: /\/act\/7\/enacted\/en\/xml$/, body: xml.replace(wrongNumber, (_match, prefix: string) => `${prefix}3.`) }]), env: {} });
    const { body } = await callTool(mod, "legislation_get_section", { year: 2018, number: 7, section: "2" }, ctx);
    expect(body.error).toMatchObject({ code: "UPSTREAM_DOWN", message: expect.stringMatching(/verify.*identity/i) });
    expect(body.citations).toBeUndefined();
    await expect(mod.fetchById!("2018/7/s2", ctx)).rejects.toMatchObject({ code: "UPSTREAM_DOWN" });
  });

  it("maps unknown Acts and impossible years to typed errors", async () => {
    expect((await callTool(mod, "legislation_get_act", { year: 2018, number: 99 }, fakeFetch(routes))).body.error.code).toBe("NOT_FOUND");
    expect((await callTool(mod, "legislation_get_act", { year: 2099, number: 1 }, fakeFetch(routes))).body.error.code).toBe("BAD_ARGS");
  });

  it("supports cross-source search and fetch", async () => {
    const ctx = createContext({ fetch: fakeFetch(routes) });
    const hits = await mod.search!("Data Protection Act 2018", 5, ctx);
    expect(hits).toEqual([{ id: "legislation:2018/7", title: "Data Protection Act 2018", url: expect.stringContaining("/eli/2018/act/7/") }]);
    const doc = await mod.fetchById!("2018/7/s2", ctx);
    expect(doc.title).toBe("Data Protection Act 2018, section 2");
    expect(doc.url).toContain("/section/2/");
  });

  it("toText leaves no tag fragments behind and tolerates invalid entities", () => {
    expect(toText("<<b>script>alert(1)<</b>/script>")).toBe("scriptalert(1)/script");
    expect(toText("a <fn>x<fn>y</fn>z</fn> b")).not.toMatch(/[<>]/);
    expect(toText("<p>Section&#160;1 &lt;b&gt; &#x2014; ok</p>")).toBe("Section\u00a01 <b> — ok");
    expect(toText("bad &#99999999; and &#xFFFFFFF; stay")).toBe("bad &#99999999; and &#xFFFFFFF; stay");
  });
});
