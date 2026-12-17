import type { z } from "zod";
import type { TieredCache, CacheResult, Validator } from "./cache.js";
import type { SourceCard } from "./cards.js";
import type { CitationInput } from "./citations.js";
import type { Envelope, SourceInfo } from "./envelope.js";
import type { HttpClient, HttpOptions } from "./http.js";

export interface CachedJsonOptions<T> extends HttpOptions {
  cacheKey?: string;
  /** Runs before caching: throw a ToolError for an invalid value, or return NO_STORE to return it uncached. */
  validate?: Validator<T>;
}

export interface CachedTextOptions extends HttpOptions {
  cacheKey?: string;
  /** Runs before caching; throw a ToolError for soft-error pages served with HTTP 200 so they are never cached. */
  validate?: Validator<string>;
}

export interface ToolContext {
  http: HttpClient;
  cache: TieredCache;
  env: Record<string, string | undefined>;
  now: () => Date;
  /**
   * Fetches JSON through the cache with stale fallback. `validate` runs before caching and
   * should throw a ToolError for error bodies sent with HTTP 200, so they are never cached.
   */
  cachedJson<T>(url: string, ttlMs: number, options?: CachedJsonOptions<T>): Promise<CacheResult<T>>;
  /** Fetches text through the cache with stale fallback. `validate` runs before caching, as for cachedJson. */
  cachedText(url: string, ttlMs: number, options?: CachedTextOptions): Promise<CacheResult<string>>;
}

export interface ToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  /**
   * When true the handler result is returned verbatim instead of as an evidence envelope.
   * Used only by the ChatGPT search/fetch contract tools.
   */
  raw?: boolean;
  /** Also listed as a top-level tool in the default lean surface. Keep pinned tools small (<300 tokens). */
  pinned?: boolean;
  /** Example arguments shown by ireland_describe. Derived from the schema when omitted. */
  example?: Record<string, unknown>;
  /** Marks the result as a table that ireland_query can load in full by reference (a table handle). */
  table?: TableSpec;
  handler(args: z.infer<z.ZodObject<Shape>>, ctx: ToolContext): Promise<Envelope | unknown>;
}

/** One fully loaded table: every row plus the evidence of where it came from. */
export interface TableLoad {
  rows: unknown[];
  /** Provenance of the load (source, licence, attribution, retrieval time, cache state). */
  envelope: Envelope;
  /** Every upstream URL read; the envelope url is the first. */
  urls: string[];
  /** Upstream pages read. */
  pages: number;
}

/**
 * How ireland_query reads a table-capable operation in full. By default the handler is paged with
 * `limit: pageSize` and, when the schema has one, `offset` until the envelope is no longer truncated.
 */
export interface TableSpec {
  /** Dotted path inside `data` to the array of row objects, e.g. "rows" or "children.items". */
  rows: string;
  /** Dotted path inside `data` to the total row count, checked before paging further. */
  total?: string;
  /** Rows per handler call (default 500, the shared MAX_LIMIT). */
  pageSize?: number;
  /** Loads every row directly instead of paging the handler (CSO JSON-stat, ArcGIS layers). */
  load?(args: Record<string, unknown>, ctx: ToolContext, maxRows: number): Promise<TableLoad>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any>;

export function defineTool<Shape extends z.ZodRawShape>(tool: ToolDefinition<Shape>): AnyTool {
  return tool as AnyTool;
}

export interface SearchHit {
  /** "<source>:<key>" */
  id: string;
  title: string;
  url: string;
  /** Citation link built by the adapter from a validated id; kept out of the search text. */
  citation_url?: string;
}

export interface FetchedDocument {
  id: string;
  title: string;
  text: string;
  url: string;
  metadata: Record<string, unknown>;
  /** Citation details for the gateway, kept out of the ChatGPT-shaped document text. */
  citation?: CitationInput;
}

/** Catalogue domains, in display order. */
export const DOMAINS = ["stats", "transport", "environment", "energy", "economy", "law/politics", "places/property"] as const;
export type Domain = (typeof DOMAINS)[number];

export interface SourceModule {
  info: SourceInfo;
  /** One-line description used by list_sources and ireland_catalogue. */
  summary: string;
  /** Catalogue group for ireland_catalogue. Every registered source must set one. */
  domain?: Domain;
  /** What the source covers (time span, geography, freshness). Shown in the ireland://sources/{id} resource. */
  coverage?: string;
  /**
   * Dataset card: topics, geography levels, time coverage, cadence, dimensions, join keys, freshness, auth and
   * example questions, with optional per-operation overrides. Every registered module must have one (cards.test.ts).
   */
  card?: SourceCard;
  /** Each tool is also an ireland_call operation of this source, keyed by its tool name. */
  tools: AnyTool[];
  /** Participates in the cross-source `search` tool. */
  search?(query: string, limit: number, ctx: ToolContext): Promise<SearchHit[]>;
  /** Resolves the key part of a "<source>:<key>" id for the `fetch` tool. */
  fetchById?(key: string, ctx: ToolContext): Promise<FetchedDocument>;
}
