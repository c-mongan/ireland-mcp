import { AsyncLocalStorage } from "node:async_hooks";
import type { SourceInfo } from "./envelope.js";

const CITATION_DOC = "https://github.com/c-mongan/ireland-mcp/blob/main/docs/evidence.md";
export const STALE_WARNING = "Cached evidence was served after a refresh failed. Check the publisher before relying on its currentness.";

export interface Citation {
  source_id: string;
  source: string;
  publisher: string;
  record_id: string | null;
  canonical_url: string;
  kind: "record" | "dataset" | "lookup" | "documentation";
  licence: string | null;
  attribution: string;
  retrieved_at: string | null;
  as_of: string | null;
  version?: string;
  snippet?: string;
  stale?: true;
}

export type CitationInput = Partial<Omit<Citation, "source_id" | "stale">> & {
  stale?: boolean;
  /** The link came from publisher data (a search hit, a fetched document), not from a fixed official URL: keep it only on the source's own site. */
  untrusted_url?: boolean;
};

interface ReadScope { now: () => Date; oldest?: Date; stale?: boolean }
const reads = new AsyncLocalStorage<ReadScope>();

export function withCitationReads<T>(now: () => Date, fn: () => T): T {
  return reads.run({ now }, fn);
}

export function noteCitationRead(retrievedAt: Date, stale = false): void {
  const scope = reads.getStore();
  if (!scope) return;
  if (!scope.oldest || retrievedAt < scope.oldest) scope.oldest = retrievedAt;
  if (stale) scope.stale = true;
}

export const evidenceIsStale = () => reads.getStore()?.stale === true;

/** Oldest read in the current lookup, never the request time for a known cached snapshot. */
export function evidenceTime(cached = false): Date | undefined {
  const scope = reads.getStore();
  return scope?.oldest ?? (cached ? undefined : scope?.now() ?? new Date());
}

// Any query or fragment key that looks like a credential disqualifies the URL as a citation link.
const secretKey = /(?:^|[_.-])(?:api[_-]?key|apikey|key|token|secret|password|passwd|pwd|signature|sig|auth|authorization|credential|credentials|session|sessionid|code)$/i;
const secretName = /^(?:x-api-key|client[_-]?secret|access[_-]?token|id[_-]?token|refresh[_-]?token|subscription[_-]?key|ocp-apim-subscription-key|x-amz-.+)$/i;
const isSecretKey = (key: string) => secretKey.test(key) || secretName.test(key);

export function publicCitationUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    if ([...url.searchParams.keys()].some(isSecretKey)) return undefined;
    // Only a plain anchor (#section-2) is allowed: anything else in a fragment can carry a token.
    if (url.hash && !/^#[A-Za-z0-9_.:-]{1,200}$/.test(url.hash)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

const hostOf = (raw: string): string | undefined => {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
};

/**
 * True when a publisher-supplied link stays on the source's own host (its homepage host or a subdomain of it)
 * or on a host the source declares in `citationHosts`. A shared parent domain such as europa.eu is not enough.
 */
export function onSourceSite(info: SourceInfo, raw: string): boolean {
  const host = hostOf(raw);
  const home = hostOf(info.homepage);
  if (!host || !home) return false;
  return host === home || host.endsWith(`.${home}`) || (info.citationHosts ?? []).some((h) => host === h.toLowerCase().replace(/^www\./, ""));
}

export const normaliseQuote = (text: string): string => text.normalize("NFC").trim().replace(/\s+/gu, " ");

function citationSnippet(text: string | undefined): string | undefined {
  if (!text) return undefined;
  // Avoid splitting a word or returning a huge unbroken token.
  const words = normaliseQuote(text).split(" ").slice(0, 25);
  while (words.join(" ").length > 320) words.pop();
  return words.join(" ") || undefined;
}

function publishedDate(date: string | null | undefined): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(date) || !Number.isFinite(Date.parse(date))) return null;
  const day = date.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day ? date : null;
}

export function makeCitation(info: SourceInfo, url: string, input: CitationInput = {}): Citation {
  const candidate = input.canonical_url ?? url;
  const precise = input.untrusted_url && !onSourceSite(info, candidate) ? undefined : publicCitationUrl(candidate);
  const homepageOnly = precise !== undefined && sameUrl(precise, info.homepage);
  const snippet = precise ? citationSnippet(input.snippet) : undefined;
  return {
    source_id: info.id,
    source: input.source ?? info.name,
    publisher: input.publisher ?? info.publisher ?? info.name,
    record_id: precise ? input.record_id ?? null : null,
    canonical_url: precise ?? publicCitationUrl(info.homepage) ?? CITATION_DOC,
    kind: precise && !homepageOnly ? input.kind ?? "lookup" : "documentation",
    licence: input.licence === undefined ? info.licence : input.licence,
    attribution: input.attribution ?? info.attribution,
    retrieved_at: publishedDate(input.retrieved_at),
    as_of: publishedDate(input.as_of),
    ...(input.version ? { version: input.version } : {}),
    ...(snippet ? { snippet } : {}),
    ...(input.stale ? { stale: true } : {})
  };
}

function sameUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, "") && x.search === y.search;
  } catch {
    return false;
  }
}

/** Time of the oldest upstream read recorded in this lookup, or undefined when nothing was read over HTTP. */
export function recordedReadTime(): Date | undefined {
  return reads.getStore()?.oldest;
}

const size = (value: unknown) => JSON.stringify(value).length;

/** The fields a reader needs to find and credit the evidence, without snippet, version or display extras. */
export function compactCitation(citation: unknown): unknown {
  if (!citation || typeof citation !== "object") return citation;
  const c = citation as Record<string, unknown>;
  const keep = ["source_id", "source", "publisher", "record_id", "canonical_url", "kind", "licence", "attribution", "retrieved_at", "as_of", "stale"];
  return Object.fromEntries(keep.filter((k) => k in c).map((k) => [k, c[k]]));
}

/**
 * Whole citations, in order, that fit in `room` characters. The first is always kept, in compact form if
 * the full entry does not fit, so a result is never left uncited.
 */
export function citationsWithin(citations: readonly unknown[], room: number, options: { keepFirst?: boolean } = {}): { kept: unknown[]; omitted: number } {
  const keepFirst = options.keepFirst ?? true;
  const kept: unknown[] = [];
  let used = 2;
  for (const c of citations) {
    const n = size(c) + 1;
    if (used + n <= room) {
      kept.push(c);
      used += n;
    } else if (kept.length === 0 && keepFirst) {
      const compact = compactCitation(c);
      kept.push(compact);
      used += size(compact) + 1;
    } else {
      break;
    }
  }
  return { kept, omitted: citations.length - kept.length };
}

export function mergeCitations(citations: readonly Citation[]): Citation[] {
  const seen = new Set<string>();
  return citations.filter(citation => {
    const key = JSON.stringify(citation);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const serverInfo: SourceInfo = { id: "ireland-mcp", name: "Ireland MCP", licence: "MIT (server documentation)", attribution: "Ireland MCP contributor documentation.", homepage: CITATION_DOC };
export function documentationCitation(now: Date, url = CITATION_DOC): Citation {
  return makeCitation(serverInfo, url, { kind: "documentation", retrieved_at: now.toISOString() });
}
