import { fold } from "./text.js";

export interface RoleFamily {
  id: string;
  label: string;
  /** Phrases matched against the folded advert title (whole words). */
  title: string[];
}

/**
 * Manual office roles: jobs whose core work is keying, matching, checking and chasing documents.
 * A company advertising several of these is likely to run that process by hand.
 */
export const ROLE_FAMILIES: RoleFamily[] = [
  {
    id: "accounts_payable",
    label: "Accounts payable",
    title: ["accounts payable", "account payable", "ap specialist", "ap clerk", "ap administrator", "ap accountant", "ap analyst", "ap associate", "ap assistant", "ap team", "ap processor", "ap executive", "ap officer", "purchase ledger", "creditors clerk", "creditors ledger", "invoice processing", "invoice processor", "invoicing clerk", "invoicing administrator", "payables", "procure to pay", "purchase to pay", "p2p specialist", "p2p analyst", "p2p administrator"]
  },
  {
    id: "accounts_assistant",
    label: "Accounts assistant and bookkeeping",
    title: ["accounts assistant", "accounts administrator", "accounts clerk", "accounts technician", "accounts executive", "accounts officer", "bookkeeper", "book keeper", "finance assistant", "finance administrator", "finance clerk", "finance officer", "accounting assistant", "accounting technician", "accounting clerk", "accounts receivable", "ar specialist", "ar clerk", "ar analyst", "ar administrator", "sales ledger", "debtors ledger", "billing administrator", "billing specialist", "billing clerk", "billing analyst", "cash allocation", "cash allocations", "cash posting", "cash application", "payroll administrator", "payroll clerk", "payroll assistant", "payroll specialist", "bank reconciliation", "reconciliation clerk", "reconciliations administrator", "order to cash", "record to report"]
  },
  {
    id: "credit_control",
    label: "Credit control",
    title: ["credit control", "credit controller", "credit and collections", "collections specialist", "collections administrator", "collections analyst", "collections agent", "collections executive", "collections officer", "debt collection", "credit analyst", "credit administrator"]
  },
  {
    id: "order_entry",
    label: "Order entry and sales administration",
    title: ["order entry", "order processing", "order processor", "sales order", "order management", "order administrator", "order desk", "order fulfilment administrator", "order fulfillment administrator", "sales administrator", "sales administration", "sales support administrator", "sales office administrator", "internal sales administrator", "customer service administrator", "customer order", "purchasing administrator", "purchasing assistant", "procurement administrator", "procurement assistant", "supply chain administrator", "logistics administrator", "logistics coordinator", "transport administrator", "shipping administrator", "shipping clerk", "warehouse administrator", "stock administrator", "inventory administrator", "inventory clerk", "despatch clerk", "dispatch clerk", "goods in clerk", "contracts administrator"]
  },
  {
    id: "data_entry",
    label: "Data entry",
    title: ["data entry", "data input", "data inputter", "data administrator", "data processor", "data processing clerk", "data capture", "records clerk", "records administrator", "records officer", "database administrator assistant", "scanning operator", "scanning clerk", "document scanning", "indexing clerk", "claims administrator", "claims processor", "claims handler", "policy administrator", "pensions administrator", "loan administrator", "mortgage administrator", "mortgage processor", "fund administrator", "transfer agency administrator", "kyc administrator", "onboarding administrator", "back office administrator"]
  },
  {
    id: "customs_entries",
    label: "Customs entries and trade documentation",
    title: ["customs", "import clerk", "export clerk", "import export", "import administrator", "export administrator", "freight clerk", "freight administrator", "freight forwarding", "shipping documentation", "trade compliance administrator", "trade documentation", "brokerage clerk", "declarant"]
  },
  {
    id: "document_control",
    label: "Document control",
    title: ["document control", "document controller", "documentation controller", "documentation specialist", "documentation administrator", "documentation coordinator", "document administrator", "document management administrator", "document specialist", "records management", "quality documentation", "qa documentation", "technical administrator", "site administrator", "project administrator", "batch record"]
  },
  {
    id: "tender_coordination",
    label: "Tender and bid coordination",
    title: ["tender", "tenders", "tendering", "bid coordinator", "bid co ordinator", "bid administrator", "bid writer", "bid manager", "bid executive", "bid specialist", "bid support", "proposal coordinator", "proposals coordinator", "proposal administrator", "proposal writer", "pre qualification", "rfp coordinator", "rfp specialist", "estimating administrator"]
  },
  {
    id: "office_admin",
    label: "Office administration",
    title: ["office administrator", "office admin", "office manager", "office assistant", "office coordinator", "office co ordinator", "administrator", "administrative assistant", "administration assistant", "admin assistant", "administrative officer", "clerical officer", "clerical assistant", "general administrator", "business administrator", "operations administrator", "administrative coordinator", "secretary", "receptionist", "front of house administrator", "hr administrator", "compliance administrator", "facilities administrator", "branch administrator", "service administrator", "team administrator"]
  }
];

/** Titles that contain a role phrase but are not manual office work ("Customs Software Engineer", "Head of Payables"). */
const EXCLUDE = /\b(engineer|engineering|developer|architect|scientist|software|devops|sre|system(?:s)? administrator|database administrator|network administrator|salesforce administrator|it administrator|sysadmin|linux|windows administrator|product manager|product owner|designer|director|vice president|vp|head of|chief|counsel|solicitor|lawyer|surgeon|nurse|consultant sales|account executive|sales executive|business development)\b/;

const FAMILY_PATTERNS = ROLE_FAMILIES.map((family) => ({ family, patterns: family.title.map(phrasePattern) }));

function phrasePattern(phrase: string): RegExp {
  return new RegExp(`(?:^| )${fold(phrase).replace(/ /g, " +")}(?:s|es)?(?: |$)`);
}

export interface CustomFamily {
  id: string;
  label: string;
  patterns: RegExp[];
}

/** A caller-supplied family: each keyword is a title phrase. */
export function customFamily(keywords: readonly string[]): CustomFamily {
  // A keyword with no letters or digits folds to nothing and would match almost any title.
  return { id: "custom", label: "Custom keywords", patterns: keywords.filter((keyword) => fold(keyword).length >= 3).map(phrasePattern) };
}

/** Role family ids whose phrases appear in the title. Senior, technical and sales titles never match. */
export function matchFamilies(title: string, wanted: readonly string[], custom?: CustomFamily): string[] {
  const folded = fold(title);
  if (!folded) return [];
  const hits: string[] = [];
  if (!EXCLUDE.test(folded)) {
    for (const { family, patterns } of FAMILY_PATTERNS) {
      if (wanted.includes(family.id) && patterns.some((p) => p.test(folded))) hits.push(family.id);
    }
  }
  if (custom && custom.patterns.some((p) => p.test(folded))) hits.push(custom.id);
  // "Accounts Payable Administrator" is accounts payable, not general office administration.
  return hits.length > 1 ? hits.filter((id) => id !== "office_admin") : hits;
}

export const FAMILY_IDS = ROLE_FAMILIES.map((f) => f.id) as [string, ...string[]];
