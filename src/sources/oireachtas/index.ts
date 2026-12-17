import { z } from "zod";
import { HOUR } from "../../gateway/context.js";
import { bound, envelope, MAX_LIMIT, type SourceInfo } from "../../gateway/envelope.js";
import { ToolError } from "../../gateway/errors.js";
import { defineTool, type SourceModule, type ToolContext } from "../../gateway/module.js";
import { actUri } from "../legislation/index.js";
import { oireachtasCard } from "./card.js";

export const oireachtasInfo: SourceInfo = {
  id: "oireachtas",
  name: "Houses of the Oireachtas Open Data API",
  licence: "Oireachtas (Open Data) PSI Licence",
  attribution: "Contains Oireachtas information licensed under the Oireachtas (Open Data) PSI Licence.",
  homepage: "https://api.oireachtas.ie"
};

export const OIREACHTAS_API = "https://api.oireachtas.ie/v1";
const TTL = HOUR;
export const CURRENT_HOUSE = { dail: "34", seanad: "27" } as const;

/* eslint-disable @typescript-eslint/no-explicit-any -- the Oireachtas API is large and loosely typed; we pick fields defensively. */
type Json = any;

// Bill records are ~10KB each; 250 keeps a page well under the 5MB response bound.
const BILL_SCAN = 250;

const limit = z.number().int().min(1).max(MAX_LIMIT).default(50).describe("Maximum results (1-500).");
const chamber = z.enum(["dail", "seanad"]).default("dail").describe("dail (Dáil Éireann) or seanad (Seanad Éireann).");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

function apiUrl(path: string, params: Record<string, string | number | undefined>): string {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
  return `${OIREACHTAS_API}/${path}${query ? `?${query}` : ""}`;
}

async function getList(ctx: ToolContext, path: string, params: Record<string, string | number | undefined>) {
  const url = apiUrl(path, params);
  const result = await ctx.cachedJson<{ head?: { counts?: Record<string, number> }; results?: Json[] }>(url, TTL, {
    label: "Oireachtas API"
  });
  if (!Array.isArray(result.value.results)) throw new ToolError("UPSTREAM_DOWN", "Oireachtas API returned an unexpected response.");
  const counts = result.value.head?.counts ?? {};
  const total = Object.entries(counts).find(([key]) => key !== "resultCount")?.[1] ?? result.value.results.length;
  return { url, results: result.value.results, total, cached: result.cached, stale: result.stale };
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

function summariseMember(raw: Json, house: string, today: string) {
  const m = raw.member;
  const membership =
    (m.memberships ?? []).map((x: Json) => x.membership).find((x: Json) => x.house?.houseNo === house) ?? m.memberships?.[0]?.membership;
  const party = membership?.parties?.map((p: Json) => p.party).find((p: Json) => !p.dateRange?.end) ?? membership?.parties?.at(-1)?.party;
  const offices = (membership?.offices ?? [])
    .map((o: Json) => o.office)
    .filter((o: Json) => !o.dateRange?.end)
    .map((o: Json) => o.officeName?.showAs)
    .filter(Boolean);
  return {
    member_code: m.memberCode as string,
    name: m.fullName as string,
    party: (party?.showAs as string | undefined) ?? null,
    constituency: (membership?.represents?.[0]?.represent?.showAs as string | undefined) ?? null,
    house: (membership?.house?.showAs as string | undefined) ?? null,
    current_offices: offices,
    date_range: { start: (membership?.dateRange?.start as string | undefined) ?? null, end: (membership?.dateRange?.end as string | undefined) ?? null },
    // A seat is held until its end date; an ended membership (resignation, death, election to another office) is former.
    current: !membership?.dateRange?.end || String(membership.dateRange.end) >= today,
    uri: m.uri as string
  };
}

function summariseBill(raw: Json) {
  const b = raw.bill;
  const stage = b.mostRecentStage?.event;
  return {
    bill: `${b.billYear}/${b.billNo}`,
    title: (b.shortTitleEn as string).trim(),
    status: b.status as string,
    source: b.source as string,
    origin_house: (b.originHouse?.showAs as string | undefined) ?? null,
    latest_stage: stage ? { stage: stage.showAs, chamber: stage.chamber?.showAs ?? null, date: stage.dates?.at(-1)?.date ?? null } : null,
    sponsors: (b.sponsors ?? []).map((s: Json) => s.sponsor?.by?.showAs ?? s.sponsor?.as?.showAs).filter(Boolean),
    act: b.act ? { title: b.act.shortTitleEn ?? null, act: `${b.act.actYear}/${b.act.actNo}` } : null,
    long_title: stripHtml(b.longTitleEn ?? "").slice(0, 600),
    last_updated: b.lastUpdated ?? null,
    url: `https://www.oireachtas.ie/en/bills/bill/${b.billYear}/${b.billNo}/`
  };
}

const stripHtml = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

async function membersOf(ctx: ToolContext, house: "dail" | "seanad", houseNo: string) {
  return getList(ctx, "members", { chamber: house, house_no: houseNo, limit: 300 });
}

const membersTool = defineTool({
  name: "oireachtas_search_members",
  title: "Search TDs and Senators",
  description:
    "Find sitting members of the Dáil or Seanad by name, party or constituency. Defaults to the current 34th Dáil and to members whose seat has not ended; set include_former=true to also list members who left mid-term (each has date_range and current). Returns member codes usable with oireachtas_search_questions.",
  inputSchema: {
    name: z.string().max(80).optional().describe("Part of the member's name (accents optional)."),
    party: z.string().max(80).optional().describe("Party name, e.g. 'Fianna Fáil', 'Sinn Féin', 'Independent'."),
    constituency: z.string().max(80).optional().describe("Constituency or Seanad panel, e.g. 'Cork South-Central'."),
    chamber,
    house_no: z.string().regex(/^\d{1,2}$/).optional().describe("Dáil/Seanad number; defaults to the current house."),
    include_former: z
      .boolean()
      .default(false)
      .describe("Also return members whose seat in this house has ended. Always on for a past (dissolved) house."),
    limit
  },
  handler: async ({ name, party, constituency, chamber: house, house_no, include_former, limit: max }, ctx) => {
    const houseNo = house_no ?? CURRENT_HOUSE[house];
    // Every membership of a dissolved house has an end date, so "current only" applies to the sitting house.
    const sittingHouse = houseNo === CURRENT_HOUSE[house];
    const today = ctx.now().toISOString().slice(0, 10);
    const list = await membersOf(ctx, house, houseNo);
    const all = list.results.map((r) => summariseMember(r, houseNo, today));
    const filtered = all.filter(
      (m) =>
        (!name || fold(m.name).includes(fold(name))) &&
        (!party || fold(m.party ?? "").includes(fold(party))) &&
        (!constituency || fold(m.constituency ?? "").includes(fold(constituency)))
    );
    const matches = filtered.filter((m) => include_former || !sittingHouse || m.current);
    const { items, truncated } = bound(matches, max);
    const former = filtered.length - matches.length;
    return envelope(oireachtasInfo, {
      data: {
        total: matches.length,
        members: items,
        ...(former ? { note: `${former} former member(s) matching this search whose seat has ended are excluded; set include_former=true to list them.` } : {})
      },
      url: list.url,
      cached: list.cached,
      stale: list.stale,
      truncated
    });
  }
});

const billsTool = defineTool({
  name: "oireachtas_search_bills",
  title: "Search Oireachtas bills",
  description:
    "Search bills before or passed by the Oireachtas, most recently updated first. Filter by words in the title, year and status (Current, Enacted, Lapsed, Withdrawn, Defeated, Rejected). Title words are matched within the 250 most recently updated bills for the chosen year/status, so add a year for older bills.",
  inputSchema: {
    query: z.string().max(120).optional().describe("Words that must appear in the bill's short title."),
    year: z.string().regex(/^\d{4}$/).optional().describe("Bill year, e.g. 2025."),
    status: z.enum(["Current", "Enacted", "Lapsed", "Withdrawn", "Defeated", "Rejected"]).optional(),
    limit
  },
  handler: async ({ query, year, status, limit: max }, ctx) => {
    const list = await getList(ctx, "legislation", { bill_year: year, bill_status: status, limit: query ? BILL_SCAN : Math.min(max, BILL_SCAN), lang: "en" });
    const words = query ? fold(query).split(/\s+/).filter(Boolean) : [];
    const bills = list.results.map(summariseBill).filter((b) => words.every((w) => fold(`${b.title} ${b.long_title}`).includes(w)));
    const { items, truncated } = bound(bills, max);
    return envelope(oireachtasInfo, {
      data: { total: query ? bills.length : list.total, bills: items },
      url: list.url,
      cached: list.cached,
      stale: list.stale,
      truncated: truncated || (!query && list.total > items.length)
    });
  }
});

const debatesTool = defineTool({
  name: "oireachtas_get_debates",
  title: "Oireachtas debate records",
  description: "List sitting days of the Dáil or Seanad with the topics debated (section headings), most recent first.",
  inputSchema: {
    date_from: isoDate.optional().describe("Earliest date (YYYY-MM-DD)."),
    date_to: isoDate.optional().describe("Latest date (YYYY-MM-DD)."),
    chamber,
    limit: z.number().int().min(1).max(50).default(5).describe("Maximum sitting days (1-50)."),
    max_sections: z.number().int().min(1).max(100).default(25).describe("Maximum topics listed per day.")
  },
  handler: async ({ date_from, date_to, chamber: house, limit: max, max_sections }, ctx) => {
    const list = await getList(ctx, "debates", {
      chamber_type: "house",
      chamber: house,
      date_start: date_from,
      date_end: date_to,
      limit: max,
      lang: "en"
    });
    const days = list.results.slice(0, max).map((r) => {
      const d = r.debateRecord;
      const sections = (d.debateSections ?? []).map((s: Json) => s.debateSection);
      return {
        date: d.date as string,
        chamber: d.chamber?.showAs ?? null,
        house: d.house?.showAs ?? null,
        counts: d.counts ?? null,
        topics: sections.slice(0, max_sections).map((s: Json) => ({
          title: s.showAs,
          type: s.debateType,
          speakers: s.counts?.speakerCount ?? null
        })),
        total_topics: sections.length,
        url: `https://www.oireachtas.ie/en/debates/debate/${house}/${d.date}/`
      };
    });
    return envelope(oireachtasInfo, {
      data: { total: list.total, days },
      url: list.url,
      cached: list.cached,
      stale: list.stale,
      truncated: list.total > days.length || days.some((d) => d.total_topics > d.topics.length)
    });
  }
});

const questionsTool = defineTool({
  name: "oireachtas_search_questions",
  title: "Parliamentary questions",
  description:
    "Parliamentary questions put to ministers. Filter by asking member (member_code from oireachtas_search_members), dates and oral/written type.",
  inputSchema: {
    member_code: z.string().max(120).optional().describe("Member code, e.g. Simon-Harris.D.2011-03-09."),
    date_from: isoDate.optional(),
    date_to: isoDate.optional(),
    type: z.enum(["oral", "written"]).optional(),
    limit
  },
  handler: async ({ member_code, date_from, date_to, type, limit: max }, ctx) => {
    const list = await getList(ctx, "questions", {
      member_id: member_code ? `https://data.oireachtas.ie/ie/oireachtas/member/id/${member_code}` : undefined,
      date_start: date_from,
      date_end: date_to,
      qtype: type,
      limit: max
    });
    const questions = list.results.slice(0, max).map((r) => {
      const q = r.question;
      return {
        date: q.date as string,
        type: q.questionType as string,
        number: q.questionNumber ?? null,
        asked_by: q.by?.showAs ?? null,
        to: q.to?.showAs ?? null,
        topic: q.debateSection?.showAs ?? null,
        question: String(q.showAs ?? "").trim(),
        uri: q.uri as string
      };
    });
    return envelope(oireachtasInfo, {
      data: { total: list.total, questions },
      url: list.url,
      cached: list.cached,
      stale: list.stale,
      truncated: list.total > questions.length
    });
  }
});

const votesTool = defineTool({
  name: "oireachtas_get_votes",
  title: "Dáil and Seanad divisions",
  description: "Recorded votes (divisions) with subject, outcome and Tá/Níl/Staon tallies. Use dates to narrow.",
  inputSchema: { date_from: isoDate.optional(), date_to: isoDate.optional(), chamber, limit },
  handler: async ({ date_from, date_to, chamber: house, limit: max }, ctx) => {
    const list = await getList(ctx, "divisions", {
      chamber_type: "house",
      chamber: house,
      date_start: date_from,
      date_end: date_to,
      limit: max
    });
    const votes = list.results.slice(0, max).map((r) => {
      const d = r.division;
      const tally = (key: string) => d.tallies?.[key]?.tally ?? 0;
      return {
        date: d.date as string,
        vote_id: d.voteId as string,
        debate: d.debate?.showAs ?? null,
        subject: String(d.subject?.showAs ?? "").trim() || null,
        outcome: d.outcome as string,
        ta: tally("taVotes"),
        nil: tally("nilVotes"),
        staon: tally("staonVotes"),
        uri: d.uri as string
      };
    });
    return envelope(oireachtasInfo, {
      data: { total: list.total, votes },
      url: list.url,
      cached: list.cached,
      stale: list.stale,
      truncated: list.total > votes.length
    });
  }
});

/** Keeps only https links on the Oireachtas data host; upstream URLs are returned, never fetched. */
function oireachtasDataLink(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "data.oireachtas.ie" && !url.username && !url.password && !url.port && !url.search ? url.href : null;
  } catch {
    return null;
  }
}

const refNumber = z.number().int().min(1).max(9999);

const billTool = defineTool({
  name: "oireachtas_get_bill",
  title: "Bill stages and Act link",
  description:
    "One bill's passage through the Oireachtas, found by bill (bill_year + bill_no) or by the Act it became (act_year + act_no): status, sponsors, every stage with chamber and date, published versions, and for enacted bills the Act number, date signed and Irish Statute Book ELI link.",
  inputSchema: {
    act_year: refNumber.min(1922).max(2100).optional().describe("Year of the Act, e.g. 2018. Use with act_no."),
    act_no: refNumber.optional().describe("Act number within the year, e.g. 7 (Data Protection Act 2018)."),
    bill_year: refNumber.min(1922).max(2100).optional().describe("Bill year. Use with bill_no instead of act_year/act_no."),
    bill_no: refNumber.optional().describe("Bill number within the year."),
    limit: z.number().int().min(1).max(100).default(40).describe("Maximum stages and versions to list.")
  },
  example: { act_year: 2018, act_no: 7 },
  handler: async ({ act_year, act_no, bill_year, bill_no, limit: max }, ctx) => {
    const byAct = act_year !== undefined && act_no !== undefined;
    const byBill = bill_year !== undefined && bill_no !== undefined;
    if (byAct === byBill) {
      throw new ToolError("BAD_ARGS", "Give either act_year and act_no, or bill_year and bill_no.", {
        hint: "For example { act_year: 2018, act_no: 7 } or { bill_year: 2018, bill_no: 10 }."
      });
    }
    const list = await getList(ctx, "legislation", byAct ? { act_year, act_no, lang: "en" } : { bill_year, bill_no, lang: "en" });
    const wanted = list.results.filter((r) =>
      byAct ? Number(r.bill?.act?.actYear) === act_year && Number(r.bill?.act?.actNo) === act_no : Number(r.bill?.billYear) === bill_year && Number(r.bill?.billNo) === bill_no
    );
    const raw = wanted[0];
    if (!raw) {
      throw new ToolError("NOT_FOUND", byAct ? `No bill in the Oireachtas API became Act ${act_no} of ${act_year}.` : `No bill ${bill_year}/${bill_no} in the Oireachtas API.`, {
        hint: "Check the number with legislation_list_acts or oireachtas_search_bills. Older Acts may predate the API's bill records."
      });
    }
    const b = raw.bill;
    const summary = summariseBill(raw);
    const stages = (b.stages ?? []).map((s: Json) => s.event).filter(Boolean).map((e: Json) => ({
      stage: e.showAs ?? null,
      chamber: e.chamber?.showAs ?? null,
      house: e.house?.showAs ?? null,
      date: e.dates?.at(-1)?.date ?? null,
      completed: e.stageCompleted ?? null
    }));
    const versions = (b.versions ?? []).map((v: Json) => v.version).filter(Boolean).map((v: Json) => ({
      title: v.showAs ?? null,
      type: v.docType ?? null,
      language: v.lang ?? null,
      date: v.date ?? null,
      pdf: oireachtasDataLink(v.formats?.pdf?.uri)
    }));
    const actYear = Number(b.act?.actYear);
    const actNo = Number(b.act?.actNo);
    const act = b.act && Number.isInteger(actYear) && Number.isInteger(actNo) && actYear > 0 && actNo > 0
      ? {
          title: b.act.shortTitleEn ?? null,
          year: actYear,
          number: actNo,
          date_signed: b.act.dateSigned ?? null,
          eli: actUri(actYear, actNo),
          effects: `https://www.irishstatutebook.ie/eli/isbc/${actYear}_${actNo}.html`
        }
      : null;
    const [s, v] = [bound(stages, max), bound(versions, max)];
    return envelope(oireachtasInfo, {
      data: {
        bill: summary.bill,
        title: summary.title,
        status: summary.status,
        source: summary.source,
        origin_house: summary.origin_house,
        sponsors: summary.sponsors,
        long_title: summary.long_title,
        latest_stage: summary.latest_stage,
        last_updated: summary.last_updated,
        url: summary.url,
        act,
        stages: s.items,
        versions: v.items,
        warnings: [
          "Not legal advice.",
          ...(act ? ["The ELI link is the Act as enacted in the Irish Statute Book (Oireachtas (Open Data) PSI Licence); use legislation_get_act_effects for later amendments."] : [])
        ]
      },
      url: list.url,
      cached: list.cached,
      stale: list.stale,
      truncated: s.truncated || v.truncated
    });
  }
});

async function search(query: string, max: number, ctx: ToolContext) {
  const [members, bills] = await Promise.all([
    membersOf(ctx, "dail", CURRENT_HOUSE.dail),
    getList(ctx, "legislation", { limit: BILL_SCAN, lang: "en" })
  ]);
  const words = fold(query).split(/\s+/).filter((w) => w.length > 2);
  const score = (text: string) => words.filter((w) => fold(text).includes(w)).length;
  const hits = [
    ...members.results
      .map((r) => summariseMember(r, CURRENT_HOUSE.dail, ctx.now().toISOString().slice(0, 10)))
      .filter((m) => m.current)
      .map((m) => ({
      s: score(`${m.name} ${m.party ?? ""} ${m.constituency ?? ""}`),
      hit: { id: `oireachtas:member/${m.member_code}`, title: `${m.name} TD (${m.party ?? "?"}, ${m.constituency ?? "?"})`, url: m.uri }
    })),
    ...bills.results.map(summariseBill).map((b) => ({
      s: score(b.title),
      hit: { id: `oireachtas:bill/${b.bill}`, title: `${b.title} [${b.status}]`, url: b.url }
    }))
  ];
  return hits
    .filter((h) => h.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, max)
    .map((h) => h.hit);
}

async function fetchById(key: string, ctx: ToolContext) {
  const meta = { source: oireachtasInfo.name, licence: oireachtasInfo.licence, attribution: oireachtasInfo.attribution };
  const bill = key.match(/^bill\/(\d{4})\/(\d+)$/);
  if (bill) {
    const list = await getList(ctx, "legislation", { bill_year: bill[1], bill_no: bill[2], lang: "en" });
    // Cite only the bill that was asked for, never the first result of a looser match.
    const raw = list.results.find((r: Json) => String(r?.bill?.billYear) === bill[1] && String(Number(r?.bill?.billNo)) === String(Number(bill[2])));
    if (!raw) throw new ToolError("NOT_FOUND", `No bill ${bill[1]}/${bill[2]}.`);
    const b = summariseBill(raw);
    const text = [
      `${b.title} (${b.bill})`,
      `Status: ${b.status}. Source: ${b.source}. Origin: ${b.origin_house ?? "?"}.`,
      b.latest_stage ? `Latest stage: ${b.latest_stage.stage} (${b.latest_stage.chamber ?? ""}, ${b.latest_stage.date ?? ""}).` : "",
      b.sponsors.length ? `Sponsors: ${b.sponsors.join(", ")}.` : "",
      b.act ? `Enacted as ${b.act.title ?? ""} (${b.act.act}).` : "",
      b.long_title
    ]
      .filter(Boolean)
      .join("\n");
    return { id: `oireachtas:${key}`, title: b.title, text, url: b.url, metadata: { ...meta, api: list.url } };
  }
  const member = key.match(/^member\/(.+)$/);
  if (member) {
    const list = await membersOf(ctx, "dail", CURRENT_HOUSE.dail);
    const raw = list.results.find((r) => r.member?.memberCode === member[1]);
    if (!raw) throw new ToolError("NOT_FOUND", `No TD of the current Dáil with code ${member[1]}.`);
    const m = summariseMember(raw, CURRENT_HOUSE.dail, ctx.now().toISOString().slice(0, 10));
    const text = [
      `${m.name} — ${m.house ?? ""}`,
      m.current ? "" : `Former member: seat ended ${m.date_range.end}.`,
      `Party: ${m.party ?? "?"}. Constituency: ${m.constituency ?? "?"}.`,
      m.current_offices.length ? `Current offices: ${m.current_offices.join("; ")}.` : ""
    ]
      .filter(Boolean)
      .join("\n");
    return { id: `oireachtas:${key}`, title: m.name, text, url: m.uri, metadata: { ...meta, api: list.url } };
  }
  throw new ToolError("BAD_ARGS", `Unknown Oireachtas id "${key}".`, { hint: "Ids look like oireachtas:bill/2024/101 or oireachtas:member/<code>." });
}

export const oireachtasModule: SourceModule = {
  info: oireachtasInfo,
  summary: "Parliament: TDs and Senators, bills and their stages (linked to the enacted Act), debates, parliamentary questions and votes.",
  domain: "law/politics", card: oireachtasCard,
  coverage: "Houses of the Oireachtas: members, bills, debates, parliamentary questions and divisions from the Oireachtas Open Data API.",
  tools: [membersTool, billsTool, billTool, debatesTool, questionsTool, votesTool],
  search,
  fetchById
};
