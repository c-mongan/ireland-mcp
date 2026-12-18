// Run node scripts/refresh-housing.mjs to refresh, or add --check for a read-only comparison.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const target = new URL("../src/sources/data-gov-ie/housing-2022.json", import.meta.url);
const year = 2022;
// County, GPIIA05 UUID segment, HPA02 county code, RIA02 location code.
// Pin all three dimensions to avoid joining towns or council areas by name.
const codes = `Carlow 143d 01 110000
Cavan 1448 24 110550
Clare 1450 13 111600
Cork 1451 14 113000
Donegal 1452 25 118900
Dublin 144f 02 120500
Galway 1453 19 140200
Kerry 1454 15 143500
Kildare 1455 03 144600
Kilkenny 1456 04 146500
Laois 143e 05 147600
Leitrim 143f 20 149100
Limerick 1440 16 150100
Longford 1441 06 152400
Louth 1442 07 153300
Mayo 1443 21 154900
Meath 1444 08 156600
Monaghan 1445 26 158800
Offaly 1446 09 159400
Roscommon 1447 22 160200
Sligo 1449 23 161200
Tipperary 144a 17 162500
Waterford 144b 18 164000
Westmeath 144c 10 167300
Wexford 144d 11 168200
Wicklow 144e 12 169300`.split("\n").map(row => row.split(" "));
assert.equal(codes.length, 26);
for (let i = 0; i < 4; i++) assert.equal(new Set(codes.map(row => row[i])).size, 26);

const sources = [];
function load(table, publisher, geography, filters, measures) {
  const url = `https://ws.cso.ie/public/api.restful/PxStat.Data.Cube_API.ReadDataset/${table}/JSON-stat/2.0/en`;
  const bytes = execFileSync("curl", ["-fsS", "--proto", "=https", "--max-time", "25", url], { maxBuffer: 8 * 1024 * 1024 });
  const cube = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  assert.equal(cube.class, "dataset");
  assert.equal(cube.extension.matrix, table);
  assert.equal(cube.extension.copyright.code, publisher);
  assert.equal(new Date(cube.updated).toISOString(), cube.updated);
  const fixed = { "TLIST(A1)": [String(year), String(year)], ...filters };
  assert.deepEqual([...cube.id].sort(), ["STATISTIC", geography, ...Object.keys(fixed)].sort());
  assert.equal(cube.size.length, cube.id.length);
  assert.equal(cube.size.reduce((n, size) => n * size, 1), cube.value.length);
  assert.ok(Array.isArray(cube.value));
  for (const [i, id] of cube.id.entries()) {
    const { index } = cube.dimension[id].category;
    assert.ok(Array.isArray(index));
    assert.equal(index.length, cube.size[i]);
    assert.equal(new Set(index).size, index.length);
  }
  sources.push({
    table, url, sha256: createHash("sha256").update(bytes).digest("hex"), updated: cube.updated,
    publisher: cube.extension.copyright.name, licence: "CC BY 4.0",
    measures: measures.map(([code, label]) => ({ code, label })),
    filters: Object.fromEntries(Object.entries(fixed).map(([id, [, label]]) => [cube.dimension[id].label, label]))
  });
  return (county, location) => measures.map(([code, label, unit, decimals]) => {
    const measure = cube.dimension.STATISTIC.category.unit[code];
    assert.equal(measure.label, unit);
    assert.equal(measure.decimals, decimals);
    const selected = { ...fixed, STATISTIC: [code, label], [geography]: [location, county] };
    let cell = 0;
    for (const id of cube.id) {
      const [key, expected] = selected[id];
      const category = cube.dimension[id].category;
      const offset = category.index.indexOf(key);
      assert.ok(offset >= 0, `Missing ${table} ${id} ${key}`);
      assert.equal(category.label[key], expected);
      cell = cell * category.index.length + offset;
    }
    const value = cube.value[cell];
    assert.ok(!cube.status || (typeof cube.status === "object" && (cube.status[cell] ?? "") === ""), `Flagged ${table} ${county} ${code}`);
    assert.ok(Number.isFinite(value) && value > 0 && Number(value.toFixed(decimals)) === value, `Missing or invalid ${table} ${county} ${code}`);
    return value;
  });
}

const income = load("GPIIA05", "CSO", "C03788V04538", {}, [
  ["GPIIA05C01", "Median Gross Household Income", "€", 0],
  ["GPIIA05C03", "Median Net Household Income", "€", 0]
]);
const price = load("HPA02", "CSO", "C02339V02812", {
  C03346V04033: ["-", "All Dwelling Statuses"], C03341V04028: ["02", "Executions"],
  C03344V04031: ["01", "Household Buyer - All"], C03342V04029: ["01", "Market"]
}, [["HPA02C04", "Median Price", "Euro", 0]]);
const rent = load("RIA02", "RTB", "C03004V03625", {
  C02970V03592: ["-", "All bedrooms"], C02969V03591: ["-", "All property types"]
}, [["RIA02", "RTB Average Monthly Rent Report", "Euro", 2]]);

const counties = codes.map(([county, uuid, sale, location]) => {
  const [gross_eur, net_eur] = income("Co. " + county, `2ae19629-${uuid}-13a3-e055-000000000001`);
  const [price_eur] = price(county, sale);
  const [rent_eur] = rent(county, location);
  return { county, gross_eur, net_eur, price_eur, rent_eur };
});
const as_of = sources.map(source => source.updated).sort().at(-1);
const existing = existsSync(target) ? readFileSync(target, "utf8") : "";
const previous = existing ? JSON.parse(existing) : undefined;
const unchanged = previous?.sources?.length === sources.length &&
  sources.every((s, i) => previous.sources[i].sha256 === s.sha256);
const retrieved_at = unchanged && previous.retrieved_at ? previous.retrieved_at : new Date().toISOString();
assert.equal(new Date(retrieved_at).toISOString(), retrieved_at);
assert.ok(retrieved_at >= as_of && Date.parse(retrieved_at) <= Date.now());
const result = JSON.stringify({ year, as_of, retrieved_at, sources, counties }, null, 2) + "\n";
if (process.argv.includes("--check")) assert.equal(existing, result);
else if (result !== existing) writeFileSync(target, result);
