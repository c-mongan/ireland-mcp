import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTool } from "../../../test/helpers/callTool.js";
import { createContext, DAY } from "../../gateway/context.js";
import { failteIreland } from "./index.js";

const blobs = vi.hoisted(() => new Map<string, { bytes: Buffer; metadata: Record<string, string> }>());
vi.mock("@azure/identity", () => ({ DefaultAzureCredential: class {} }));
vi.mock("@azure/storage-blob", () => ({
  BlobServiceClient: class {
    getContainerClient() {
      return {
        async createIfNotExists() {},
        getBlockBlobClient(key: string) {
          return {
            async uploadData(bytes: Buffer, opts: { metadata: Record<string, string> }) {
              blobs.set(key, { bytes, metadata: opts.metadata });
            },
            async getProperties() {
              const entry = blobs.get(key);
              if (!entry) throw new Error("Missing");
              return { contentLength: entry.bytes.length, metadata: entry.metadata, etag: "v1" };
            },
            async downloadToBuffer() { return blobs.get(key)!.bytes; }
          };
        }
      };
    }
  }
}));

describe("Fáilte Ireland cold workers", () => {
  beforeEach(() => { blobs.clear(); });

  it.each([{ latitude: 93 }, { name: " " }, { county: 123 }, { owner: "private" }])("ignores malformed records even with a valid digest: %j", async (changes) => {
    const now = new Date("2026-10-10T00:00:00Z");
    const record = {
      name: "Gallery", county: "Galway", latitude: 53.1, longitude: -9.1, address: null, category: null,
      telephone: null, photo: null, url: null, ...changes
    };
    const bytes = Buffer.from(JSON.stringify({ records: [record], sha256: "1".repeat(64), retrieved_at: now.toISOString() }));
    blobs.set("failte-ireland:csv:v1:attractions", { bytes, metadata: { sha256: createHash("sha256").update(bytes).digest("hex") } });
    const ctx = createContext({
      now: () => now, env: { AzureWebJobsStorage__accountName: "mock" },
      fetch: async () => new Response("Out of bandwidth quota", { status: 403 })
    });
    const result = await callTool(failteIreland, "failte_search", { dataset: "attractions" }, ctx);
    expect(result.body.error?.code).toBe("RATE_LIMITED");
  });

  it("limits both warm and cold fallback to one extra daily quota cycle", async () => {
    let now = new Date("2026-10-10T00:00:00Z");
    const env = { AzureWebJobsStorage__accountName: "mock" };
    const csv = "Name,Url,Telephone,Latitude,Longitude,Address,County,Photo,Tags\nGallery,,,,,,Galway,,Museum";
    let available = true;
    const context = () => createContext({ env, now: () => now, fetch: async () =>
      available ? new Response(csv) : new Response("Out of bandwidth quota", { status: 403 }) });
    const warm = context();
    const read = (ctx: typeof warm) => callTool(failteIreland, "failte_search", { dataset: "attractions" }, ctx);
    expect((await read(warm)).ok).toBe(true);
    available = false;
    now = new Date(now.getTime() + 2 * DAY);
    expect((await read(warm)).body.error?.code).toBe("RATE_LIMITED");
    expect((await read(context())).body.error?.code).toBe("RATE_LIMITED");
  });

  it("serves a verified export larger than the table cap during a quota outage and rejects corrupted snapshots", async () => {
    const headers = "Name,Url,Telephone,Latitude,Longitude,Address,County,Photo,Tags";
    const csv = [headers, ...Array.from({ length: 1250 }, (_, i) => `Museum ${i},,,,,Old Street,Galway,,Museum`)].join("\n");
    expect(csv.length).toBeGreaterThan(30_000);
    let now = new Date("2026-10-10T00:00:00Z");
    const env = { AzureWebJobsStorage__accountName: "mock" };
    const args = { dataset: "attractions", limit: 1 };
    const query = (fetch: () => Promise<Response>) => callTool(failteIreland, "failte_search", args, createContext({ env, now: () => now, fetch }));
    const first = await query(async () => new Response(csv));
    expect(first.body.data.total).toBe(1250);
    const exhausted = vi.fn(async () => new Response("Out of bandwidth quota", { status: 403 }));
    const fresh = await query(exhausted);
    expect(fresh.body.cached).toBe(true);
    expect(exhausted).not.toHaveBeenCalled();
    now = new Date(now.getTime() + DAY + 1);
    const stale = await query(exhausted);
    expect(stale.body).toMatchObject({ cached: true, stale: true, retrieved_at: first.body.retrieved_at, data: { total: 1250, export_sha256: first.body.data.export_sha256 } });
    expect(exhausted).toHaveBeenCalledOnce();
    blobs.values().next().value!.bytes.fill(0);
    expect((await query(exhausted)).body.error.code).toBe("RATE_LIMITED");
  });
});
