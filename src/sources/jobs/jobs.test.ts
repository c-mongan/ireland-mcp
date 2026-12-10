import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callTool, fixturePath } from "../../../test/helpers/callTool.js";
import { fakeFetch, type Route } from "../../../test/helpers/fakeFetch.js";
import { createContext } from "../../gateway/context.js";
import { cardProblems } from "../../gateway/cards.js";
import { parseBoard, slugGuesses } from "./ats.js";
import { configuredBoards, parseBoards } from "./boards.js";
import { companyKey, displayCompany, isAgency } from "./company.js";
import { extractDuties, extractSystems } from "./duties.js";
import { jobsModule as mod } from "./index.js";
import { distanceKm, findPlace, resolveLocation } from "./places.js";
import { matchFamilies, FAMILY_IDS } from "./roles.js";
import { htmlToText, scrubPii, snippet } from "./text.js";

// Fixtures named after a real employer are trimmed captures of that employer's public feed (2026-12-10).
// Fixtures named "synthetic-*" are invented adverts in the vendor's documented shape: the companies,
// people, emails and phone numbers in them do not exist.
const file = (name: string) => fixturePath(import.meta.url, name);
const read = (name: string) => readFileSync(file(name), "utf8");

const NOW = new Date("2026-12-10T12:00:00Z");
/** Two synthetic boards only, no request gap, so tests are fast and never touch the network. */
const ENV = {
  JOBS_SEED_BOARDS: "false",
  JOBS_BOARDS: "greenhouse:examplefoods, lever:examplefreight=Example Freight",
  JOBS_REQUEST_GAP_MS: "0"
};
const ROUTES: Route[] = [
  { match: /boards-api\.greenhouse\.io\/v1\/boards\/examplefoods\/jobs\?content=true$/, file: file("synthetic-greenhouse-examplefoods.json") },
  { match: /api\.lever\.co\/v0\/postings\/examplefreight\?mode=json$/, file: file("synthetic-lever-examplefreight.json") }
];
const ctxFor = (fetch: ReturnType<typeof fakeFetch>, env: Record<string, string | undefined> = ENV) => createContext({ fetch, env, now: () => NOW });

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("feed parsers (recorded public feeds)", () => {
  it("reads a Greenhouse board: employer name, office-derived country, first-published date, decoded text", () => {
    const adverts = parseBoard({ ats: "greenhouse", slug: "stripe" }, read("greenhouse-stripe.json"));
    expect(adverts).toHaveLength(3);
    expect(adverts[0]).toMatchObject({
      id: "greenhouse:stripe:8442867", title: "Administrative Coordinator", company: "Stripe",
      location: "Dublin, IE; Ireland Locations", posted: "2026-12-03", source: "greenhouse"
    });
    expect(adverts[0]!.url).toMatch(/^https:\/\/stripe\.com\/jobs\//);
    expect(adverts[0]!.text).toContain("Stripe is a financial infrastructure platform");
    expect(adverts[0]!.text).not.toMatch(/<\/?[a-z][^>]*>|&lt;|&amp;/);
  });

  it("reads a Lever board: epoch date, country code as a country name, plain description", () => {
    const adverts = parseBoard({ ats: "lever", slug: "cartrawler", company: "CarTrawler" }, read("lever-cartrawler.json"));
    expect(adverts[0]).toMatchObject({ title: "HR Administrator - 12 Month FTC", company: "CarTrawler", location: "Dublin; Ireland", source: "lever" });
    expect(adverts[0]!.posted).toMatch(/^2026-\d{2}-\d{2}$/);
    expect(adverts[0]!.url).toMatch(/^https:\/\/jobs\.lever\.co\/cartrawler\//);
    expect(adverts[0]!.text.length).toBeGreaterThan(200);
  });

  it("reads an Ashby board: secondary locations and the board name as employer", () => {
    const adverts = parseBoard({ ats: "ashby", slug: "wayflyer" }, read("ashby-wayflyer.json"));
    expect(adverts.map((a) => a.title)).toEqual(["Manager, Business Development", "Account Executive", "Backend Software Engineer"]);
    expect(adverts[0]).toMatchObject({ company: "Wayflyer", posted: "2026-11-19", source: "ashby" });
    expect(adverts[1]!.location).toContain("Dublin");
    expect(resolveLocation(adverts[1]!.location)).toMatchObject({ inIreland: true, county: "Dublin" }); // London first, Dublin second
  });

  it("reads a Personio XML feed: offices, created date and sectioned description", () => {
    const adverts = parseBoard({ ats: "personio", slug: "keelvar", company: "Keelvar" }, read("personio-keelvar.xml"));
    expect(adverts).toHaveLength(2);
    expect(adverts[1]).toMatchObject({ title: "VP of Marketing", location: "Ireland", posted: "2026-12-09", company: "Keelvar" });
    expect(adverts[1]!.url).toBe(`https://keelvar.jobs.personio.com/job/${adverts[1]!.id.split(":")[2]}`);
    expect(adverts[1]!.text).toContain("About Us");
  });

  it("reads a Teamtailor RSS feed: channel title as employer, tt:locations, RFC 822 date", () => {
    const adverts = parseBoard({ ats: "teamtailor", slug: "kyte" }, read("teamtailor-kyte.rss"));
    expect(adverts).toHaveLength(1);
    expect(adverts[0]).toMatchObject({ company: "KYTE", location: "Huvudsta, Sweden", posted: "2026-12-08", source: "teamtailor" });
    expect(resolveLocation(adverts[0]!.location).inIreland).toBe(false);
  });

  it("rejects a body that is not the documented feed instead of treating it as no jobs", () => {
    expect(() => parseBoard({ ats: "greenhouse", slug: "x1" }, "<html>Service unavailable</html>")).toThrow(/could not read/);
    expect(() => parseBoard({ ats: "greenhouse", slug: "x1" }, JSON.stringify({ error: "nope" }))).toThrow(/could not read/);
    expect(() => parseBoard({ ats: "lever", slug: "x1" }, JSON.stringify({ ok: false }))).toThrow(/could not read/);
    expect(() => parseBoard({ ats: "personio", slug: "x1" }, "<html><body>Not found</body></html>")).toThrow(/could not read/);
    expect(() => parseBoard({ ats: "teamtailor", slug: "x1" }, "<html><body>Not found</body></html>")).toThrow(/could not read/);
  });
});

describe("personal data", () => {
  it("removes emails, phone numbers, profile links and contact names but keeps the duties", () => {
    const text = scrubPii("Enter invoices daily. Contact Mary Byrne on 087 123 4567 or mary.byrne@acme.example. Call John O'Neill on +353 1 234 5678. Speak to Dr. Aoife Kelly. See https://ie.linkedin.com/in/someone-123 for more. Send your CV to Tom.");
    expect(text).not.toMatch(/Mary|Byrne|John|O'Neill|Aoife|Kelly|Tom\b|087|234 5678|@|linkedin/);
    expect(text).toContain("Enter invoices daily.");
    expect(text).toContain("[name removed]");
    expect(text).toContain("[email removed]");
    expect(text).toContain("[phone removed]");
  });

  it("leaves company, system and ordinary words alone", () => {
    const kept = "Contact us today. Email HR with questions. Send your CV to Sage Ireland. Salary €32,000 - €36,000. Established 1998, 250 staff, invoice 2026-0001234.";
    expect(scrubPii(kept)).toBe(kept);
  });

  it("never returns the synthetic contact details through any tool", async () => {
    const fetch = fakeFetch(ROUTES);
    const ctx = ctxFor(fetch);
    const outputs = [
      await callTool(mod, "jobs_search", { keywords: "accounts payable" }, ctx),
      await callTool(mod, "jobs_hiring_signals", {}, ctx),
      await callTool(mod, "jobs_get_advert", { id: "greenhouse:examplefoods:5001" }, ctx),
      await callTool(mod, "jobs_get_advert", { id: "lever:examplefreight:aaaa1111-0000-4000-8000-000000000001" }, ctx),
      await callTool(mod, "jobs_company_adverts", { company: "Example Foods", discover: false }, ctx)
    ];
    for (const { ok, body } of outputs) {
      expect(ok).toBe(true);
      expect(JSON.stringify(body)).not.toMatch(/Mary|Byrne|O'Neill|087 123|234 5678|examplefoods\.example|examplefreight\.example|to Tom\b/);
    }
  });
});

describe("matching helpers", () => {
  it("maps titles to role families and ignores senior, technical and sales titles", () => {
    const families = (title: string) => matchFamilies(title, FAMILY_IDS);
    expect(families("Accounts Payable Administrator")).toEqual(["accounts_payable"]);
    expect(families("AP Specialist (12 month FTC)")).toEqual(["accounts_payable"]);
    expect(families("Credit Controller")).toEqual(["credit_control"]);
    expect(families("Order Entry Clerk")).toEqual(["order_entry"]);
    expect(families("Data Entry Operator")).toEqual(["data_entry"]);
    expect(families("Customs Clearance Clerk")).toEqual(["customs_entries"]);
    expect(families("Document Controller")).toEqual(["document_control"]);
    expect(families("Tender Coordinator")).toEqual(["tender_coordination"]);
    expect(families("Office Administrator")).toEqual(["office_admin"]);
    expect(families("Accounts Assistant / Bookkeeper")).toEqual(["accounts_assistant"]);
    expect(families("Head of Payables")).toEqual([]);
    expect(families("Systems Administrator")).toEqual([]);
    expect(families("Customs Software Engineer")).toEqual([]);
    expect(families("Account Executive")).toEqual([]);
    expect(families("Bartender")).toEqual([]);
  });

  it("groups company-name variants and spots agencies", () => {
    expect(companyKey("Musgrave Group Ltd.")).toBe("musgrave");
    expect(companyKey("MUSGRAVE LIMITED (Ireland)")).toBe("musgrave");
    expect(companyKey("Example Foods T/A Tasty")).toBe("example foods");
    expect(companyKey("The Ireland Group")).toBe("the ireland group");
    expect(companyKey("O'Brien & Sons DAC")).toBe("o brien and sons");
    expect(displayCompany(["Example Foods Ltd.", "Example Foods", "Example Foods"])).toBe("Example Foods");
    expect(isAgency("Acme Recruitment")).toBe(true);
    expect(isAgency("Example Foods")).toBe(false);
  });

  it("resolves Irish places and rejects namesakes abroad", () => {
    expect(resolveLocation("Sandyford, Dublin 18, Ireland")).toMatchObject({ inIreland: true, county: "Dublin", place: { name: "Sandyford" } });
    expect(resolveLocation("Little Island, Co. Cork")).toMatchObject({ inIreland: true, county: "Cork", place: { name: "Little Island" } });
    expect(resolveLocation("Dublin 2")).toMatchObject({ inIreland: true, county: "Dublin" });
    expect(resolveLocation("Cork, Ireland; Dublin")).toMatchObject({ county: "Cork", place: { name: "Cork" } });
    expect(resolveLocation("Dublin Airport, Co. Dublin")).toMatchObject({ place: { name: "Dublin Airport" } });
    expect(resolveLocation("Co. Kerry")).toMatchObject({ inIreland: true, county: "Kerry", place: null });
    expect(resolveLocation("Remote, Ireland")).toMatchObject({ inIreland: true, county: null });
    expect(resolveLocation("Dublin, Ireland; Belfast, Northern Ireland")).toMatchObject({ inIreland: true, county: "Dublin" });
    expect(resolveLocation("London, UK; Dublin")).toMatchObject({ inIreland: true, county: "Dublin" });
    expect(resolveLocation("Dublin; United States").inIreland).toBe(false);
    expect(resolveLocation("London, UK; Ireland Locations")).toMatchObject({ inIreland: true, county: null });
    expect(resolveLocation("Dublin, OH").inIreland).toBe(false);
    expect(resolveLocation("Dublin, CA, United States").inIreland).toBe(false);
    expect(resolveLocation("Belfast, Northern Ireland").inIreland).toBe(false);
    expect(resolveLocation("London").inIreland).toBe(false);
    expect(resolveLocation("").inIreland).toBe(false);
    const km = distanceKm(findPlace("Dundrum")!, findPlace("Sandyford")!);
    expect(km).toBeGreaterThan(1.5);
    expect(km).toBeLessThan(4);
  });

  it("extracts manual duty phrases and named systems", () => {
    const text = htmlToText(JSON.parse(read("synthetic-greenhouse-examplefoods.json")).jobs[0].content as string);
    const duties = extractDuties(text);
    expect(duties.map((d) => d.kind)).toEqual(expect.arrayContaining(["keying", "matching", "chasing", "processing"]));
    expect(duties.map((d) => d.phrase)).toEqual(expect.arrayContaining(["Enter supplier invoices", "Match invoices to purchase orders and delivery dockets", "Chase paperwork and approvals", "Prepare the weekly payment run and reconcile supplier statements"]));
    expect(extractSystems(text)).toEqual(["Sage", "Excel"]);
    expect(extractSystems("Experience of Xero, SAP S/4HANA, Intact iQ or Microsoft Dynamics 365 Business Central")).toEqual(["Xero", "SAP", "Intact", "Microsoft Dynamics"]);
    expect(extractSystems("You will keep the team intact and add sparkle.")).toEqual([]);
    expect(extractDuties("We are a friendly team with great perks.")).toEqual([]);
  });

  it("cuts snippets at a word and guesses board names", () => {
    const s = snippet("word ".repeat(100), 50);
    expect(s.length).toBeLessThanOrEqual(51);
    expect(s.endsWith("…")).toBe(true);
    expect(slugGuesses("Example Foods Ltd")).toEqual(["examplefoods", "example-foods", "example"]);
    expect(slugGuesses("!!!")).toEqual([]);
  });

  it("parses board lists and rejects unknown board types and unsafe names", () => {
    expect(parseBoards("# mine\ngreenhouse:acme=Acme Foods\nlever acme-freight, ashby:Beta")).toEqual([
      { ats: "greenhouse", slug: "acme", company: "Acme Foods" }, { ats: "lever", slug: "acme-freight" }, { ats: "ashby", slug: "beta" }
    ]);
    expect(() => parseBoards("indeed:acme")).toThrow(/Unknown job board type/);
    expect(() => parseBoards("greenhouse:acme/../x")).toThrow(/not a valid board name/);
    expect(() => parseBoards("teamtailor:evil.example.com")).toThrow(/not a valid board name/);
    expect(configuredBoards({}).length).toBeGreaterThan(20);
    expect(configuredBoards({ JOBS_SEED_BOARDS: "false", JOBS_BOARDS_FILE: "/x" }, () => "lever:acme\nlever:acme")).toEqual([{ ats: "lever", slug: "acme" }]);
    expect(() => configuredBoards({ JOBS_BOARDS_FILE: "/missing" }, () => { throw new Error("ENOENT"); })).toThrow(/could not be read/);
  });
});

describe("jobs_hiring_signals", () => {
  it("ranks companies by matching adverts, merges name variants and duplicate adverts, and skips non-Irish, senior and technical roles", async () => {
    const fetch = fakeFetch(ROUTES);
    const { ok, body } = await callTool(mod, "jobs_hiring_signals", {}, ctxFor(fetch));
    expect(ok).toBe(true);
    // Equal counts and family spread: the company with the newest advert comes first.
    expect(body.data.companies.map((c: { company: string }) => c.company)).toEqual(["Example Freight", "Example Foods Ltd."]);
    const foods = body.data.companies[1];
    // Two identical AP adverts count once; "Dublin, OH", "Head of Payables" and the engineer are out.
    expect(foods).toMatchObject({
      matching_adverts: 3, families: { accounts_payable: 1, credit_control: 1, order_entry: 1 }, latest_posted: "2026-12-08",
      name_variants: ["Example Foods Ltd.", "Example Foods"], locations: ["Little Island", "Sandyford", "Dublin"]
    });
    expect(foods.roles[0]).toMatchObject({ title: "Order Entry Clerk", families: ["order_entry"], posted: "2026-12-08", url: "https://job-boards.greenhouse.io/examplefoods/jobs/5004", id: "greenhouse:examplefoods:5004" });
    expect(body.data.companies[0]).toMatchObject({ matching_adverts: 3, families: { customs_entries: 1, document_control: 1, tender_coordination: 1 } });
    expect(body.data).toMatchObject({ total_companies: 2, total_matching_adverts: 6, filters: { location: "All of Ireland" } });
    expect(body.data.coverage).toMatchObject({ boards_configured: 2, boards_read: 2, adverts_read: 10, outside_ireland: 1 });
    expect(body.data.coverage.note).toMatch(/Indeed, IrishJobs\.ie, Jobs\.ie, LinkedIn/);
    expect(body.source).toMatch(/Employer job boards/);
    expect(body.cached).toBe(false);
    expect(fetch.calls).toHaveLength(2);
    expect(fetch.calls[0]!.init?.headers).toMatchObject({ "user-agent": "ireland-mcp-jobs/1.0 (job-board feed reader)" });
  });

  it("filters by family, county, age and distance from Dundrum by default", async () => {
    const ctx = ctxFor(fakeFetch(ROUTES));
    const ap = await callTool(mod, "jobs_hiring_signals", { role_families: ["accounts_payable"], location: "Dublin", posted_within_days: 14 }, ctx);
    expect(ap.body.data.companies).toHaveLength(1);
    expect(ap.body.data.companies[0]).toMatchObject({ company: "Example Foods Ltd.", matching_adverts: 1, families: { accounts_payable: 1 } });
    expect(ap.body.data.filters).toEqual({ location: "County Dublin", posted_on_or_after: "2026-11-26" });

    const near = await callTool(mod, "jobs_hiring_signals", { within_km: 5 }, ctx);
    expect(near.body.data.filters).toMatchObject({ within_km: 5, of: "Dundrum" });
    expect(near.body.data.companies.map((c: { company: string }) => c.company)).toEqual(["Example Foods Ltd."]);
    expect(near.body.data.companies[0].roles[0]).toMatchObject({ title: "Accounts Payable Administrator", distance_km: 2.5 });

    const cork = await callTool(mod, "jobs_hiring_signals", { location: "Cork", limit: 1 }, ctx);
    expect(cork.body.data.companies).toHaveLength(1);
    expect(cork.body.data.total_companies).toBe(2);
    expect(cork.body.truncated).toBe(true);

    const old = await callTool(mod, "jobs_hiring_signals", { location: "Galway", posted_within_days: 30 }, ctx);
    expect(old.body.data.companies).toEqual([]);
  });

  it("counts extra keywords as a custom family and leaves agencies out unless asked", async () => {
    const env = { ...ENV, JOBS_BOARDS: "greenhouse:examplefoods=Acme Recruitment" };
    const agencyFeed = read("synthetic-greenhouse-examplefoods.json").replaceAll("Example Foods Ltd.", "Acme Recruitment").replaceAll('"Example Foods"', '"Acme Recruitment"');
    const routes: Route[] = [{ match: /examplefoods/, body: agencyFeed }];
    const hidden = await callTool(mod, "jobs_hiring_signals", {}, ctxFor(fakeFetch(routes), env));
    expect(hidden.body.data).toMatchObject({ companies: [], agency_adverts_left_out: 4 });
    const shown = await callTool(mod, "jobs_hiring_signals", { include_agencies: true, role_families: ["credit_control"], extra_keywords: ["software engineer"] }, ctxFor(fakeFetch(routes), env));
    expect(shown.body.data.companies[0]).toMatchObject({ company: "Acme Recruitment", families: { credit_control: 1, custom: 1 } });
    expect(shown.body.data.role_families).toEqual(["credit_control", "custom"]);
    const junk = await callTool(mod, "jobs_hiring_signals", { include_agencies: true, role_families: ["credit_control"], extra_keywords: ["+++"] }, ctxFor(fakeFetch(routes), env));
    expect(junk.body.data.companies[0].families).toEqual({ credit_control: 1 });
  });

  it("reports a failing board in coverage.skipped and still answers from the rest", async () => {
    const fetch = fakeFetch([ROUTES[0]!, { match: /api\.lever\.co/, status: 503, body: "down" }]);
    const { ok, body } = await callTool(mod, "jobs_hiring_signals", {}, ctxFor(fetch));
    expect(ok).toBe(true);
    expect(body.data.companies).toHaveLength(1);
    expect(body.data.coverage).toMatchObject({ boards_read: 1, skipped_total: 1 });
    expect(body.data.coverage.skipped[0]).toMatchObject({ board: "lever:examplefreight" });
    expect(body.data.coverage.skipped[0].reason).toMatch(/^UPSTREAM_DOWN: lever:examplefreight returned HTTP 503/);
  });

  it("does not cache a soft-error page as an empty board", async () => {
    let calls = 0;
    const fetch = fakeFetch([{ match: (url) => /examplefoods/.test(url) && (calls += 1) === 1, body: "<html>Just a moment...</html>" }, ...ROUTES]);
    const ctx = ctxFor(fetch);
    const first = await callTool(mod, "jobs_hiring_signals", {}, ctx);
    expect(first.body.data.coverage.skipped[0].reason).toMatch(/could not read/);
    const second = await callTool(mod, "jobs_hiring_signals", {}, ctx);
    expect(second.body.data.coverage.boards_read).toBe(2);
  });

  it("marks boards still loading at the time limit and serves them from cache on the next call", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = Object.assign(async (url: string, init?: RequestInit) => {
      if (/lever/.test(url)) await gate;
      return fakeFetch(ROUTES)(url, init);
    }, { calls: [] });
    const ctx = ctxFor(slow, { ...ENV, JOBS_DEADLINE_MS: "30" });
    const first = await callTool(mod, "jobs_hiring_signals", {}, ctx);
    expect(first.body.data.coverage.skipped[0]).toMatchObject({ board: "lever:examplefreight" });
    expect(first.body.data.coverage.skipped[0].reason).toMatch(/Still loading/);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await callTool(mod, "jobs_hiring_signals", {}, ctx);
    expect(second.body.data.coverage.boards_read).toBe(2);
    expect(second.body.cached).toBe(true);
  });

  it("returns NOT_CONFIGURED without a network call when no boards match", async () => {
    const fetch = fakeFetch([]);
    const none = await callTool(mod, "jobs_hiring_signals", {}, ctxFor(fetch, { JOBS_SEED_BOARDS: "false" }));
    expect(none.body.error.code).toBe("NOT_CONFIGURED");
    const filtered = await callTool(mod, "jobs_hiring_signals", { sources: ["ashby"] }, ctxFor(fetch));
    expect(filtered.body.error.code).toBe("NOT_CONFIGURED");
    expect(fetch.calls).toHaveLength(0);
  });

  it("rejects unknown places and families", async () => {
    const ctx = ctxFor(fakeFetch(ROUTES));
    expect((await callTool(mod, "jobs_hiring_signals", { location: "Atlantis" }, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "jobs_hiring_signals", { near: "Cork" }, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "jobs_hiring_signals", { within_km: 10, near: "Atlantis" }, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "jobs_hiring_signals", { role_families: ["astronaut"] }, ctx)).body.error.code).toBe("BAD_ARGS");
  });
});

describe("jobs_search", () => {
  it("returns title, company, location, date, snippet, URL and source, title matches first", async () => {
    const { ok, body } = await callTool(mod, "jobs_search", { keywords: "invoices" }, ctxFor(fakeFetch(ROUTES)));
    expect(ok).toBe(true);
    expect(body.data.total).toBe(3);
    expect(body.data.adverts[0]).toEqual({
      id: "lever:examplefreight:aaaa1111-0000-4000-8000-000000000001", title: "Customs Clearance Clerk", company: "Example Freight",
      location: "Dublin Airport; Ireland", county: "Dublin", posted: "2026-12-09", url: "https://jobs.lever.co/examplefreight/aaaa1111-0000-4000-8000-000000000001",
      source: "lever", match: "text",
      snippet: "Prepare customs declarations on AEP and check commercial invoices and packing lists. Chase missing documents from hauliers. Send your CV to [name removed] at [email removed]."
    });
  });

  it("filters by place, age, source and distance, and bounds the list", async () => {
    const ctx = ctxFor(fakeFetch(ROUTES));
    const dublin = await callTool(mod, "jobs_search", { keywords: "Accounts Payable", location: "Dublin", posted_within_days: 14 }, ctx);
    expect(dublin.body.data.adverts.map((a: { id: string }) => a.id)).toEqual(["greenhouse:examplefoods:5002", "greenhouse:examplefoods:5001"]);
    expect(dublin.body.data.adverts[0]).toMatchObject({ match: "title", county: "Dublin" });
    const town = await callTool(mod, "jobs_search", { keywords: "clerk", location: "Little Island" }, ctx);
    expect(town.body.data.adverts.map((a: { title: string }) => a.title)).toEqual(["Order Entry Clerk"]);
    const lever = await callTool(mod, "jobs_search", { keywords: "clerk", sources: ["lever"] }, ctx);
    expect(lever.body.data.adverts.map((a: { source: string }) => a.source)).toEqual(["lever"]);
    const near = await callTool(mod, "jobs_search", { keywords: "clerk", within_km: 20, near: "Swords" }, ctx);
    expect(near.body.data.adverts).toHaveLength(1);
    expect(near.body.data.adverts[0]).toMatchObject({ title: "Customs Clearance Clerk", distance_km: 4.3 });
    const one = await callTool(mod, "jobs_search", { keywords: "accounts payable", limit: 1 }, ctx);
    expect(one.body.data.adverts).toHaveLength(1);
    expect(one.body.truncated).toBe(true);
    const none = await callTool(mod, "jobs_search", { keywords: "zookeeper" }, ctx);
    expect(none.ok).toBe(true);
    expect(none.body.data).toMatchObject({ adverts: [], total: 0 });
  });

  it("rejects keywords with no letters", async () => {
    const { body } = await callTool(mod, "jobs_search", { keywords: "!!" }, ctxFor(fakeFetch(ROUTES)));
    expect(body.error.code).toBe("BAD_ARGS");
  });
});

describe("jobs_company_adverts", () => {
  it("finds a configured company under a name variant", async () => {
    const fetch = fakeFetch(ROUTES);
    const { ok, body } = await callTool(mod, "jobs_company_adverts", { company: "EXAMPLE FOODS LIMITED", discover: false }, ctxFor(fetch));
    expect(ok).toBe(true);
    expect(body.data).toMatchObject({ company: "Example Foods Ltd.", total: 6, outside_ireland: 1, boards: ["greenhouse:examplefoods"] });
    expect(body.data.guessed_boards).toBeUndefined();
    expect(fetch.calls).toHaveLength(1);
  });

  it("discovers a board by name on fixed hosts, marks it as guessed and ignores other employers' boards", async () => {
    const fetch = fakeFetch([
      { match: /api\.lever\.co\/v0\/postings\/cartrawler\?mode=json$/, file: file("lever-cartrawler.json") },
      // A Greenhouse board with the same name that belongs to someone else.
      { match: /boards-api\.greenhouse\.io\/v1\/boards\/cartrawler\//, body: read("greenhouse-stripe.json") },
      { match: /./, status: 404, body: "not found" }
    ]);
    const { ok, body } = await callTool(mod, "jobs_company_adverts", { company: "CarTrawler Ltd" }, ctxFor(fetch));
    expect(ok).toBe(true);
    expect(body.data).toMatchObject({ company: "CarTrawler Ltd", total: 2, boards: ["lever:cartrawler"], guessed_boards: ["lever:cartrawler"] });
    expect(body.data.adverts[0]).toMatchObject({ title: "HR Administrator - 12 Month FTC", board_guessed: true, county: "Dublin" });
    const hosts = new Set(fetch.calls.map((call) => new URL(call.url).host));
    expect([...hosts].sort()).toEqual(["api.ashbyhq.com", "api.eu.lever.co", "api.lever.co", "boards-api.eu.greenhouse.io", "boards-api.greenhouse.io", "cartrawler.jobs.personio.com", "cartrawler.teamtailor.com"]);
  });

  it("reports unanswered boards as UPSTREAM_DOWN, not as a company with no board", async () => {
    const fetch = fakeFetch([{ match: /api\.lever\.co/, status: 503, body: "down" }, { match: /./, status: 404, body: "" }]);
    const { body } = await callTool(mod, "jobs_company_adverts", { company: "Nobody Here" }, ctxFor(fetch));
    expect(body.error.code).toBe("UPSTREAM_DOWN");
    expect(body.error.message).toMatch(/lever:nobodyhere/);
  });

  it("uses a company name added to the board list after the board was cached", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-cache-"));
    tmpDirs.push(dir);
    const routes: Route[] = [{ match: /api\.lever\.co\/v0\/postings\/examplefreight\?/, file: file("synthetic-lever-examplefreight.json") }];
    await callTool(mod, "jobs_get_advert", { id: "lever:examplefreight:aaaa1111-0000-4000-8000-000000000002" }, ctxFor(fakeFetch(routes), { JOBS_SEED_BOARDS: "false", JOBS_CACHE_DIR: dir, JOBS_REQUEST_GAP_MS: "0" }));
    const later = await callTool(mod, "jobs_hiring_signals", {}, ctxFor(fakeFetch([]), { JOBS_SEED_BOARDS: "false", JOBS_BOARDS: "lever:examplefreight=Example Freight DAC", JOBS_CACHE_DIR: dir }));
    expect(later.body.data.companies[0].company).toBe("Example Freight DAC");
  });

  it("returns NOT_FOUND when nothing is found, and BAD_ARGS for a name with no usable words", async () => {
    const fetch = fakeFetch([{ match: /./, status: 404, body: "" }]);
    const missing = await callTool(mod, "jobs_company_adverts", { company: "Nobody Here" }, ctxFor(fetch));
    expect(missing.body.error.code).toBe("NOT_FOUND");
    expect(missing.body.error.hint).toMatch(/JOBS_BOARDS/);
    const bad = await callTool(mod, "jobs_company_adverts", { company: "??" }, ctxFor(fetch));
    expect(bad.body.error.code).toBe("BAD_ARGS");
  });
});

describe("jobs_get_advert", () => {
  it("returns scrubbed text, duties, systems and families for one advert", async () => {
    const { ok, body } = await callTool(mod, "jobs_get_advert", { id: "greenhouse:examplefoods:5001" }, ctxFor(fakeFetch(ROUTES)));
    expect(ok).toBe(true);
    expect(body.data).toMatchObject({
      title: "Accounts Payable Administrator", company: "Example Foods Ltd.", county: "Dublin", posted: "2026-12-04",
      role_families: ["accounts_payable"], systems: ["Sage", "Excel"], text_truncated: false
    });
    expect(body.data.duties.map((d: { phrase: string }) => d.phrase)).toEqual(expect.arrayContaining(["Enter supplier invoices", "Match invoices to purchase orders and delivery dockets", "Chase paperwork and approvals", "Prepare the weekly payment run and reconcile supplier statements"]));
    expect(body.data.text).toContain("- Enter supplier invoices onto Sage 200 each day");
    expect(body.data.text).toContain("contact [name removed] on [phone removed] or email [email removed]");
    expect(body.url).toBe("https://job-boards.greenhouse.io/examplefoods/jobs/5001");
  });

  it("analyses supplied text without a network call and bounds the text", async () => {
    const fetch = fakeFetch([]);
    const text = "Key in sales orders from email into Intact iQ and chase outstanding proofs of delivery. Queries to Anne Walsh, anne@acme.example. ".repeat(3);
    const { ok, body } = await callTool(mod, "jobs_get_advert", { text, max_chars: 200 }, ctxFor(fetch));
    expect(ok).toBe(true);
    expect(body.data.systems).toEqual(["Intact"]);
    expect(body.data.duties.map((d: { kind: string }) => d.kind)).toEqual(["keying", "chasing"]);
    expect(body.data.text).toHaveLength(200);
    expect(body.data.text_truncated).toBe(true);
    expect(JSON.stringify(body)).not.toContain("acme.example");
    expect(fetch.calls).toHaveLength(0);
  });

  it("explains a closed advert, a bad id and a missing argument", async () => {
    const ctx = ctxFor(fakeFetch(ROUTES));
    expect((await callTool(mod, "jobs_get_advert", { id: "greenhouse:examplefoods:999" }, ctx)).body.error.code).toBe("NOT_FOUND");
    expect((await callTool(mod, "jobs_get_advert", { id: "indeed:acme:12345" }, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "jobs_get_advert", { id: "greenhouse:bad/slug:1" }, ctx)).body.error.code).toBe("BAD_ARGS");
    expect((await callTool(mod, "jobs_get_advert", {}, ctx)).body.error.code).toBe("BAD_ARGS");
  });
});

describe("caching", () => {
  it("serves repeat calls from the in-memory cache", async () => {
    const fetch = fakeFetch(ROUTES);
    const ctx = ctxFor(fetch);
    await callTool(mod, "jobs_search", { keywords: "clerk" }, ctx);
    const again = await callTool(mod, "jobs_hiring_signals", {}, ctx);
    expect(again.body.cached).toBe(true);
    expect(fetch.calls).toHaveLength(2);
  });

  it("keeps a scrubbed copy on disk with an expiry when JOBS_CACHE_DIR is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-cache-"));
    tmpDirs.push(dir);
    const env = { ...ENV, JOBS_CACHE_DIR: dir };
    const first = fakeFetch(ROUTES);
    await callTool(mod, "jobs_hiring_signals", {}, ctxFor(first, env));
    expect(first.calls).toHaveLength(2);
    const files = readdirSync(dir);
    expect(files).toHaveLength(2);
    const stored = files.map((name) => readFileSync(join(dir, name), "utf8")).join("\n");
    expect(stored).not.toMatch(/Mary|Byrne|087 123|examplefoods\.example/);
    expect(stored).toContain("[email removed]");

    // A new process (new context) within the expiry reads the disk copy and makes no request.
    const second = fakeFetch([]);
    const warm = await callTool(mod, "jobs_hiring_signals", {}, ctxFor(second, env));
    expect(warm.body.data.total_matching_adverts).toBe(6);
    expect(warm.body.cached).toBe(true);
    expect(second.calls).toHaveLength(0);

    // After the 6 hour expiry the boards are read again.
    const third = fakeFetch(ROUTES);
    const later = createContext({ fetch: third, env, now: () => new Date(NOW.getTime() + 7 * 60 * 60 * 1000) });
    await callTool(mod, "jobs_hiring_signals", {}, later);
    expect(third.calls).toHaveLength(2);
  });
});

describe("module wiring", () => {
  it("has a valid dataset card and lists what it reads and does not read", async () => {
    expect(cardProblems(mod.card!, mod.tools.map((tool) => tool.name))).toEqual([]);
    expect(mod.tools.map((tool) => tool.name)).toEqual(["jobs_hiring_signals", "jobs_search", "jobs_company_adverts", "jobs_get_advert", "jobs_list_sources"]);
    const fetch = fakeFetch([]);
    const { body } = await callTool(mod, "jobs_list_sources", {}, ctxFor(fetch));
    expect(body.data.read.map((s: { source: string }) => s.source)).toEqual(["greenhouse", "greenhouse-eu", "lever", "lever-eu", "ashby", "personio", "teamtailor"]);
    expect(body.data.not_read.map((s: { source: string }) => s.source)).toEqual(expect.arrayContaining(["Indeed", "IrishJobs.ie and Jobs.ie", "LinkedIn", "Adzuna API"]));
    expect(body.data.role_families).toHaveLength(9);
    expect(fetch.calls).toHaveLength(0);
  });
});
