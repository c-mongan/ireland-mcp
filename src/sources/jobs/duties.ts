import { fold } from "./text.js";

/** Verbs and objects that together describe manual document handling. */
const DUTY_PATTERNS: Array<{ kind: string; pattern: RegExp }> = [
  { kind: "keying", pattern: /\b(?:enter(?:ing)?|input(?:ting)?|key(?:ing)? in|keying|log(?:ging)?|record(?:ing)?|upload(?:ing)?|captur(?:e|ing)|typ(?:e|ing) up|re-?key(?:ing)?)\b[^.;\n]{0,60}\b(?:orders?|invoices?|data|details|information|records?|entries|declarations?|timesheets?|receipts?|payments?|purchase orders?|pos?|claims?|applications?|forms?|documents?|transactions?|journals?)\b/i },
  { kind: "matching", pattern: /\b(?:match(?:ing)?|reconcil(?:e|ing|iation of)|three[- ]way match(?:ing)?|3[- ]way match(?:ing)?|cross[- ]check(?:ing)?|check(?:ing)?|verif(?:y|ying))\b[^.;\n]{0,60}\b(?:invoices?|purchase orders?|pos?|statements?|delivery (?:dockets?|notes?)|dockets?|goods received notes?|grns?|receipts?|accounts?|payments?|remittances?|bank|ledgers?|documents?|paperwork)\b/i },
  { kind: "chasing", pattern: /\b(?:chas(?:e|ing)|follow(?:ing)? up(?: on)?|request(?:ing)?|obtain(?:ing)?|track(?:ing)? down|collect(?:ing)?)\b[^.;\n]{0,60}\b(?:paperwork|documents?|documentation|invoices?|payments?|approvals?|signatures?|pods?|proofs? of delivery|statements?|outstanding|overdue|debts?|purchase orders?|pos?|certificates?|timesheets?|missing)\b/i },
  { kind: "processing", pattern: /\b(?:process(?:ing)?|prepar(?:e|ing)|generat(?:e|ing)|rais(?:e|ing)|issu(?:e|ing)|post(?:ing)?|cod(?:e|ing)|batch(?:ing)?|allocat(?:e|ing))\b[^.;\n]{0,50}\b(?:invoices?|credit notes?|purchase orders?|sales orders?|orders?|payment runs?|payments?|expenses?|remittances?|statements?|customs (?:entries|declarations?)|declarations?|quotes?|quotations?|tenders?|journals?|cash|receipts?|lodgements?|dockets?)\b/i },
  { kind: "filing", pattern: /\b(?:fil(?:e|ing)|scan(?:ning)?|index(?:ing)?|archiv(?:e|ing)|photocopy(?:ing)?|print(?:ing)?|collat(?:e|ing)|maintain(?:ing)?|updat(?:e|ing))\b[^.;\n]{0,50}\b(?:documents?|documentation|records?|files?|registers?|spreadsheets?|logs?|paperwork|invoices?|drawings?|databases?|trackers?|certificates?)\b/i },
  { kind: "manual", pattern: /\b(?:manual(?:ly)?|paper[- ]based|by hand|hard cop(?:y|ies)|spreadsheets?|copy(?:ing)? and past(?:e|ing)|re-?typ(?:e|ing))\b[^.;\n]{0,60}/i },
  { kind: "customs", pattern: /\b(?:customs (?:entries|declarations?|clearance|documentation|paperwork)|import (?:and|&|\/) ?export (?:documentation|declarations?|paperwork)|sad (?:forms?|documents?)|t1 (?:forms?|documents?)|commodity codes?|tariff classification|aep(?: system)?|commercial invoices?|bills? of lading|packing lists?)\b[^.;\n]{0,40}/i },
  { kind: "tendering", pattern: /\b(?:compil(?:e|ing)|coordinat(?:e|ing)|co-ordinat(?:e|ing)|collat(?:e|ing)|complet(?:e|ing)|submit(?:ting)?|format(?:ting)?)\b[^.;\n]{0,50}\b(?:tenders?|bids?|pqqs?|pre-?qualification questionnaires?|rfps?|rfqs?|proposals?|submissions?|etenders)\b/i }
];

/** Business systems named in adverts. Keys are display names; values match the folded text. */
const SYSTEMS: Array<[string, RegExp]> = [
  ["Sage", /\bsage(?: (?:50|200|300|x3|intacct|line 50|accounts|payroll|micropay))?\b/],
  ["Xero", /\bxero\b/],
  ["SAP", /\bsap(?: (?:s 4 ?hana|s4 ?hana|ecc|fico|business one|b1|ariba|concur))?\b/],
  ["Intact", /\bintact(?: (?:iq|xline|software|system))\b/],
  ["Microsoft Dynamics", /\b(?:microsoft |ms )?dynamics(?: (?:365|nav|ax|gp|bc|crm))?\b|\bnavision\b|\bbusiness central\b|\bd365\b/],
  ["Oracle", /\boracle(?: (?:fusion|ebs|e business suite|netsuite|financials|cloud))?\b/],
  ["NetSuite", /\bnetsuite\b/],
  ["QuickBooks", /\bquick ?books\b/],
  ["Exchequer", /\bexchequer\b/],
  ["TAS Books", /\btas books?\b/],
  ["Big Red Book", /\bbig red (?:book|cloud)\b/],
  ["SortMyBooks", /\bsort ?my ?books\b/],
  ["Surf Accounts", /\bsurf accounts\b/],
  ["AccountsIQ", /\baccounts ?iq\b/],
  ["Kerridge", /\bkerridge\b|\bk8\b/],
  ["Infor", /\binfor(?: (?:m3|ln|syteline|sun ?systems))?\b|\bsun ?systems\b/],
  ["Epicor", /\bepicor\b/],
  ["Syspro", /\bsyspro\b/],
  ["Opera", /\bpegasus opera\b|\bopera (?:3|ii|accounts)\b/],
  ["Coupa", /\bcoupa\b/],
  ["Basware", /\bbasware\b/],
  ["Workday", /\bworkday\b/],
  ["JD Edwards", /\bjd edwards\b|\bjde\b/],
  ["Agresso / Unit4", /\bagresso\b|\bunit ?4\b/],
  ["Access Dimensions", /\baccess dimensions\b/],
  ["Salesforce", /\bsalesforce\b/],
  ["Excel", /\bexcel\b|\bv ?lookups?\b|\bpivot tables?\b/],
  ["Revenue AEP / AIS", /\baep\b|\bautomated (?:entry|import) (?:processing|system)\b|\brevenue online service\b|\bros\b/],
  ["Thyme-IT / customs software", /\bthyme ?it\b|\bdescartes\b|\basm sequoia\b|\bcustoms ?pro\b/],
  ["CargoWise", /\bcargo ?wise\b/],
  ["Viewpoint / Aconex", /\bviewpoint\b|\baconex\b|\basite\b|\bprocore\b/],
  ["SharePoint", /\bshare ?point\b/],
  ["Veeva / TrackWise", /\bveeva\b|\btrack ?wise\b|\bmaster ?control\b/],
  ["eTenders", /\be ?tenders\b/],
  ["Micropay / payroll software", /\bmicropay\b|\bthesaurus\b|\bbright ?pay\b|\bcollsoft\b|\bcore ?hr\b/],
  ["Bank portals", /\bbank(?:ing)? (?:portal|online|platform)s?\b|\bsepa (?:files?|payments?)\b/]
];

export interface DutyPhrase {
  kind: string;
  phrase: string;
}

const clean = (text: string) => text.replace(/\s+/g, " ").replace(/^[\s\-•*·:,]+|[\s\-•*·:,]+$/g, "").trim();

/** Short phrases from advert text that describe manual document work, at most `max`, without repeats. */
export function extractDuties(text: string, max = 25): DutyPhrase[] {
  const out: DutyPhrase[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\n|(?<=[.;])\s+/)) {
    if (line.length < 8) continue;
    for (const { kind, pattern } of DUTY_PATTERNS) {
      const match = pattern.exec(line);
      if (!match) continue;
      const phrase = clean(match[0]).slice(0, 140);
      const key = fold(phrase);
      if (phrase.length < 8 || seen.has(key)) continue;
      seen.add(key);
      out.push({ kind, phrase });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** Display names of business systems mentioned in advert text, in first-mention order. */
export function extractSystems(text: string): string[] {
  const folded = fold(text);
  return SYSTEMS.map(([name, pattern]) => ({ name, at: folded.search(pattern) }))
    .filter((hit) => hit.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((hit) => hit.name);
}
