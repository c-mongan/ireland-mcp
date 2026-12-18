import { appModules } from "../src/registry.js";
import { listOperations } from "../src/gateway/catalogue.js";
import { describe, expect, it } from "vitest";
// @ts-expect-error Operational script has no generated declaration file.
import { assessResult } from "../scripts/live-result.mjs";
// @ts-expect-error Operational script has no generated declaration file.
import { operationContracts } from "../scripts/live-contracts.mjs";
import { TOOLS as legalTools } from "../packages/irish-legal-mcp/src/service.mjs";
const result = (body: unknown, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(body) }], isError });
const envelope = { operation: "met_get_warnings", data: { count: 0, warnings: [] }, source: "Met Éireann", url: "https://www.met.ie/", licence: "CC BY 4.0", attribution: "Met Éireann", retrieved_at: "2026-10-07T08:00:00Z", cached: false, truncated: false };

describe("live result acceptance", () => {
  it("accepts an unknown Logainm creation date but rejects missing and invalid fields", () => {
    const place = { id: 101, url: "https://www.logainm.ie/101", names: [{ wording: "Sligeach" }] };
    const check = (created_at: unknown) => assessResult(result({
      ...envelope, operation: "logainm_search_places", data: { total: 1, page: 1, places: [{ ...place, created_at }] }
    }), "logainm/logainm_search_places").status;
    expect(check(null)).toBe("PASS");
    expect(check("2020-01-01T00:00:00Z")).toBe("PASS");
    expect(check(undefined)).toBe("FAIL");
    expect(check("invalid")).toBe("FAIL");
  });
  it("does not count an incomplete empty GSI response as healthy coverage", () => {
    const body = { ...envelope, operation: "groundwater_vulnerability_at", truncated: true, data: { status: "incomplete", areas: [], map_scale: "1:40000", limitation: "Screening only" } };
    expect(assessResult(result(body), "gsi/groundwater_vulnerability_at").status).toBe("DEGRADED");
  });
  it.each([{}, { data: {} }, { ...envelope, data: {} }, { ...envelope, source: "" }, { ...envelope, data: { count: 1 } }])("rejects malformed successful payloads", (body) => {
    expect(assessResult(result(body), "met-eireann/met_get_warnings").status).toBe("FAIL");
  });
  it("permits a valid empty warnings result", () => {
    expect(assessResult(result(envelope), "met-eireann/met_get_warnings").status).toBe("PASS");
  });
  it("allows an absent operation tag only for an explicitly typed route", () => {
    const typed = { ...envelope, operation: undefined };
    expect(assessResult(result(typed), "met-eireann/met_get_warnings").status).toBe("FAIL");
    expect(assessResult(result(typed), "met-eireann/met_get_warnings", { requireOperationTag: false }).status).toBe("PASS");
    expect(assessResult(result({ ...typed, operation: "met_get_forecast" }), "met-eireann/met_get_warnings", { requireOperationTag: false }).status).toBe("FAIL");
  });
  it("still validates evidence and freshness on typed routes", () => {
    const typed = { ...envelope, operation: undefined };
    expect(assessResult(result({ ...typed, source: "" }), "met-eireann/met_get_warnings", { requireOperationTag: false }).status).toBe("FAIL");
    expect(assessResult(result({ ...typed, stale: true }), "met-eireann/met_get_warnings", { requireOperationTag: false }).status).toBe("DEGRADED");
    expect(assessResult(result({ ...typed, stale: "false" }), "met-eireann/met_get_warnings", { requireOperationTag: false }).status).toBe("FAIL");
  });
  it("rejects conflicting canonical metadata when present on either route", () => {
    const body = result(envelope);
    for (const options of [{}, { requireOperationTag: false }]) {
      expect(assessResult({ ...body, _meta: { "ireland/source": "met-eireann", "ireland/operation": "met_get_warnings" } }, "met-eireann/met_get_warnings", options).status).toBe("PASS");
      expect(assessResult({ ...body, _meta: { "ireland/source": "nta" } }, "met-eireann/met_get_warnings", options).status).toBe("FAIL");
      expect(assessResult({ ...body, _meta: { "ireland/operation": "met_get_forecast" } }, "met-eireann/met_get_warnings", options).status).toBe("FAIL");
    }
  });
  it("marks stale responses as degraded instead of live success", () => {
    expect(assessResult(result({ ...envelope, stale: true }), "met-eireann/met_get_warnings").status).toBe("DEGRADED");
  });
  it("does not classify an unexpected source as a known setup gap", () => {
    expect(assessResult(result({ error: { code: "NOT_CONFIGURED" } }, true), "cso/cso_area_profile").status).toBe("FAIL");
  });
  it("labels the two known provider gates explicitly", () => {
    expect(assessResult(result({ error: { code: "NOT_CONFIGURED" } }, true), "nta/nta_get_trip_updates").status).toBe("NOT_CONFIGURED");
    expect(assessResult(result({ error: { code: "UPSTREAM_DOWN", message: "Kohesio returned HTTP 403." } }, true), "kohesio/kohesio_get_project").status).toBe("HOSTED_BLOCKED");
  });
});


it.each(listOperations(appModules().modules).map(({ source, tool }) => [source, tool.name]))(
  "rejects arbitrary success data for %s/%s", (source, operation) => {
    expect(assessResult(result({ ...envelope, operation, data: { garbage: true } }), `${source}/${operation}`).status).toBe("FAIL");
  }
);


it("requires a contract for every catalogue operation", () => {
  const registered = listOperations(appModules().modules).map(({ tool }) => tool.name);
  const optional = legalTools.map(({ name }: { name: string }) => name);
  expect(Object.keys(operationContracts).sort()).toEqual([...new Set([...registered, ...optional])].sort());
});

it("validates NTA fixture summary fields without requiring invented entities", () => {
  expect(operationContracts.nta_get_realtime_summary({ trips: 4, cancelled: 1, added: 1, routes: [] })).toBe(true);
});

it("rejects a station latest reading that is older than the observation series", () => {
  const oldest = { time: "2026-10-10T00:00", temperature_c: 10 };
  const newest = { time: "2026-10-10T12:00", temperature_c: 12 };
  const data = { station: "Dublin Airport", observations: [newest, oldest] };
  expect(operationContracts.met_get_observations({ ...data, latest: oldest })).toBe(false);
  expect(operationContracts.met_get_observations({ ...data, latest: newest })).toBe(true);
  expect(operationContracts.met_get_observations({ ...data, latest: { ...newest, temperature_c: 10 } })).toBe(false);
  const missingNewest = { ...newest, temperature_c: null };
  expect(operationContracts.met_get_observations({ ...data, observations: [missingNewest, oldest], latest: missingNewest })).toBe(true);
  expect(operationContracts.met_get_observations({ ...data, observations: [missingNewest, oldest], latest: oldest })).toBe(false);
  expect(operationContracts.met_get_observations({ station: "Dublin Airport", observations: [], latest: null })).toBe(true);
});

it("does not mark a partial combined-source response as healthy", () => {
  const body = { ...envelope, operation: "nearby", data: { lat: 53, lon: -6, boundaries: { error: { code: "UPSTREAM_DOWN" } }, forecast: [], sources: [] } };
  expect(assessResult(result(body), "cross/nearby").status).toBe("DEGRADED");
});

it("permits property statistics with no matching sales", () => {
  expect(assessResult(result({ ...envelope, operation: "ppr_price_stats", data: { count: 0, median_eur: null } }), "ppr/ppr_price_stats").status).toBe("PASS");
});
it("rejects inherited operation names", () => {
  expect(assessResult(result({ ...envelope, operation: "constructor", data: { garbage: true } }), "cross/constructor").status).toBe("FAIL");
});


it("requires voted expenditure totals to reconcile with the programme groups", () => {
  const valid = {
    year: 2026, latest_year: 2026, available_years: [2026], unit: "EUR", basis: "Revised estimate", caveat: "Voted only",
    gross_eur: 3000, current_eur: 1000, capital_eur: 2000,
    departments: [{ department: "Transport", gross_eur: 3000, current_eur: 1000, capital_eur: 2000 }]
  };
  expect(operationContracts.datagov_voted_expenditure(valid)).toBe(true);
  expect(operationContracts.datagov_voted_expenditure({ ...valid, unit: "EUR thousand" })).toBe(false);
  expect(operationContracts.datagov_voted_expenditure({ ...valid, departments: [] })).toBe(false);
  expect(operationContracts.datagov_voted_expenditure({ ...valid, gross_eur: 5000, capital_eur: 4000 })).toBe(false);
});

it("rejects duplicated counties, inconsistent ratios and missing values in housing results", () => {
  const row = { county: "Sligo", gross_eur: 50438, net_eur: 44887, rent_eur: 873.3, price_eur: 195000, price_to_income: 3.87, rent_pct: 20.8 };
  const check = (counties: unknown[]) => operationContracts.datagov_housing_affordability({ year: 2022, counties });
  expect(check([row])).toBe(true);
  expect(check([row, row])).toBe(false);
  expect(check([{ ...row, rent_pct: 11 }])).toBe(false);
  expect(check([{ ...row, price_eur: null }])).toBe(false);
});
