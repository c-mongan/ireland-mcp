import { createHash } from "node:crypto";
import { z } from "zod";
import { TieredCache, type CacheEntry, type PersistentStore } from "../../gateway/cache.js";
import { DAY } from "../../gateway/context.js";
import { ToolError } from "../../gateway/errors.js";
import type { ToolContext } from "../../gateway/module.js";
import { MAX_EXPORT_BYTES, MAX_EXPORT_ROWS } from "../kohesio/export.js";

// The parsed listings exceed Table Storage's single-property limit. Keep only the
// validated public fields, not the source CSV (which also includes owner names).
const MAX_SNAPSHOT_BYTES = 3 * MAX_EXPORT_BYTES;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const optionalText = z.string().nullable();
const common = {
  name: z.string().trim().min(1), county: optionalText, address: optionalText, category: optionalText,
  latitude: z.number().min(-90).max(90).nullable(), longitude: z.number().min(-180).max(180).nullable()
};
const attraction = z.strictObject({ ...common, url: optionalText, telephone: optionalText, photo: optionalText });
const accommodation = z.strictObject({
  ...common, registration_number: optionalText, rating: optionalText, town: optionalText,
  eircode: optionalText, total_units: z.number().int().nonnegative().nullable()
});
const snapshot = (record: typeof attraction | typeof accommodation) => z.strictObject({
  retrieved_at: z.iso.datetime(), sha256: z.string().regex(/^[0-9a-f]{64}$/),
  records: z.array(record).min(1).max(MAX_EXPORT_ROWS)
});
const snapshots = new Map([
  ["failte-ireland:csv:v1:attractions", snapshot(attraction)],
  ["failte-ireland:csv:v1:accommodation", snapshot(accommodation)]
]);

async function container(account: string) {
  const [{ BlobServiceClient }, { DefaultAzureCredential }] = await Promise.all([import("@azure/storage-blob"), import("@azure/identity")]);
  const service = new BlobServiceClient(`https://${account}.blob.core.windows.net`, new DefaultAzureCredential(), { retryOptions: { maxTries: 1 } });
  return service.getContainerClient("failte-snapshots");
}

class ExportStore implements PersistentStore {
  private client?: ReturnType<typeof container>;
  constructor(private readonly account: string) {}

  async get(key: string): Promise<CacheEntry | undefined> {
    const client = await (this.client ??= container(this.account));
    const blob = client.getBlockBlobClient(key);
    const abortSignal = AbortSignal.timeout(3000);
    const { contentLength, etag, metadata } = await blob.getProperties({ abortSignal });
    if (!contentLength || contentLength > MAX_SNAPSHOT_BYTES || !etag || !metadata?.sha256) return undefined;
    const bytes = await blob.downloadToBuffer(0, contentLength, { conditions: { ifMatch: etag }, abortSignal });
    if (digest(bytes) !== metadata.sha256) return undefined;
    const parsed = snapshots.get(key)?.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!parsed?.success) return undefined;
    const value = parsed.data;
    const storedAt = Date.parse(value.retrieved_at);
    return { value, storedAt, expiresAt: storedAt + DAY };
  }

  async set(key: string, entry: CacheEntry): Promise<void> {
    const bytes = Buffer.from(JSON.stringify(entry.value));
    if (bytes.length > MAX_SNAPSHOT_BYTES) return;
    const client = await (this.client ??= container(this.account));
    const abortSignal = AbortSignal.timeout(3000);
    await client.createIfNotExists({ abortSignal });
    await client.getBlockBlobClient(key).uploadData(bytes, { abortSignal, metadata: { sha256: digest(bytes) } });
  }
}

const caches = new WeakMap<ToolContext, TieredCache>();

export function exportCache(ctx: ToolContext) {
  const account = ctx.env.AzureWebJobsStorage__accountName;
  let cache = ctx.cache;
  if (account) {
    cache = caches.get(ctx) ?? new TieredCache({ maxEntries: 2, now: () => ctx.now().getTime(), store: new ExportStore(account) });
    caches.set(ctx, cache);
  }
  return {
    getOrLoad: <T extends { retrieved_at: string }>(key: string, ttl: number, load: () => Promise<T>) => cache.getOrLoad(key, ttl, load, (value) => {
      // One fresh day and one extra daily quota cycle for stale fallback.
      const age = ctx.now().getTime() - Date.parse(value.retrieved_at);
      if (!Number.isFinite(age) || age < 0 || age >= 2 * DAY) {
        throw new ToolError("UPSTREAM_DOWN", "Fáilte Ireland snapshot is outside the permitted age range.");
      }
    })
  };
}
