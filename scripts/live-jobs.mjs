#!/usr/bin/env node
// Live smoke test for the opt-in jobs module: real calls to the public employer boards, through a real
// MCP client round trip. Run by hand: npm run build && JOBS_ENABLED=true node scripts/live-jobs.mjs
// Optional: JOBS_CACHE_DIR=<dir> keeps the board copies for 6 hours so repeat runs make no requests.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

process.env.JOBS_ENABLED = "true";
const { createContext } = await import("../dist/src/gateway/context.js");
const { createAppServer } = await import("../dist/src/registry.js");

const server = createAppServer(createContext());
const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "live-jobs", version: "1.0.0" });
await client.connect(clientSide);

async function call(operation, args, max_tokens = 8000) {
  const started = Date.now();
  const result = await client.callTool({ name: "ireland_call", arguments: { source: "jobs", operation, args, max_tokens } }, undefined, { timeout: 120_000 });
  const body = JSON.parse(result.content[0].text);
  console.log(`\n## ${operation} ${JSON.stringify(args)}  (${Date.now() - started} ms${result.isError ? ", ERROR" : ""})`);
  return body;
}

const signals = async (label, args) => {
  const body = await call("jobs_hiring_signals", args);
  if (body.error) return console.log(body.error);
  const d = body.data;
  console.log(`${label}: ${d.total_matching_adverts} matching adverts at ${d.total_companies} companies; boards read ${d.coverage.boards_read}/${d.coverage.boards_configured}, adverts read ${d.coverage.adverts_read}, outside Ireland ${d.coverage.outside_ireland}, skipped ${d.coverage.skipped_total ?? 0}, cached ${body.cached}`);
  for (const s of d.coverage.skipped ?? []) console.log(`  skipped ${s.board}: ${s.reason}`);
  for (const [i, c] of d.companies.entries()) {
    console.log(`${i + 1}. ${c.company}: ${c.matching_adverts} (${Object.entries(c.families).map(([k, v]) => `${k} ${v}`).join(", ")}), latest ${c.latest_posted}, ${c.locations.join("/")}`);
    for (const r of c.roles) console.log(`   - ${r.posted} | ${r.title} | ${r.location} | ${r.url}`);
  }
  return d;
};

// First call warms the cache; a board still loading at the time limit is picked up by the second call.
await signals("All manual office roles, all Ireland (warm-up)", { limit: 10 });
const all = await signals("All manual office roles, all Ireland", { limit: 10, roles_per_company: 3 });
await signals("Accounts payable, Dublin, last 14 days", { role_families: ["accounts_payable"], location: "Dublin", posted_within_days: 14, limit: 10 });
await signals("All manual office roles within 15 km of Dundrum, last 30 days", { within_km: 15, posted_within_days: 30, limit: 10, roles_per_company: 3 });

const search = await call("jobs_search", { keywords: "accounts payable", location: "Dublin", posted_within_days: 14, limit: 5 });
console.log(search.error ?? `${search.data.total} adverts`);
for (const a of search.data?.adverts ?? []) console.log(`- ${a.posted} | ${a.title} | ${a.company} | ${a.location} | match ${a.match} | ${a.url}`);

const company = await call("jobs_company_adverts", { company: "CarTrawler", limit: 5 });
console.log(company.error ?? `${company.data.company}: ${company.data.total} adverts in Ireland on ${company.data.boards.join(", ")}`);
for (const a of company.data?.adverts ?? []) console.log(`- ${a.posted} | ${a.title} | ${a.location} | ${a.url}`);

const firstId = all?.companies?.[0]?.roles?.[0]?.id;
if (firstId) {
  const advert = await call("jobs_get_advert", { id: firstId, max_chars: 300 });
  if (advert.error) console.log(advert.error);
  else {
    console.log(`${advert.data.title} at ${advert.data.company} (${advert.data.location}); families ${advert.data.role_families.join(", ") || "none"}`);
    console.log(`systems: ${advert.data.systems.join(", ") || "none named"}`);
    for (const duty of advert.data.duties.slice(0, 8)) console.log(`- [${duty.kind}] ${duty.phrase}`);
  }
}
await client.close();
