import { z } from "zod";
import { documentationCitation, evidenceIsStale, evidenceTime, makeCitation, recordedReadTime, mergeCitations, STALE_WARNING, withCitationReads, type Citation } from "../gateway/citations.js";
import { DEFAULT_LIMIT, envelope, type Envelope, type SourceInfo } from "../gateway/envelope.js";
import { ToolError, toToolError } from "../gateway/errors.js";
import { fetchServiceLink, serviceLinksFor } from "../gateway/serviceLinks.js";
import { reportSearchOutcomes, type SearchOutcome } from "../gateway/telemetry.js";
import { defineTool, type AnyTool, type SearchHit, type SourceModule, type ToolContext } from "../gateway/module.js";
import { boundariesAt, geohiveInfo, locatePlace } from "../sources/geohive/index.js";
import { activeWarnings, forecastAt, metInfo, nearestStation, WARNINGS_URL } from "../sources/met-eireann/index.js";
import { findPlace } from "./places.js";
import { codesForEd, crosswalkInfo, resolvePlaceTool } from "./resolvePlace.js";

export const crossInfo: SourceInfo = {
  id: "cross",
  name: "Ireland MCP (combined sources)",
  licence: "Per section; see `sources` in data",
  attribution: "Combined from the public sources listed in `data.sources`; cite each one you use.",
  homepage: "https://github.com/c-mongan/ireland-mcp"
};

/** One slow source must not hold up the combined search; its result still warms the cache for next time. */
export const SEARCH_TIMEOUT_MS = 5_000;

/** Marks the combined search's own deadline, so it is not confused with an upstream timeout. */
class SearchDeadline extends ToolError {}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SearchDeadline("UPSTREAM_DOWN", `${label} timed out.`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

const outcomeOf = (r: PromiseSettledResult<unknown>): SearchOutcome =>
  r.status === "fulfilled" ? "ok" : r.reason instanceof SearchDeadline ? "timeout" : "failed";

/** Round-robin merge so every source gets a fair share of the top results. */
export function interleave<T>(lists: T[][], limit: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i += 1) {
    for (const l of lists) if (i < l.length && out.length < limit) out.push(l[i]!);
  }
  return out;
}

const cite = (info: SourceInfo, url: string) => ({ source: info.name, url, licence: info.licence, attribution: info.attribution });
const dataCitation = (info: SourceInfo, url: string, cached: boolean, stale: boolean, as_of?: string | null) =>
  makeCitation(info, url, { retrieved_at: evidenceTime(cached)?.toISOString() ?? null, stale, as_of });
const serviceCitation = (link: { url: string; id: string; publisher: string }) =>
  makeCitation({ id: "official-service", name: link.publisher, licence: "", attribution: link.publisher, homepage: link.url }, link.url,
    { record_id: link.id, licence: null, kind: "documentation" });
const metadataText = (value: unknown) => typeof value === "string" && value ? value : undefined;
const short = (value: string, max = 120) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function settledSection<T>(r: PromiseSettledResult<T>): T | { error: { code: string; message: string } } {
  if (r.status === "fulfilled") return r.value;
  const e = toToolError(r.reason);
  return { error: { code: e.code, message: e.message } };
}

export function crossSourceTools(modules: SourceModule[]): AnyTool[] {
  const searchable = modules.filter((m) => m.search);
  const fetchable = modules.filter((m) => m.fetchById);
  const byId = new Map(modules.map((m) => [m.info.id, m]));

  const search = defineTool({
    name: "search",
    title: "Search Irish public data",
    description: `Search across ${searchable.map((m) => m.info.name).join(", ")}. Food alerts and water outages return official links only. Pass result ids to fetch.`,
    raw: true,
    inputSchema: { query: z.string().min(1).max(200).describe("What to look for, e.g. 'population by county' or 'housing bill 2024'.") },
    handler: async ({ query }, ctx) => {
      // Do not forward location or product details to unrelated search providers.
      const links = serviceLinksFor(query);
      if (links.length) return { results: links.map(({ id, task, url }) => ({ id, title: `${task} (link only)`, url })), citations: links.map(serviceCitation) };
      if (!searchable.length) {
        throw new ToolError("NOT_FOUND", "No searchable sources are enabled on this server.", { hint: "Call list_sources to see which sources are available." });
      }
      const settled = await Promise.allSettled(
        searchable.map((m) => withTimeout(m.search!(query, DEFAULT_LIMIT / 5, ctx), SEARCH_TIMEOUT_MS, m.info.name))
      );
      const outcomes = Object.fromEntries(searchable.map((m, i) => [m.info.id, outcomeOf(settled[i]!)]));
      reportSearchOutcomes(outcomes);
      if (settled.every((s) => s.status === "rejected")) {
        throw new ToolError("UPSTREAM_DOWN", `Every search source failed or timed out: ${searchable.map((m) => m.info.name).join(", ")}.`, {
          hint: "Try again in a minute, or use ireland_catalogue to call one source's own search operation."
        });
      }
      const lists = settled.map((s) => (s.status === "fulfilled" ? s.value : ([] as SearchHit[])));
      // ChatGPT's search contract is exactly { results }; slow or failed sources are omitted here and reported in telemetry.
      const hits = interleave(lists, 20);
      const results = hits.map(({ citation_url: _citationUrl, ...hit }) => hit);
      // A search hit points to a record; it does not prove that the record was retrieved.
      const citations = hits.flatMap(hit => {
        const source = byId.get(hit.id.split(":", 1)[0]!);
        if (!source) return [];
        return [hit.citation_url
          ? makeCitation(source.info, hit.citation_url, { record_id: hit.id, kind: "lookup" })
          : makeCitation(source.info, hit.url, { record_id: hit.id, kind: "lookup", untrusted_url: true })];
      });
      return {
        results,
        citations: citations.length ? citations : [documentationCitation(ctx.now())],
        ...(evidenceIsStale() ? { freshness_warning: STALE_WARNING } : {})
      };
    }
  });

  const fetchTool = defineTool({
    name: "fetch",
    title: "Fetch a document by id",
    description: "Fetch a search result by id, e.g. 'cso:F1001' or 'legislation:2018/7/s2'. Official service links return handoff guidance, not publisher content.",
    raw: true,
    inputSchema: { id: z.string().min(3).max(200).describe("Id from search, '<source>:<key>'.") },
    handler: async ({ id }, ctx) => {
      if (id.startsWith("official-service:")) {
        const doc = fetchServiceLink(id);
        return { ...doc, citations: [serviceCitation({ ...doc, publisher: doc.metadata.publisher })] };
      }
      const at = id.indexOf(":");
      const module = at > 0 ? byId.get(id.slice(0, at)) : undefined;
      if (!module?.fetchById) {
        throw new ToolError("NOT_FOUND", `No source can fetch "${id}".`, {
          hint: `Ids look like '<source>:<key>'. Fetchable sources: ${fetchable.map((m) => m.info.id).join(", ")}.`
        });
      }
      const key = id.slice(at + 1);
      if (!key.trim()) throw new ToolError("BAD_ARGS", `"${id}" has no key after the source prefix.`, { hint: "Ids look like '<source>:<key>', e.g. 'cso:F1001'." });
      const { citation: hint = {}, ...doc } = await module.fetchById(key, ctx);
      const metadata = doc.metadata ?? {};
      const stale = hint.stale === true || metadata.stale === true || evidenceIsStale();
      // A fetch can read a packaged snapshot rather than the publisher: without a recorded read, the retrieval time is unknown.
      const retrieved = hint.retrieved_at ?? metadataText(metadata.retrieved_at) ?? metadataText(metadata.source_fetched_at) ?? recordedReadTime()?.toISOString() ?? null;
      const citation = makeCitation(module.info, doc.url, {
        kind: "record",
        publisher: metadataText(metadata.publisher),
        licence: metadata.licence === null ? null : metadataText(metadata.licence),
        attribution: metadataText(metadata.attribution),
        as_of: metadataText(metadata.as_of),
        ...hint,
        record_id: hint.record_id ?? doc.id,
        retrieved_at: retrieved,
        stale,
        untrusted_url: hint.canonical_url === undefined
      });
      // Every fetched document must be citable. A document-level value wins, including an explicit null
      // (e.g. a CKAN dataset with no stated licence), so the source-wide default never overstates it.
      return {
        ...doc,
        citations: [citation],
        ...(stale ? { freshness_warning: STALE_WARNING } : {}),
        metadata: { licence: module.info.licence, attribution: module.info.attribution, ...metadata }
      };
    }
  });

  const listSources = defineTool({
    name: "list_sources",
    title: "List data sources",
    description: "List every Irish public data source on this server, with its licence, attribution and tool names.",
    inputSchema: {},
    handler: async () =>
      envelope(crossInfo, {
        data: {
          sources: modules.map((m) => ({
            id: m.info.id,
            name: short(m.info.name, 70),
            licence: short(m.info.licence, 70),
            attribution: short(m.info.attribution, 70),
            tools: m.tools.map((t) => t.name),
            searchable: Boolean(m.search)
          }))
        },
        url: crossInfo.homepage,
        cached: true
      })
  });

  type Section = Envelope<Record<string, unknown>>;
  const runSourceTool = (source: string, tool: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Section> => {
    const t = byId.get(source)?.tools.find((x) => x.name === tool);
    return t ? withCitationReads(ctx.now, () => t.handler(args, ctx) as Promise<Section>) : Promise.reject(new ToolError("NOT_FOUND", `${source} is not enabled.`));
  };
  const MONUMENT_RADIUS_M = 500;
  const NEARBY_ITEMS = 5;

  async function nearbyData(ctx: ToolContext, lat: number, lon: number, hours: number) {
    const station = nearestStation(lat, lon);
    const [bounds, forecast] = await Promise.allSettled([
      withCitationReads(ctx.now, async () => {
        const found = await boundariesAt(ctx, lat, lon);
        return { ...found, citation: dataCitation(geohiveInfo, geohiveInfo.homepage, found.cached, found.stale) };
      }),
      withCitationReads(ctx.now, async () => {
        const found = await forecastAt(ctx, lat, lon, hours);
        return { ...found, citation: dataCitation(metInfo, found.url, found.cached, found.stale, found.model_run) };
      })
    ]);
    const b = bounds.status === "fulfilled" ? bounds.value.boundaries : undefined;
    const edId = (b?.electoral_division as { ed_id?: string } | null | undefined)?.ed_id;
    const la = (b?.local_authority as { name?: string } | null | undefined)?.name;
    const codes = codesForEd(edId, la) ?? null;
    const citations: Citation[] = [
      ...(bounds.status === "fulfilled" ? [bounds.value.citation] : []),
      ...(codes ? [makeCitation(crosswalkInfo, crosswalkInfo.homepage, { kind: "dataset", record_id: edId, as_of: codes.as_of })] : []),
      ...(forecast.status === "fulfilled" ? [forecast.value.citation] : [])
    ];
    return {
      citations,
      boundaries: bounds.status === "fulfilled" ? bounds.value.boundaries : settledSection(bounds),
      codes,
      nearest_met_station: station,
      forecast: forecast.status === "fulfilled" ? { model_run: forecast.value.model_run, hours: forecast.value.items } : settledSection(forecast),
      stale: [bounds, forecast].some((s) => s.status === "fulfilled" && s.value.stale),
      cached: [bounds, forecast].every((s) => s.status === "fulfilled" && s.value.cached),
      forecastUrl: forecast.status === "fulfilled" ? forecast.value.url : null
    };
  }

  /** Monuments and protected sites for nearby; compact, and each section fails on its own. */
  async function placeLayers(ctx: ToolContext, lat: number, lon: number) {
    const [smr, npws] = await Promise.allSettled([
      runSourceTool("heritage", "heritage_monuments_near", { lat, lon, radius_m: MONUMENT_RADIUS_M, limit: NEARBY_ITEMS }, ctx),
      runSourceTool("environment-sites", "protected_sites_at", { lat, lon, limit: NEARBY_ITEMS }, ctx)
    ]);
    const sources = [
      ...(smr.status === "fulfilled" ? [cite(byId.get("heritage")!.info, smr.value.url)] : []),
      ...(npws.status === "fulfilled" ? [cite(byId.get("environment-sites")!.info, npws.value.url)] : [])
    ];
    return {
      monuments:
        smr.status === "fulfilled"
          ? { radius_m: MONUMENT_RADIUS_M, count: smr.value.data.count, items: smr.value.data.monuments }
          : settledSection(smr),
      protected_sites: npws.status === "fulfilled" ? { count: npws.value.data.count, items: npws.value.data.sites } : settledSection(npws),
      sources,
      citations: [smr, npws].flatMap(result => result.status === "fulfilled" ? result.value.citations : []),
      cached: [smr, npws].every((section) => section.status === "fulfilled" && section.value.cached),
      stale: [smr, npws].some((section) => section.status === "fulfilled" && section.value.stale)
    };
  }

  const nearby = defineTool({
    name: "nearby",
    pinned: true,
    title: "What is at this location",
    description:
      "For a WGS84 point in Ireland: county, local authority, LEA, constituency, electoral division, small area and settlement (GeoHive) with crosswalk codes, the nearest Met Éireann station and forecast, recorded monuments within 500 m (SMR) and NPWS protected sites at the point. Not live observations, river levels, buoys, bikes or populations: use ireland_call for those.",
    inputSchema: {
      lat: z.number().min(-90).max(90).describe("Latitude, e.g. 53.3498."),
      lon: z.number().min(-180).max(180).describe("Longitude, e.g. -6.2603."),
      hours: z.number().int().min(1).max(48).default(6).describe("Forecast hours to include.")
    },
    handler: async ({ lat, lon, hours }, ctx) => {
      const [d, layers] = await Promise.all([nearbyData(ctx, lat, lon, hours), placeLayers(ctx, lat, lon)]);
      return envelope(crossInfo, {
        data: {
          lat,
          lon,
          boundaries: d.boundaries,
          codes: d.codes,
          nearest_met_station: d.nearest_met_station,
          forecast: d.forecast,
          monuments: layers.monuments,
          protected_sites: layers.protected_sites,
          sources: [cite(geohiveInfo, "https://www.geohive.ie/"), ...(d.codes ? [cite(crosswalkInfo, crosswalkInfo.homepage)] : []), cite(metInfo, d.forecastUrl ?? metInfo.homepage), ...layers.sources]
        },
        url: crossInfo.homepage,
        citations: mergeCitations([...d.citations, ...layers.citations]),
        cached: d.cached && layers.cached,
        stale: d.stale || layers.stale
      });
    }
  });

  const snapshot = defineTool({
    name: "ireland_snapshot",
    example: { place: "Galway" },
    title: "Snapshot of an Irish place",
    description:
      "One-call overview of an Irish county, town or townland: census population (CSO F1001), boundaries (GeoHive), weather forecast and national weather warnings (Met Éireann). Use the source tools for detail.",
    inputSchema: {
      place: z.string().min(2).max(60).optional().describe("County or town, e.g. 'Galway', 'Co. Kerry', 'Athlone'."),
      lat: z.number().min(-90).max(90).optional(),
      lon: z.number().min(-180).max(180).optional()
    },
    handler: async ({ place, lat, lon }, ctx) => {
      let where: { name: string; county: string | null; lat: number; lon: number };
      if (place) {
        const p = findPlace(place);
        if (p) {
          where = { name: p.name, county: p.county, lat: p.lat, lon: p.lon };
        } else {
          const hit = await locatePlace(ctx, place.replace(/^(co\.?|county)\s+/i, ""), 1).catch(() => null);
          const g = hit?.places[0];
          if (!g) {
            throw new ToolError("NOT_FOUND", `"${place}" was not found in the built-in place list or the Tailte Éireann gazetteer.`, {
              hint: "Check the spelling or try the Irish name, or give lat and lon."
            });
          }
          where = { name: g.name ?? place, county: g.county, lat: g.lat, lon: g.lon };
        }
      } else if (lat !== undefined && lon !== undefined) {
        where = { name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, county: null, lat, lon };
      } else {
        throw new ToolError("BAD_ARGS", "Give a place name, or both lat and lon.");
      }

      const near = await nearbyData(ctx, where.lat, where.lon, 6);
      const countyName =
        where.county ??
        (near.boundaries && typeof near.boundaries === "object" && "county" in near.boundaries
          ? ((near.boundaries.county as { name?: string } | null)?.name ?? null)
          : null);
      const cso = byId.get("cso")?.tools.find((t) => t.name === "cso_area_profile");
      const [population, warnings] = await Promise.allSettled([
        cso && countyName ? runSourceTool("cso", cso.name, { area: countyName }, ctx) : Promise.reject(new ToolError("NOT_FOUND", "County unknown for this point.")),
        withCitationReads(ctx.now, async () => {
          const found = await activeWarnings(ctx);
          return { ...found, citation: dataCitation(metInfo, WARNINGS_URL, found.cached, found.stale) };
        })
      ]);
      const pop = population.status === "fulfilled" ? (population.value as Section) : null;
      return envelope(crossInfo, {
        data: {
          place: where.name,
          county: countyName,
          lat: where.lat,
          lon: where.lon,
          population: pop ? pop.data : settledSection(population),
          boundaries: near.boundaries,
          codes: near.codes,
          nearest_met_station: near.nearest_met_station,
          forecast: near.forecast,
          national_warnings:
            warnings.status === "fulfilled"
              ? warnings.value.warnings.filter((w) => w.category === "national").map((w) => ({ level: w.level, type: w.type, headline: w.headline, regions: w.region_codes, expiry: w.expiry }))
              : settledSection(warnings),
          sources: [
            ...(pop && byId.get("cso") ? [cite(byId.get("cso")!.info, pop.url)] : []),
            cite(geohiveInfo, "https://www.geohive.ie/"),
            ...(near.codes ? [cite(crosswalkInfo, crosswalkInfo.homepage)] : []),
            cite(metInfo, near.forecastUrl ?? metInfo.homepage)
          ]
        },
        url: crossInfo.homepage,
        citations: mergeCitations([...near.citations, ...(pop?.citations ?? []), ...(warnings.status === "fulfilled" ? [warnings.value.citation] : [])]),
        cached: near.cached && Boolean(pop?.cached) && warnings.status === "fulfilled" && warnings.value.cached,
        stale: near.stale || Boolean(pop?.stale) || (warnings.status === "fulfilled" && warnings.value.stale)
      });
    }
  });

  return [search, fetchTool, listSources, snapshot, nearby, resolvePlaceTool];
}
