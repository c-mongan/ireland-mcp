import { describe, expect, it } from "vitest";
import { callTool } from "../../../test/helpers/callTool.js";
import { fakeFetch } from "../../../test/helpers/fakeFetch.js";
import { createContext, MINUTE } from "../../gateway/context.js";
import { dataGovIeModule } from "../data-gov-ie/index.js";
import { smartDublinModule } from "../smart-dublin/index.js";

const live = "f4677dac-bb30-412e-95a8-d3c22134e3c0";
const details = "c609d229-f7fe-4da9-a065-1e44f65bc7dc";
const host = /^https:\/\/data\.corkcity\.ie\/api\/3\/action\/datastore_search\?/;
const fixed = { _id: 1, identifier: 1, name: "Paul Street", spaces: 749, latitude: 51.9, longitude: -8.47 };
const reading = { ...fixed, free_spaces: 115, date: "2026-12-18T00:50:01" };
const base = Date.parse("2026-12-18T00:52:00Z");
const payload = (records: Record<string, unknown>[], resource_id = live, total = records.length) => JSON.stringify({
  success: true, result: { resource_id, total, records, fields: [{ id: "_id", type: "int" }, { id: "identifier", type: "int4" }] }
});
const tool = "datagov_query_datastore";

describe("Cork City Council parking", () => {
  it("uses the publisher for the two fixed resource IDs and preserves paging, filters, full text and provenance", async () => {
    const fetch = fakeFetch([
      { match: (url) => host.test(url) && url.includes(live), body: payload([reading], live, 8) },
      { match: host, body: payload([fixed], details) }
    ]);
    const ctx = createContext({ fetch, now: () => new Date(base) });
    const args = { resource_id: live.toUpperCase(), q: "Paul Street", filters: { identifier: 1 }, offset: 2, limit: 1 };
    const { body } = await callTool(dataGovIeModule, tool, args, ctx);
    expect(body).toMatchObject({
      source: "Cork City Council", licence: "Creative Commons Attribution", attribution: expect.stringContaining("Cork City Council"),
      truncated: true, retrieved_at: new Date(base).toISOString(),
      data: { total: 8, fields: [{ name: "identifier", type: "int4" }], records: [reading], outdated_identifiers: [] }
    });
    expect(body.url).toMatch(host);
    expect(Object.fromEntries(new URL(body.url).searchParams)).toEqual({
      resource_id: live, q: "Paul Street", filters: '{"identifier":1}', offset: "2", limit: "1"
    });
    const other = await callTool(dataGovIeModule, tool, { resource_id: details }, ctx);
    expect(other.body.data.records).toEqual([fixed]);
    expect(other.body.data.outdated_identifiers).toBeUndefined();
    expect(other.body.url).toContain(details);
  });

  it("rechecks the age of each cached reading and withholds unknown, old or future counts", async () => {
    let now = base;
    const records = [
      { ...reading, date: "2026-12-18T00:37:05", free_spaces: 0 },
      { ...reading, identifier: 2, date: "2026-01-22T14:35:02" },
      { ...reading, identifier: 3, free_spaces: null },
      { ...reading, identifier: 4, date: null },
      { ...reading, identifier: 5, date: "2026-12-19T02:00:00" }
    ];
    const fetch = fakeFetch([{ match: host, body: payload(records) }]);
    const ctx = createContext({ fetch, now: () => new Date(now) });
    const read = () => callTool(dataGovIeModule, tool, { resource_id: live }, ctx);
    const first = await read();
    expect(first.body.data.outdated_identifiers).toEqual([2, 3, 4, 5]);
    expect(first.body.data.records.map((r: typeof reading) => r.free_spaces)).toEqual([0, null, null, null, null]);
    expect(first.body.data.records[1]).toMatchObject({ date: "2026-01-22T14:35:02", last_reported_free_spaces: 115 });
    expect(first.body.data.freshness_note).toMatch(/no time zone/);
    now += 10_000;
    const second = await read();
    expect(second.body.data.outdated_identifiers).toEqual([1, 2, 3, 4, 5]);
    expect(second.body.retrieved_at).toBe(new Date(base).toISOString());
    expect(fetch.calls).toHaveLength(1);
    now += MINUTE;
    await read();
    expect(fetch.calls).toHaveLength(2);
  });

  it("interprets the publisher clock in Irish summer time and excludes counts when capacity is unknown", async () => {
    const date = "2026-07-12T10:01:00";
    const fetch = fakeFetch([{ match: host, body: payload([{ ...reading, date }, { ...reading, identifier: 2, date, spaces: null }]) }]);
    const ctx = createContext({ fetch, now: () => new Date("2026-07-12T09:05:00Z") });
    const result = await callTool(dataGovIeModule, tool, { resource_id: live }, ctx);
    expect(result.body.data.outdated_identifiers).toEqual([2]);
    expect(result.body.data.records.map((r: typeof reading) => r.free_spaces)).toEqual([115, null]);
  });

  it("rejects availability supplied by the static details resource", async () => {
    const fetch = fakeFetch([{ match: host, body: payload([reading], details) }]);
    const result = await callTool(dataGovIeModule, tool, { resource_id: details }, fetch);
    expect(result.body.error?.code).toBe("UPSTREAM_DOWN");
  });

  it("withholds even recent availability when the cached response is stale", async () => {
    let now = base;
    const fetch = fakeFetch([
      { match: () => now === base, body: payload([reading]) },
      { match: host, body: "Unavailable", status: 429 }
    ]);
    const ctx = createContext({ fetch, now: () => new Date(now) });
    const read = () => callTool(dataGovIeModule, tool, { resource_id: live }, ctx);
    expect((await read()).body.data.records[0].free_spaces).toBe(115);
    now += MINUTE + 1;
    expect((await read()).body).toMatchObject({ stale: true, data: { records: [{ free_spaces: null }], outdated_identifiers: [1] } });
  });

  it.each([payload([reading], details), payload([{ ...reading, name: "" }]), payload([{ ...reading, free_spaces: 800 }])])(
    "rejects a wrong resource or malformed reading before caching", async (bad) => {
      let calls = 0;
      const fetch = fakeFetch([{ match: () => ++calls === 1, body: bad }, { match: host, body: payload([reading]) }]);
      const ctx = createContext({ fetch, now: () => new Date(base) });
      const read = () => callTool(dataGovIeModule, tool, { resource_id: live }, ctx);
      expect((await read()).body.error?.code).toBe("UPSTREAM_DOWN");
      expect((await read()).body.data.records[0]).toEqual(reading);
    }
  );

  it("keeps all other resources and portals on their original host and contract", async () => {
    const fetch = fakeFetch([{ match: /datastore_search/, body: payload([fixed]) }]);
    const other = await callTool(dataGovIeModule, tool, { resource_id: "00000000-0000-0000-0000-000000000000" }, fetch);
    const dublin = await callTool(smartDublinModule, "smartdublin_query_datastore", { resource_id: live }, fetch);
    expect(other.body.url).toMatch(/^https:\/\/data\.gov\.ie\//);
    expect(dublin.body.url).toMatch(/^https:\/\/data\.smartdublin\.ie\//);
    for (const result of [other, dublin]) {
      expect(result.body.data).toEqual({ total: 1, fields: [{ name: "identifier", type: "int4" }], records: [fixed] });
      expect(result.body.source).not.toContain("Cork");
    }
  });
});

it.each([
  ["2026-10-25T01:05:00","2026-10-25T01:10:00Z",null],
  ["2026-07-14T09:05:00","2026-07-14T08:10:00Z",115]
])("interprets Irish local time and withholds an ambiguous autumn reading %s", async (date, instant, expected) => {
  const fetch = fakeFetch([{match:host,body:payload([{...reading,date}])}]);
  const ctx = createContext({fetch,now:()=>new Date(instant)});
  const result = await callTool(dataGovIeModule, tool, {resource_id:live},ctx);
  expect(result.body.data.records[0].free_spaces).toBe(expected);
});
