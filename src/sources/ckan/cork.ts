import { z } from "zod";
import { HOUR, MINUTE, traced } from "../../gateway/context.js";
import { ToolError } from "../../gateway/errors.js";
import { envelope, type SourceInfo } from "../../gateway/envelope.js";
import type { ToolContext } from "../../gateway/module.js";

const publisher: SourceInfo = {
  id: "data-gov-ie", name: "Cork City Council", homepage: "https://data.corkcity.ie/dataset/parking",
  licence: "Creative Commons Attribution", attribution: "Parking, Cork City Council, via data.gov.ie. Licensed under CC BY."
};

// The national catalogue lists these resources but only the council runs their DataStore.
const information = "f4677dac-bb30-412e-95a8-d3c22134e3c0";
const details = "c609d229-f7fe-4da9-a065-1e44f65bc7dc";
const base = z.object({
  identifier: z.number().int().nonnegative(), name: z.string().trim().min(1), spaces: z.number().int().nonnegative().nullable(),
  latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish()
});
const staticDetails = base.extend({ free_spaces: z.never().optional() });
const availability = base.extend({
  free_spaces: z.number().int().nonnegative().nullable(), date: z.string().nullable()
}).refine((row) => row.free_spaces === null || row.spaces === null || row.free_spaces <= row.spaces);
const localClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Dublin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
});

function recent(date: unknown, now: number) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(date)) return false;
  const time = Date.parse(date + "Z");
  if (!Number.isFinite(time)) return false;
  const times = [time, time - HOUR].filter(t => localClock.format(t).replace(" ", "T") === date);
  return times.length === 1 && times[0]! <= now && now - times[0]! <= 15 * MINUTE;
}

export function corkResource(portal: string, id: string) {
  const key = id.toLowerCase();
  return portal === "data-gov-ie" && (key === information || key === details) ? key : undefined;
}

interface ParkingPage {
  resource_id?: string;
  records: Array<Record<string, unknown>>;
  fields?: Array<{ id: string; type: string }>;
  total?: number;
  total_was_estimated?: boolean;
}

export async function parkingPage<T>(
  ctx: ToolContext, resource: string, params: URLSearchParams, offset: number, limit: number,
  unwrap: (body: T) => ParkingPage
) {
  const live = resource === information;
  const url = `https://data.corkcity.ie/api/3/action/datastore_search?${params}`;
  const result = await traced(url, () => ctx.cache.getOrLoad(`cork:parking:v1:${url}`, live ? MINUTE : HOUR, async () => {
    const body = await ctx.http.json<T>(url, { label: publisher.name });
    return { body, retrieved: ctx.now().toISOString() };
  }, ({ body, retrieved }) => {
    const page = unwrap(body);
    const age = ctx.now().getTime() - Date.parse(retrieved);
    if (!Number.isFinite(age) || age < 0 || age > (live ? 15 * MINUTE : 24 * HOUR) || page.resource_id !== resource ||
      !Number.isSafeInteger(page.total) || page.total_was_estimated || page.records.length > limit ||
      !page.records.every((record) => (live ? availability : staticDetails).safeParse(record).success)) {
      throw new ToolError("UPSTREAM_DOWN", "Cork City Council returned an invalid parking page.", { retryable: false });
    }
  }));
  const { body, retrieved } = result.value;
  const page = unwrap(body);
  const now = ctx.now().getTime();
  const outdated: number[] = [];
  const records = page.records.map((row) => {
    if (!live || (!result.stale && row.spaces !== null && row.free_spaces !== null && recent(row.date, now))) return row;
    outdated.push(row.identifier as number);
    return { ...row, free_spaces: null, last_reported_free_spaces: row.free_spaces };
  });
  return envelope(publisher, {
    data: {
      total: page.total,
      fields: (page.fields ?? []).filter((f) => f.id !== "_id").map((f) => ({ name: f.id, type: f.type })),
      ...(live ? {
        outdated_identifiers: outdated,
        freshness_note: "Publisher dates have no time zone. We assume Irish local time. Counts over 15 minutes old, in the future, missing or from stale cache are unavailable. A count does not confirm opening hours."
      } : {}),
      records
    },
    url, cached: result.cached, stale: result.stale, retrievedAt: new Date(retrieved),
    truncated: (page.total ?? 0) > offset + records.length
  });
}
