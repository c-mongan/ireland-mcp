import { describe, expect, it } from "vitest";
import { callTool } from "../../../test/helpers/callTool.js";
import { fakeFetch } from "../../../test/helpers/fakeFetch.js";
import { createContext, DAY } from "../../gateway/context.js";
import snapshot from "./voted-expenditure.json" with { type: "json" };
import { dataGovIeModule } from "./index.js";

const url = "https://databank.per.gov.ie/Expenditure.aspx?rep=OpenDataSourceCSV";
const header = "Year,Dept_Level_1,Dept_Level_2,Exp_Level_1,Exp_Level_2,Amount_Value,Type";
const sample = [
  header,
  ...Object.entries(snapshot.row_counts).map(([key, count]) => {
    const year = Number(key);
    const existing = year === 2026 ? 6 : 2;
    const filler = (year + ",Health,Unit,Current,Pay,(1),A IN A\n").repeat(count - existing);
    return year < 2024
      ? filler + year + ",Health,Unit,Current,Pay,10,Program\n" + year + ",Health,Unit,,Capital,1,Program"
      : filler.trimEnd();
  }),
  '2026,"Health, Group ",Agency,Current,Pay ,"1,225",Program',
  '2026,"Health, Group",Agency,Current,Non Pay,(25),Program',
  '2026,"Health, Group",Other,,Capital ,200,Program',
  '2026,"Health, Group",Other,Current,Non Pay,(12),A In A',
  '2026,Education,Schools,Current,Non Pay,75,Program',
  '2026,Education,Schools,,Capital,(20),A IN A',
  '2025,Health,Unit,Current,Pay,123,Program',
  '2025,Health,Unit,,Capital,123,Program',
  '2024,Health,Unit,Current,Pay,84,Program',
  '2024,Health,Unit,,Capital,10,Program'
].join("\r\n");
const operation = "datagov_voted_expenditure";
const route = (body: string) => ({ match: (target: string) => target === url, body });

describe("voted expenditure", () => {
  it("uses gross programme lines once, retains negative adjustments and converts thousands to euro", async () => {
    const fetch = fakeFetch([route(sample)]);
    const ctx = createContext({ fetch });
    const latest = await callTool(dataGovIeModule, operation, {}, ctx);
    expect(latest.body).toMatchObject({
      source: expect.stringContaining("Voted Public Expenditure"),
      url, licence: expect.stringContaining("CC BY 4.0"), truncated: false,
      data: {
        year: 2026, latest_year: 2026, available_years: snapshot.available, basis: "Revised estimate",
        gross_eur: 1_475_000, current_eur: 1_275_000, capital_eur: 200_000, unit: "EUR",
        departments: [
          { department: "Health, Group", gross_eur: 1_400_000, current_eur: 1_200_000, capital_eur: 200_000 },
          { department: "Education", gross_eur: 75_000, current_eur: 75_000, capital_eur: 0 }
        ]
      }
    });
    const prior = await callTool(dataGovIeModule, operation, { year: 2025 }, ctx);
    expect(prior.body.data).toMatchObject({ basis: "Provisional outturn estimate", gross_eur: 246_000 });
    expect((await callTool(dataGovIeModule, operation, { year: 2024 }, ctx)).body.data.basis).toBe("Actual outturn");
    expect((await callTool(dataGovIeModule, operation, { year: 2027 }, ctx)).body.error.code).toBe("NOT_FOUND");
    expect(fetch.calls).toHaveLength(1);
  });

  it.each([
    header,
    "<html>error</html>", sample.replace("1,225", "1,22"),
    sample.replace("Program", "Total"), sample.replace("Capital ", "Other"),
    sample.replace("Dept_Level_1", "Dept_Level_2"), sample.replace("200,Program", "200,Program,extra"),
    sample.replace("1,225", "9007199254740991"), sample.replace("Health, Group ", " ")
  ])("rejects malformed or partial exports without caching them (%#)", async (bad) => {
    let first = true;
    const fetch = fakeFetch([{ match: () => { const match = first; first = false; return match; }, body: bad }, route(sample)]);
    const ctx = createContext({ fetch });
    expect((await callTool(dataGovIeModule, operation, {}, ctx)).body.error.code).toBe("UPSTREAM_DOWN");
    expect((await callTool(dataGovIeModule, operation, {}, ctx)).body.data.gross_eur).toBe(1_475_000);
  });

  it("keeps the original retrieval time when falling back to an expired export", async () => {
    let clock = Date.parse("2026-12-01T10:00:00Z");
    let down = false;
    const fetch = fakeFetch([{ match: () => down, status: 429 }, route(sample)]);
    const ctx = createContext({ fetch, now: () => new Date(clock) });
    const first = await callTool(dataGovIeModule, operation, {}, ctx);
    clock += DAY + 1;
    down = true;
    expect((await callTool(dataGovIeModule, operation, {}, ctx)).body).toMatchObject({
      stale: true, cached: true, retrieved_at: first.body.retrieved_at, data: { ...first.body.data, snapshot_date: "2026-12-01" }
    });
  });
});

it("reports the dated publisher snapshot only on transport failure", async () => {
  const offline = async () => { throw new Error("Offline"); };
  const result = await callTool(dataGovIeModule, operation, { year: 2026 }, offline);
  expect(result.body).toMatchObject({
    cached: true, stale: true, truncated: false,
    data: { snapshot_date: result.body.retrieved_at?.slice(0, 10), export_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      year: 2026, gross_eur: 117_385_192_000, capital_eur: 19_106_025_000, current_eur: 98_279_167_000 }
  });
  expect(result.body.data.departments).toHaveLength(18);
  expect(result.body.data.departments).toContainEqual(expect.objectContaining({ department: "Health Group", gross_eur: 27_350_013_000 }));
  const denied = fakeFetch([{ ...route("access denied"), status: 403 }]);
  expect((await callTool(dataGovIeModule, operation, {}, denied)).ok).toBe(false);
});


it("rejects a line-boundary truncation of the publisher accounts export", async () => {
  const csv = sample.replace("2026,Education,Schools,,Capital,(20),A IN A\r\n", "");
  const result = await callTool(dataGovIeModule, operation, {}, fakeFetch([route(csv)]));
  expect(result.body.error?.code).toBe("UPSTREAM_DOWN");
});

it("serves consecutive years without repeatedly contacting an offline publisher", async () => {
  let clock = Date.parse("2026-12-18T12:00:00Z");
  let calls = 0;
  const ctx = createContext({fetch: async () => { calls++; throw Error("offline"); }, now: () => new Date(clock)});
  const read = (year: number) => callTool(dataGovIeModule, operation, { year }, ctx);
  expect((await read(2026)).body.stale).toBe(true);
  const first = calls;
  expect((await read(2025)).body.data.year).toBe(2025);
  expect(calls).toBe(first);
  clock += DAY;
  await read(2024);
  expect(calls).toBeGreaterThan(first);
});

it("does not present two new-year lines as an entire national budget", async () => {
  const csv = sample + "\n2027,Health,Unit,Current,Pay,10,Program\n2027,Health,Unit,,Capital,1,Program";
  const answer = await callTool(dataGovIeModule, operation, {}, fakeFetch([route(csv)]));
  expect(answer.body.data?.latest_year).toBe(2026);
  expect(answer.body.data?.gross_eur).toBe(1_475_000);
});
