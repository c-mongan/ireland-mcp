import { createHash } from "node:crypto";
import { z } from "zod";
import { DAY, HOUR } from "../../gateway/context.js";
import { envelope, type SourceInfo } from "../../gateway/envelope.js";
import { ToolError } from "../../gateway/errors.js";
import { defineTool } from "../../gateway/module.js";
import { csvRows } from "../shared/csv.js";
import snapshot from "./voted-expenditure.json" with { type: "json" };

const BANK = "https://databank.per.gov.ie/Expenditure.aspx?rep=";
const CSV = BANK + "OpenDataSourceCSV";
const LIMITS = { maxBytes: 16 * 1024 * 1024, maxRows: 60_000 };
const info: SourceInfo = {
  id: "data-gov-ie",
  name: "Voted Public Expenditure Databank",
  homepage: "https://data.gov.ie/dataset/voted-public-expenditure",
  licence: "Creative Commons Attribution 4.0 (CC BY 4.0)",
  attribution: "Department of Public Expenditure, Infrastructure, Public Service Reform and Digitalisation. Gross programme lines grouped and converted from thousands of euro to EUR."
};

function invalid(): never {
  throw new ToolError("UPSTREAM_DOWN", "The Voted Public Expenditure export is incomplete or has an unexpected format.", { retryable: false });
}

function thousands(raw: string): number {
  const value = raw.startsWith("(") && raw.endsWith(")") ? "-" + raw.slice(1, -1) : raw;
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) invalid();
  const amount = Number(value.replaceAll(",", ""));
  if (!Number.isSafeInteger(amount * 1000)) invalid();
  return amount;
}

// The keys export repeats the same lines with extra identifiers. Read the source
// once and retain only group totals, small enough for the shared table cache.
type Group = [departmentIndex: number, currentThousands: number, capitalThousands: number];
const bundled: ReturnType<typeof compileExpenditure> = {
  ...snapshot,
  years: z.record(z.string(), z.array(z.tuple([z.int().nonnegative(), z.int(), z.int()]))).parse(snapshot.years)
};
function aggregate(csv: string, reviewedCounts: Record<number, number>) {
  const rows = csvRows(csv, info.name, LIMITS);
  const header = rows.shift();
  if (!header || !rows.length || new Set(header).size !== header.length) invalid();
  const fields = ["Year", "Dept_Level_1", "Exp_Level_1", "Exp_Level_2", "Amount_Value", "Type"].map((name) => header.indexOf(name));
  if (fields.includes(-1)) invalid();
  const counts: Record<number, number> = {};
  const names: string[] = [];
  const years: Record<number, Group[]> = {};
  for (const row of rows) {
    if (row.length !== header.length) invalid();
    const [date, name, category, detail, amount, type] = fields.map((i) => row[i]!.trim());
    if (!date || !/^\d{4}$/.test(date) || Number(date) < 1994 || !name || !amount) invalid();
    // A publisher may begin a new year with an incomplete set of rows.
    if (!Object.hasOwn(reviewedCounts, date)) continue;
    counts[Number(date)] = (counts[Number(date)] ?? 0) + 1;
    if (type?.toUpperCase() === "A IN A") continue;
    if (type !== "Program") invalid();
    // In the CSV capital lines usually have an empty first-level category.
    const capital = detail === "Capital" && (!category || category === "Capital");
    if (!capital && (category !== "Current" || detail === "Capital")) invalid();
    const groups = years[Number(date)] ??= [];
    let id = names.indexOf(name);
    if (id < 0) id = names.push(name) - 1;
    let group = groups.find(([index]) => index === id);
    if (!group) {
      group = [id, 0, 0];
      groups.push(group);
    }
    const index = capital ? 2 : 1;
    group[index] += thousands(amount);
    if (!Number.isSafeInteger(group[index] * 1000)) invalid();
  }
  const available = Object.keys(years).map(Number);
  // A cut at a row boundary still parses. Never accept less coverage than the verified release.
  if (available.length < snapshot.available.length || available.some((year, i) => year !== 1994 + i)) invalid();
  for (const [year, count] of Object.entries(reviewedCounts)) {
    if ((counts[Number(year)] ?? 0) < count) invalid();
  }
  for (const groups of Object.values(years)) {
    const current = groups.reduce((sum, group) => sum + group[1], 0);
    const capital = groups.reduce((sum, group) => sum + group[2], 0);
    if (current <= 0 || capital <= 0 || !Number.isSafeInteger((current + capital) * 1000)) invalid();
  }
  return { names, years, available, row_counts: counts };
}

export function compileExpenditure(bytes: Uint8Array, retrievedAt: Date, reviewedCounts: Record<number, number> = snapshot.row_counts) {
  let csv: string;
  try { csv = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return invalid(); }
  return {
    ...aggregate(csv, reviewedCounts), retrieved: retrievedAt.toISOString(), url: CSV,
    export_sha256: createHash("sha256").update(bytes).digest("hex"),
    licence: info.licence, attribution: info.attribution
  };
}

function basisFor(year: number) {
  if (year <= 2024) return "Actual outturn";
  if (year === 2025) return "Provisional outturn estimate";
  if (year === 2026) return "Revised estimate";
  return "Published figure (basis unconfirmed)";
}

// Do not exhaust the shared circuit breaker when users change year during an outage.
const retryAt = new WeakMap<object, number>();
const offline = { cached: true, stale: true, value: bundled };

export const votedExpenditure = defineTool({
  name: "datagov_voted_expenditure",
  title: "Gross voted expenditure by department group",
  description: "Irish gross voted expenditure in EUR by year and department group, split into current and capital. Check the year's basis before comparing actuals and estimates. Excludes non-voted spending.",
  example: { year: 2026 },
  inputSchema: { year: z.number().int().min(1994).max(2100).optional().describe("Year in the publisher CSV. Defaults to its latest reviewed year.") },
  handler: async ({ year: requested }, ctx) => {
    const result = (retryAt.get(ctx) ?? 0) > ctx.now().getTime() ? offline : await ctx.cache.getOrLoad("datagov:voted-expenditure:v1", DAY, async () => {
      const bytes = await ctx.http.bytes(CSV, { label: info.name, maxBytes: LIMITS.maxBytes, timeoutMs: 15_000 });
      return compileExpenditure(bytes, ctx.now());
    }).catch((error: unknown) => {
      if (!(error instanceof ToolError) || !["network", "timeout"].includes(error.upstreamFailure?.kind ?? "")) throw error;
      retryAt.set(ctx, ctx.now().getTime() + HOUR);
      return offline;
    });
    const { names, years, available, retrieved, export_sha256 } = result.value;
    const latest = available.at(-1)!;
    const year = requested ?? latest;
    const groups = years[year];
    if (!groups) throw new ToolError("NOT_FOUND", `No voted expenditure for ${year} in the publisher CSV.`, {
      hint: `Choose a year from ${available[0]} to ${latest}.`
    });
    const departments = groups.map(([id, current, capital]) => ({
      department: names[id]!, current_eur: current * 1000, capital_eur: capital * 1000, gross_eur: (current + capital) * 1000
    })).sort((a, b) => b.gross_eur - a.gross_eur);
    const current = departments.reduce((sum, row) => sum + row.current_eur, 0);
    const capital = departments.reduce((sum, row) => sum + row.capital_eur, 0);
    return envelope(info, {
      url: CSV, cached: result.cached, stale: result.stale, retrievedAt: new Date(retrieved),
      data: {
        year, latest_year: latest, available_years: available, unit: "EUR", basis: basisFor(year),
        snapshot_date: result.stale ? retrieved.slice(0, 10) : null, export_sha256,
        basis_url: year < 2016 ? BANK + "Welcome" : "https://www.whereyourmoneygoes.gov.ie/en/about/",
        methodology_url: BANK + "OpenDataNotes", dataset_url: info.homepage,
        gross_eur: current + capital, current_eur: current, capital_eur: capital, departments,
        caveat: "Gross voted expenditure excludes non-voted spending. Receipts are not deducted. Estimates can change. Department responsibilities vary by year. Only reviewed years are shown. The CSV can lag the budget."
      }
    });
  }
});
