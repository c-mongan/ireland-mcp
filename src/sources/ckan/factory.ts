import { z } from "zod";
import { corkResource, parkingPage } from "./cork.js";
import { HOUR } from "../../gateway/context.js";
import { bound, envelope, MAX_LIMIT, type SourceInfo } from "../../gateway/envelope.js";
import { NO_STORE } from "../../gateway/cache.js";
import { ToolError } from "../../gateway/errors.js";
import type { SourceCard } from "../../gateway/cards.js";
import { defineTool, type Domain, type SourceModule, type ToolContext } from "../../gateway/module.js";

/** Minimal CKAN 2.x action API client shared by data.gov.ie and Smart Dublin. */
export interface CkanConfig {
  info: SourceInfo;
  /** Tool-name prefix, e.g. "datagov". */
  prefix: string;
  /** Portal display name used in descriptions. */
  portal: string;
  /** Site root, e.g. https://data.gov.ie */
  site: string;
  summary: string;
  domain: Domain;
  coverage: string;
  card?: SourceCard;
  ttlMs?: number;
  /** Portal-specific examples for tool descriptions; defaults suit data.gov.ie. */
  examples?: { query: string; organization: string; dataset: string };
}

const DEFAULT_EXAMPLES = { query: "'bike counts' or 'air quality'", organization: "dublin-city-council", dataset: "moby-bikes" };

interface CkanEnvelope<T> {
  success: boolean;
  result?: T;
  error?: { message?: string; __type?: string };
}

export interface CkanPackage {
  id: string;
  name: string;
  title: string;
  notes?: string | null;
  license_title?: string | null;
  license_url?: string | null;
  metadata_modified?: string;
  organization?: { name: string; title: string } | null;
  resources?: CkanResource[];
  tags?: Array<{ name: string }>;
}

interface CkanResource {
  id: string;
  name?: string | null;
  format?: string | null;
  url?: string | null;
  datastore_active?: boolean;
  description?: string | null;
  last_modified?: string | null;
}

interface DatastoreResult {
  resource_id?: string;
  total?: number;
  total_was_estimated?: boolean;
  fields?: Array<{ id: string; type: string }>;
  records?: Array<Record<string, unknown>>;
}

const DATASET_ID = /^[a-z0-9][a-z0-9_-]{1,99}$/;
const RESOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function malformedCkan(portal: string): never {
  throw new ToolError("UPSTREAM_DOWN", `${portal} returned a malformed CKAN response.`, { retryable: false });
}

function unwrap<T>(body: CkanEnvelope<T>, portal: string): T {
  if (body === null || typeof body !== "object" || Array.isArray(body) || typeof body.success !== "boolean") {
    malformedCkan(portal);
  }
  if (body.success) {
    if (body.result === undefined || body.result === null) malformedCkan(portal);
    return body.result;
  }
  const message = body.error?.message ?? "unknown error";
  if (body.error?.__type?.includes("Not Found")) throw new ToolError("NOT_FOUND", `${portal}: ${message}`);
  throw new ToolError("BAD_ARGS", `${portal} rejected the request: ${message}`.slice(0, 300));
}

function malformedDatastore(portal: string): never {
  throw new ToolError("UPSTREAM_DOWN", `${portal} returned a malformed datastore response.`, { retryable: false });
}

/** CKAN booleans sometimes arrive as strings; "true"/"false" in any case count, anything else is unknown. */
function flag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return undefined;
}

function unwrapDatastore(body: CkanEnvelope<DatastoreResult>, portal: string, offset: number): DatastoreResult & { records: Array<Record<string, unknown>> } {
  const value = unwrap(body, portal);
  if (value === null || typeof value !== "object" || Array.isArray(value)) malformedDatastore(portal);
  if (value.total !== undefined && (!Number.isSafeInteger(value.total) || value.total < 0)) {
    malformedDatastore(portal);
  }
  if (value.fields !== undefined && (!Array.isArray(value.fields)
    || value.fields.some((field) => !field || typeof field.id !== "string" || typeof field.type !== "string"))) {
    malformedDatastore(portal);
  }
  if (!Array.isArray(value.records)
    || value.records.some((record) => record === null || typeof record !== "object" || Array.isArray(record))) {
    malformedDatastore(portal);
  }
  // An exact total bounds the page both ways. An estimated total (total_was_estimated, e.g. from stale
  // planner statistics) bounds nothing: any page is accepted, and the caller never caches an empty one.
  const estimated = flag(value.total_was_estimated) === true;
  if (value.total !== undefined && !estimated
    && ((value.records.length > 0 && offset + value.records.length > value.total)
      || (offset < value.total && value.records.length === 0))) {
    malformedDatastore(portal);
  }
  return { ...value, total_was_estimated: estimated, records: value.records };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const optionalString = (value: unknown) => (typeof value === "string" ? value : null);

function sanitiseResource(resource: unknown): CkanResource | undefined {
  if (!isRecord(resource) || typeof resource.id !== "string" || !resource.id) return undefined;
  const active = flag(resource.datastore_active);
  return {
    id: resource.id,
    name: optionalString(resource.name),
    format: optionalString(resource.format),
    url: optionalString(resource.url),
    description: optionalString(resource.description),
    last_modified: optionalString(resource.last_modified),
    ...(active === undefined ? {} : { datastore_active: active })
  };
}

/**
 * A package needs a usable id and URL name. Optional fields of the wrong type are dropped (null) and
 * unusable resources or tags are skipped, but a resource list that is not an array, or in which no
 * resource is usable, makes the package malformed rather than a dataset with no resources.
 */
function unwrapPackage(body: CkanEnvelope<CkanPackage>, portal: string): CkanPackage {
  const value: unknown = unwrap(body, portal);
  if (!isRecord(value) || typeof value.id !== "string" || !value.id || typeof value.name !== "string" || !value.name) {
    malformedCkan(portal);
  }
  const orgName = isRecord(value.organization) ? optionalString(value.organization.name) ?? "" : "";
  const orgTitle = isRecord(value.organization) ? optionalString(value.organization.title) || orgName : "";
  const title = optionalString(value.title);
  // Drop individual bad resources, but a non-array list, or one where nothing survives, is malformed
  // and must not be cached as a dataset with no resources.
  if (value.resources !== undefined && !Array.isArray(value.resources)) malformedCkan(portal);
  const resources = Array.isArray(value.resources) ? value.resources.map(sanitiseResource).filter((r): r is CkanResource => r !== undefined) : [];
  if (Array.isArray(value.resources) && value.resources.length > 0 && resources.length === 0) malformedCkan(portal);
  return {
    id: value.id,
    name: value.name,
    // Some live data.gov.ie datasets have an empty title; label them by their URL name.
    title: title?.trim() || value.name,
    notes: optionalString(value.notes),
    license_title: optionalString(value.license_title),
    license_url: optionalString(value.license_url),
    metadata_modified: optionalString(value.metadata_modified) ?? undefined,
    organization: orgTitle ? { name: orgName, title: orgTitle } : null,
    resources,
    tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is { name: string } => isRecord(tag) && typeof tag.name === "string") : []
  };
}

function unwrapPackageSearch(body: CkanEnvelope<{ count: number; results: CkanPackage[] }>, portal: string, rows?: number): { count: number; results: CkanPackage[]; skipped?: number } {
  const value = unwrap(body, portal);
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || !Number.isSafeInteger(value.count) || value.count < 0
    || !Array.isArray(value.results) || value.results.length > value.count
    || (rows !== undefined && rows > 0 && value.count > 0 && value.results.length === 0)) {
    malformedCkan(portal);
  }
  // Skip an individual malformed dataset rather than failing the whole search; the envelope itself must be sound.
  const results: CkanPackage[] = [];
  for (const entry of value.results) {
    try {
      results.push(unwrapPackage({ success: true, result: entry }, portal));
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
    }
  }
  // A page where nothing survives is not an empty result and must not be cached as one.
  if (value.results.length > 0 && results.length === 0) malformedCkan(portal);
  return { ...value, results, ...(results.length < value.results.length ? { skipped: value.results.length - results.length } : {}) };
}

function clip(text: string | null | undefined, max: number): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// Only the two known catalogue publishers can supply rows. The metadata URL is
// used solely to select a constant site, never as the request target.
function trustedPublisher(id: string, body: CkanEnvelope<CkanResource>): SourceInfo | undefined {
  const row = unwrap(body, "data.gov.ie");
  if (row.id !== id || flag(row.datastore_active) !== true || typeof row.url !== "string" || !URL.canParse(row.url)) return undefined;
  const url = new URL(row.url);
  if (url.protocol !== "https:" || url.username || url.password) return undefined;
  const licence = "Per dataset. Check the publisher's licence on data.gov.ie.";
  if (url.origin === "https://data.corkcity.ie") return {
    id: "data-gov-ie", name: "Cork City Council", homepage: "https://data.corkcity.ie", licence,
    attribution: "Data from Cork City Council via data.gov.ie."
  };
  if (url.origin === "https://data.smartdublin.ie") return {
    id: "data-gov-ie", name: "Smart Dublin", homepage: "https://data.smartdublin.ie", licence,
    attribution: "Data from Smart Dublin and the Dublin local authorities via data.gov.ie."
  };
  return undefined;
}

async function publisherFor(ctx: ToolContext, id: string): Promise<SourceInfo | undefined> {
  const { value, stale } = await ctx.cachedJson<CkanEnvelope<CkanResource>>(
    `https://data.gov.ie/api/3/action/resource_show?id=${id}`, HOUR,
    { label: "data.gov.ie", retries: 0, validate: body => trustedPublisher(id, body) ? undefined : NO_STORE }
  );
  return stale ? undefined : trustedPublisher(id, value);
}

export function createCkanModule(config: CkanConfig): SourceModule {
  const { info, prefix, portal, site } = config;
  const api = `${site}/api/3/action`;
  const ttl = config.ttlMs ?? HOUR;
  const datasetUrl = (name: string) => `${site}/dataset/${name}`;
  const ex = config.examples ?? DEFAULT_EXAMPLES;

  const summarise = (p: CkanPackage) => ({
    id: p.name,
    title: p.title,
    publisher: p.organization?.title ?? null,
    licence: p.license_title ?? null,
    modified: p.metadata_modified ?? null,
    formats: [...new Set((p.resources ?? []).map((r) => (r.format ?? "").toUpperCase()).filter(Boolean))],
    description: clip(p.notes, 280),
    url: datasetUrl(p.name)
  });

  async function packageSearch(ctx: ToolContext, params: Record<string, string>) {
    const url = `${api}/package_search?${new URLSearchParams(params).toString()}`;
    const rows = params.rows === undefined ? undefined : Number(params.rows);
    const result = await ctx.cachedJson<CkanEnvelope<{ count: number; results: CkanPackage[] }>>(url, ttl, {
      label: portal,
      validate: (body) => { unwrapPackageSearch(body, portal, rows); }
    });
    return { url, value: unwrapPackageSearch(result.value, portal, rows), cached: result.cached, stale: result.stale };
  }

  async function packageShow(ctx: ToolContext, id: string) {
    if (!DATASET_ID.test(id)) throw new ToolError("BAD_ARGS", `Dataset id must be the dataset's URL name, e.g. '${ex.dataset}'.`);
    const url = `${api}/package_show?id=${encodeURIComponent(id)}`;
    const result = await ctx.cachedJson<CkanEnvelope<CkanPackage>>(url, ttl, {
      label: portal,
      validate: (body) => { unwrapPackage(body, portal); }
    });
    return { url, value: unwrapPackage(result.value, portal), cached: result.cached, stale: result.stale };
  }

  const searchTool = defineTool({
    name: `${prefix}_search_datasets`,
    title: `Search ${portal} datasets`,
    description: `Search ${portal} open-data catalogue (CKAN) by keywords; optionally filter by publisher organisation slug or file format.`,
    inputSchema: {
      query: z.string().min(1).max(200).describe(`Keywords, e.g. ${ex.query}.`),
      organization: z.string().regex(/^[a-z0-9_-]+$/).max(100).optional().describe(`Publisher slug, e.g. '${ex.organization}'.`),
      format: z.string().regex(/^[A-Za-z0-9.+-]+$/).max(20).optional().describe("Resource format, e.g. CSV, GeoJSON, API."),
      limit: z.number().int().min(1).max(MAX_LIMIT).default(20)
    },
    handler: async ({ query, organization, format, limit }, ctx) => {
      const fq = [organization ? `organization:${organization}` : "", format ? `res_format:"${format}"` : ""].filter(Boolean).join(" AND ");
      const result = await packageSearch(ctx, { q: query, rows: String(Math.min(limit, 1000)), ...(fq ? { fq } : {}) });
      const { items, truncated } = bound(result.value.results.map(summarise), limit);
      // total is the portal's own count; skipped malformed datasets are reported separately.
      const skipped = result.value.skipped ?? 0;
      return envelope(info, {
        data: { total: result.value.count, datasets: items, ...(skipped ? { skipped_malformed: skipped } : {}) },
        url: `${site}/dataset?q=${encodeURIComponent(query)}`,
        cached: result.cached,
        stale: result.stale,
        truncated: truncated || result.value.count > items.length + skipped
      });
    }
  });

  const getTool = defineTool({
    name: `${prefix}_get_dataset`,
    title: `Get a ${portal} dataset`,
    description: `Get one ${portal} dataset's description, licence and downloadable resources. Resources with datastore=true can be queried with ${prefix}_query_datastore.`,
    inputSchema: { id: z.string().min(2).max(100).describe(`Dataset URL name from search, e.g. '${ex.dataset}'.`) },
    handler: async ({ id }, ctx) => {
      const result = await packageShow(ctx, id);
      const p = result.value;
      return envelope(info, {
        data: {
          ...summarise(p),
          description: clip(p.notes, 2000),
          licence_url: p.license_url ?? null,
          tags: (p.tags ?? []).map((t) => t.name),
          resources: (p.resources ?? []).map((r) => ({
            id: r.id,
            name: r.name ?? null,
            format: r.format ?? null,
            url: r.url ?? null,
            datastore: Boolean(r.datastore_active),
            last_modified: r.last_modified ?? null
          }))
        },
        url: datasetUrl(p.name),
        cached: result.cached,
        stale: result.stale
      });
    }
  });

  const datastoreTool = defineTool({
    name: `${prefix}_query_datastore`,
    example: { resource_id: "330d9b75-0e85-4c95-b948-58b86acaa577", limit: 5 },
    title: `Query a ${portal} table`,
    description: `Read rows from a ${portal} resource that has a CKAN datastore (datastore=true in ${prefix}_get_dataset). Supports full-text 'q' and exact-match column filters.`,
    inputSchema: {
      resource_id: z.string().regex(RESOURCE_ID).describe("Resource UUID from the dataset's resources."),
      q: z.string().max(200).optional().describe("Full-text search across the table."),
      filters: z.record(z.string().max(100), z.union([z.string().max(200), z.number(), z.boolean()])).optional().describe("Exact-match filters, e.g. {\"Year\": 2025}."),
      offset: z.number().int().min(0).max(1_000_000).default(0),
      limit: z.number().int().min(1).max(MAX_LIMIT).default(50)
    },
    handler: async ({ resource_id: rawId, q, filters, offset, limit }, ctx) => {
      const resource_id = info.id === "data-gov-ie" ? rawId.toLowerCase() : rawId;
      const cork = corkResource(info.id, resource_id);
      const params = new URLSearchParams({ resource_id: cork ?? resource_id, limit: String(limit), offset: String(offset) });
      if (q) params.set("q", q);
      if (filters && Object.keys(filters).length) params.set("filters", JSON.stringify(filters));
      if (cork) {
        return parkingPage<CkanEnvelope<DatastoreResult>>(ctx, cork, params, offset, limit,
          (body) => unwrapDatastore(body, "Cork City Council", offset));
      }
      async function readPage(source: SourceInfo, external: boolean) {
        const label = external ? source.name : portal;
        const endpoint = external ? `${source.homepage}/api/3/action` : api;
        const url = `${endpoint}/datastore_search?${params}`;
        const result = await ctx.cachedJson<CkanEnvelope<DatastoreResult>>(url, ttl, {
          label,
          ...(external ? { retries: 0 } : {}),
          validate: (body) => {
            const page = unwrapDatastore(body, label, offset);
            if (external && page.resource_id !== resource_id) malformedDatastore(label);
            return page.total_was_estimated && page.records.length === 0 ? NO_STORE : undefined;
          }
        });
        return { source, url, result, value: unwrapDatastore(result.value, label, offset) };
      }
      const { source, url, result, value } = await readPage(info, false).catch(async (error: unknown) => {
        if (info.id !== "data-gov-ie" || !(error instanceof ToolError) || error.code !== "NOT_FOUND") throw error;
        const publisher = await publisherFor(ctx, resource_id).catch(() => undefined);
        if (!publisher) throw error;
        return readPage(publisher, true);
      });
      const records = value.records;
      return envelope(source, {
        data: {
          total: value.total ?? null,
          ...(value.total_was_estimated === true ? { total_is_estimate: true } : {}),
          fields: (value.fields ?? []).filter((f) => f.id !== "_id").map((f) => ({ name: f.id, type: f.type })),
          records
        },
        url,
        cached: result.cached,
        stale: result.stale,
        // An estimated total cannot bound the page, so only a full page signals more rows.
        truncated: value.total_was_estimated === true ? records.length >= limit : (value.total ?? 0) > offset + records.length
      });
    }
  });

  return {
    info,
    summary: config.summary,
    domain: config.domain,
    coverage: config.coverage,
    ...(config.card ? { card: config.card } : {}),
    tools: [searchTool, getTool, datastoreTool],
    async search(query, max, ctx) {
      const result = await packageSearch(ctx, { q: query, rows: String(max) });
      return result.value.results.map((p) => ({ id: `${info.id}:${p.name}`, title: `${p.title} (${portal})`, url: datasetUrl(p.name) }));
    },
    async fetchById(key, ctx) {
      const { value: p } = await packageShow(ctx, key);
      const text = [
        p.title,
        p.organization?.title ? `Publisher: ${p.organization.title}` : "",
        p.license_title ? `Licence: ${p.license_title}` : "",
        p.metadata_modified ? `Modified: ${p.metadata_modified}` : "",
        "",
        clip(p.notes, 4000),
        "",
        "Resources:",
        ...(p.resources ?? []).map((r) => `- ${r.name ?? r.id} [${r.format ?? "?"}]${r.datastore_active ? " (queryable)" : ""}: ${r.url ?? ""}`)
      ]
        .filter((line, i, all) => line !== "" || all[i - 1] !== "")
        .join("\n");
      return {
        id: `${info.id}:${p.name}`,
        title: p.title,
        text,
        url: datasetUrl(p.name),
        metadata: { source: info.id, publisher: p.organization?.title ?? null, licence: p.license_title ?? null, modified: p.metadata_modified ?? null }
      };
    }
  };
}
