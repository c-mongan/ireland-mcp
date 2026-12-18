// After npm run build, run node scripts/refresh-voted-expenditure.mjs and review the snapshot diff.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { compileExpenditure } from "../dist/src/sources/data-gov-ie/spending.js";

const url = "https://databank.per.gov.ie/Expenditure.aspx?rep=OpenDataSourceCSV";
const bytes = execFileSync("curl", ["-fsSL", "--proto", "=https", "--max-time", "25", url], { maxBuffer: 16 * 1024 * 1024 });
const target = new URL("../src/sources/data-gov-ie/voted-expenditure.json", import.meta.url);
const existing = JSON.parse(readFileSync(target, "utf8"));
const reviewed = { ...existing.row_counts };
if (process.argv.length > 2) {
  const [year, rows] = process.argv.slice(2).map(Number);
  if (process.argv.length !== 4 || year !== existing.available.at(-1) + 1 || !Number.isSafeInteger(rows) || rows < 1) {
    throw new Error("Provide the next year and its independently verified row count.");
  }
  reviewed[year] = rows;
}
const snapshot = compileExpenditure(bytes, new Date(), reviewed);
if (snapshot.available[0] !== 1994 || snapshot.available.at(-1) < 2026) throw new Error("Incomplete Databank history.");
if (process.argv.length > 2 && snapshot.row_counts[process.argv[2]] !== Number(process.argv[3])) throw new Error("Year count mismatch.");
if (snapshot.export_sha256 === existing.export_sha256) snapshot.retrieved = existing.retrieved;
const encoded = JSON.stringify(snapshot) + "\n";
if (encoded !== readFileSync(target, "utf8")) writeFileSync(target, encoded);
