import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { NO_STORE, TieredCache, type CacheEntry, type PersistentStore } from "./cache.js";
import { createContext } from "./context.js";
import { bound, envelope, MAX_LIMIT } from "./envelope.js";
import { ToolError, toToolError } from "./errors.js";
import { backoffMs, HttpClient, quotaExhausted } from "./http.js";
import { UpstreamBudgets } from "./upstreamBudget.js";
import { handleMcpHttp } from "./httpHandler.js";
import { defineTool, type SourceModule } from "./module.js";
import { clientKey, limitFromEnv, RateLimiter } from "./rateLimit.js";
import { buildServer, runTool } from "./server.js";
import { fakeFetch, parseToolText } from "../../test/helpers/fakeFetch.js";

const info = { id: "demo", name: "Demo Source", licence: "CC BY 4.0", attribution: "Demo", homepage: "https://example.ie" };

describe("envelope", () => {
  it("builds the evidence envelope with defaults", () => {
    const at = new Date("2026-10-05T00:00:00Z");
    expect(envelope(info, { data: [1], url: "https://example.ie/x", retrievedAt: at })).toEqual({
      data: [1],
      source: "Demo Source",
      citations: [{ source_id: "demo", source: "Demo Source", publisher: "Demo Source", record_id: null, canonical_url: "https://example.ie/x", kind: "lookup", licence: "CC BY 4.0", attribution: "Demo", retrieved_at: at.toISOString(), as_of: null }],
      url: "https://example.ie/x",
      licence: "CC BY 4.0",
      attribution: "Demo",
      retrieved_at: "2026-10-05T00:00:00.000Z",
      cached: false,
      truncated: false
    });
  });

  it("marks stale results", () => {
    expect(envelope(info, { data: 1, url: "u", stale: true, cached: true }).stale).toBe(true);
  });

  it("bounds results to the default and maximum limits", () => {
    const items = Array.from({ length: 600 }, (_, i) => i);
    expect(bound(items, undefined).items).toHaveLength(50);
    expect(bound(items, 10_000).items).toHaveLength(MAX_LIMIT);
    expect(bound(items, 0).items).toHaveLength(1);
    expect(bound([1, 2], 5)).toEqual({ items: [1, 2], truncated: false });
  });
});

describe("errors", () => {
  it("serialises without stack traces", () => {
    const json = JSON.stringify(new ToolError("NOT_FOUND", "nope").toJSON());
    expect(json).not.toContain("at ");
    expect(JSON.parse(json).error.code).toBe("NOT_FOUND");
  });

  it("maps unknown errors to UPSTREAM_DOWN and zod errors to BAD_ARGS", () => {
    expect(toToolError(new Error("secret internals")).message).not.toContain("secret");
    const zodError = z.object({ a: z.string() }).safeParse({}).error;
    expect(toToolError(zodError).code).toBe("BAD_ARGS");
    expect(new ToolError("RATE_LIMITED", "x", { retryAfterSeconds: 5 }).toJSON().error.retry_after_seconds).toBe(5);
  });
});

describe("TieredCache", () => {
  it("bounds memory by estimated size and skips oversized entries", async () => {
    const cache = new TieredCache({ maxBytes: 100, maxEntryBytes: 50 });
    let loads = 0;
    const big = async () => (loads += 1, "x".repeat(80));
    await cache.getOrLoad("big", 60_000, big);
    expect((await cache.getOrLoad("big", 60_000, big)).cached).toBe(false);
    expect(loads).toBe(2);
    await cache.getOrLoad("a", 60_000, async () => "y".repeat(40));
    await cache.getOrLoad("b", 60_000, async () => "y".repeat(40));
    await cache.getOrLoad("c", 60_000, async () => "y".repeat(40));
    expect((await cache.getOrLoad("a", 60_000, async () => "reloaded")).value).toBe("reloaded");
  });

  it("serves fresh hits, then stale data when the loader fails", async () => {
    let now = 0;
    const cache = new TieredCache({ now: () => now });
    const first = await cache.getOrLoad("k", 1000, async () => "v1");
    expect(first).toEqual({ value: "v1", cached: false, stale: false, retrievedAt: new Date(0) });
    expect(await cache.getOrLoad("k", 1000, async () => "v2")).toEqual({ value: "v1", cached: true, stale: false, retrievedAt: new Date(0) });
    now = 5000;
    const stale = await cache.getOrLoad("k", 1000, async () => {
      throw new ToolError("UPSTREAM_DOWN", "down");
    });
    expect(stale).toEqual({ value: "v1", cached: true, stale: true, retrievedAt: new Date(0) });
  });

  it("rethrows when nothing is cached", async () => {
    const cache = new TieredCache();
    await expect(cache.getOrLoad("k", 1, async () => Promise.reject(new ToolError("NOT_FOUND", "x")))).rejects.toThrow(
      "x"
    );
  });

  it("collapses concurrent loads into one upstream call (single flight)", async () => {
    const cache = new TieredCache();
    const loader = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return 42;
    });
    const results = await Promise.all([1, 2, 3].map(() => cache.getOrLoad("k", 60_000, loader)));
    expect(loader).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.value)).toEqual([42, 42, 42]);
  });

  it("serves the same stale fallback to all callers sharing a failed refresh", async () => {
    let now = 0;
    const cache = new TieredCache({ now: () => now });
    await cache.getOrLoad("k", 1000, async () => "last known data");
    now = 2000;
    let rejectRefresh!: (error: Error) => void;
    const loader = vi.fn(() => new Promise<string>((_resolve, reject) => { rejectRefresh = reject; }));
    const calls = [1, 2, 3].map(() => cache.getOrLoad("k", 1000, loader));
    const results = Promise.all(calls);
    await Promise.resolve();
    rejectRefresh(new ToolError("UPSTREAM_DOWN", "temporary outage"));
    await expect(results).resolves.toEqual(Array.from({ length: 3 }, () => ({
      value: "last known data", cached: true, stale: true, retrievedAt: new Date(0)
    })));
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it.each(["NOT_FOUND", "BAD_ARGS", "NOT_CONFIGURED"] as const)("does not hide %s behind stale data", async (code) => {
    let now = 0;
    const cache = new TieredCache({ now: () => now });
    await cache.getOrLoad("k", 1000, async () => "old");
    now = 2000;
    await expect(cache.getOrLoad("k", 1000, async () => { throw new ToolError(code, "permanent failure"); }))
      .rejects.toMatchObject({ code });
  });

  it.each([401, 403, 422])("does not retry or hide HTTP %i behind cached data", async (status) => {
    let now = 0;
    const cache = new TieredCache({ now: () => now });
    const fetch = vi.fn(async () => new Response("denied", { status }));
    const client = new HttpClient(fetch);
    await cache.getOrLoad("k", 1000, async () => "old");
    now = 2000;
    await expect(cache.getOrLoad("k", 1000, () => client.text("https://example.ie/data")))
      .rejects.toThrow(`HTTP ${status}`);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("shares persistent lookup as well as the refresh between concurrent callers", async () => {
    let release!: (value: CacheEntry | undefined) => void;
    const read = new Promise<CacheEntry | undefined>((resolve) => { release = resolve; });
    const get = vi.fn(() => read);
    const cache = new TieredCache({ store: { get, set: async () => undefined } });
    const loader = vi.fn(async () => "fresh");
    const calls = [cache.getOrLoad("k", 1000, loader), cache.getOrLoad("k", 1000, loader)];
    release(undefined);
    expect((await Promise.all(calls)).map((r) => r.value)).toEqual(["fresh", "fresh"]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("reads through and writes to the persistent store", async () => {
    const data = new Map<string, CacheEntry>([["p", { value: "persisted", expiresAt: 10_000, storedAt: 0 }]]);
    const store: PersistentStore = {
      get: async (key) => data.get(key),
      set: async (key, entry) => void data.set(key, entry)
    };
    const cache = new TieredCache({ store, now: () => 1 });
    expect((await cache.getOrLoad("p", 1, async () => "fresh")).value).toBe("persisted");
    await cache.getOrLoad("new", 1, async () => "n");
    expect(data.get("new")?.value).toBe("n");
  });

  it("revalidates fresh entries read back from the persistent store", async () => {
    const stored: CacheEntry = { value: { records: [] }, expiresAt: 60_000, storedAt: 0 };
    const cache = new TieredCache({ now: () => 1, store: { get: async () => stored, set: async () => undefined } });
    const validate = (value: { records: unknown[] }) => {
      if (!value.records.length) throw new ToolError("UPSTREAM_DOWN", "invalid cached value", { retryable: false });
    };
    const loader = vi.fn(async () => ({ records: [{}] }));
    await expect(cache.getOrLoad("k", 60_000, loader, validate)).resolves.toMatchObject({
      value: { records: [{}] },
      cached: false,
      stale: false
    });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("refreshes a stored entry when its validator crashes on an older shape", async () => {
    const stored: CacheEntry = { value: { legacy: true }, expiresAt: 60_000, storedAt: 0 };
    const cache = new TieredCache({ now: () => 1, store: { get: async () => stored, set: async () => undefined } });
    const validate = (value: { records?: unknown[] }) => {
      if (value.records!.length === 0) throw new ToolError("UPSTREAM_DOWN", "empty", { retryable: false });
    };
    const loader = vi.fn(async () => ({ records: [{}] }));
    await expect(cache.getOrLoad("k", 60_000, loader, validate)).resolves.toMatchObject({ value: { records: [{}] }, cached: false });
    await expect(cache.getOrLoad("k", 60_000, loader, validate)).resolves.toMatchObject({ value: { records: [{}] }, cached: true });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("refreshes an in-memory entry loaded without a validator when the validator crashes on it", async () => {
    const cache = new TieredCache({ now: () => 1 });
    await cache.getOrLoad("k", 60_000, async () => ({ legacy: true }));
    const validate = (value: { records?: unknown[] }) => { void value.records!.length; };
    await expect(cache.getOrLoad("k", 60_000, async () => ({ records: [] }), validate)).resolves.toMatchObject({ value: { records: [] }, cached: false });
  });

  it("never serves an invalid stored entry, even as a stale fallback when the refresh fails", async () => {
    const stored: CacheEntry = { value: { records: [] }, expiresAt: 0, storedAt: 0 };
    const cache = new TieredCache({ now: () => 1, store: { get: async () => stored, set: async () => undefined } });
    const validate = (value: { records: unknown[] }) => {
      if (!value.records.length) throw new ToolError("UPSTREAM_DOWN", "invalid cached value", { retryable: false });
    };
    const down = new ToolError("UPSTREAM_DOWN", "down", { retryable: true });
    await expect(cache.getOrLoad("k", 60_000, async () => { throw down; }, validate)).rejects.toBe(down);
  });

  it("keeps an invalid stored row out of the in-memory tier", async () => {
    const stored: CacheEntry = { value: { records: [] }, expiresAt: 60_000, storedAt: 0 };
    const get = vi.fn(async () => stored);
    const cache = new TieredCache({ now: () => 1, store: { get, set: async () => undefined } });
    const validate = (value: { records: unknown[] }) => {
      if (!value.records.length) throw new ToolError("UPSTREAM_DOWN", "invalid cached value", { retryable: false });
    };
    const down = new ToolError("UPSTREAM_DOWN", "down", { retryable: true });
    await expect(cache.getOrLoad("k", 60_000, async () => { throw down; }, validate)).rejects.toBe(down);
    // Without a validator the next caller would get a memory hit if the row had entered the LRU.
    await cache.getOrLoad("k", 60_000, async () => ({ records: [{}] }));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("overwrites an invalid stored entry when the refresh succeeds", async () => {
    const written: unknown[] = [];
    const stored: CacheEntry = { value: { records: [] }, expiresAt: 60_000, storedAt: 0 };
    const cache = new TieredCache({ now: () => 1, store: { get: async () => stored, set: async (_key, entry) => { written.push(entry.value); } } });
    const validate = (value: { records: unknown[] }) => {
      if (!value.records.length) throw new ToolError("UPSTREAM_DOWN", "invalid cached value", { retryable: false });
    };
    await expect(cache.getOrLoad("k", 60_000, async () => ({ records: [{}] }), validate)).resolves.toMatchObject({ cached: false });
    expect(written).toEqual([{ records: [{}] }]);
  });

  it("returns a NO_STORE value uncached and never stores it", async () => {
    const written: unknown[] = [];
    const cache = new TieredCache({ now: () => 1, store: { get: async () => undefined, set: async (_key, entry) => { written.push(entry.value); } } });
    const loader = vi.fn(async () => ({ records: [] }));
    const validate = () => NO_STORE;
    await expect(cache.getOrLoad("k", 60_000, loader, validate)).resolves.toMatchObject({ value: { records: [] }, cached: false });
    await expect(cache.getOrLoad("k", 60_000, loader, validate)).resolves.toMatchObject({ cached: false });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(written).toEqual([]);
  });

  it("ignores persistent store failures", async () => {
    const store: PersistentStore = {
      get: async () => Promise.reject(new Error("down")),
      set: async () => Promise.reject(new Error("down"))
    };
    const cache = new TieredCache({ store });
    expect((await cache.getOrLoad("k", 1, async () => 1)).value).toBe(1);
  });
});

describe("HttpClient", () => {
  it("parses JSON and sends a user agent", async () => {
    const fetch = fakeFetch([{ match: /ok/, body: '{"a":1}' }]);
    expect(await new HttpClient(fetch).json("https://x.ie/ok")).toEqual({ a: 1 });
    expect(String((fetch.calls[0]?.init?.headers as Record<string, string>)["user-agent"])).toContain("ireland-mcp");
  });

  it.each([
    [404, "NOT_FOUND"],
    [429, "RATE_LIMITED"],
    [400, "BAD_ARGS"],
    [503, "UPSTREAM_DOWN"]
  ])("maps HTTP %i to %s", async (status, code) => {
    const fetch = fakeFetch([{ match: /./, status, body: "x", headers: { "retry-after": "7" } }]);
    await expect(new HttpClient(fetch).text("https://x.ie/")).rejects.toMatchObject({ code });
  });

  it("retries once on upstream failure", async () => {
    let calls = 0;
    const client = new HttpClient(async () => {
      calls += 1;
      return calls === 1 ? new Response("", { status: 502 }) : new Response("ok");
    });
    expect(await client.text("https://x.ie/")).toBe("ok");
    expect(calls).toBe(2);
  });

  describe("transient retry", () => {
    const sequence = (...statuses: Array<number | "network">) => {
      const calls: number[] = [];
      const fetch = async () => {
        const next = statuses[Math.min(calls.length, statuses.length - 1)]!;
        calls.push(calls.length);
        if (next === "network") throw new Error("ECONNRESET");
        return new Response(next === 200 ? "ok" : "x", { status: next });
      };
      const waits: number[] = [];
      const timing = { sleep: async (ms: number) => void waits.push(ms), random: () => 1 };
      return { fetch, calls, waits, timing };
    };

    it.each([408, 500, 502, 503, 504, "network" as const])("retries %s after a backoff and then succeeds", async (first) => {
      const { fetch, calls, waits, timing } = sequence(first, 200);
      expect(await new HttpClient(fetch, undefined, timing).text("https://x.ie/")).toBe("ok");
      expect(calls).toHaveLength(2);
      expect(waits).toEqual([250]);
    });

    it.each([401, 403, 410, 501])("fails fast on non-transient HTTP %i", async (status) => {
      const { fetch, calls, waits, timing } = sequence(status, 200);
      await expect(new HttpClient(fetch, undefined, timing).text("https://x.ie/", { retries: 3 })).rejects.toMatchObject({
        code: "UPSTREAM_DOWN",
        httpStatus: status,
        retryable: false,
        message: expect.stringContaining(`HTTP ${status}`)
      });
      expect(calls).toHaveLength(1);
      expect(waits).toEqual([]);
    });

    it("bounds attempts, grows the backoff and still reports the real failure", async () => {
      const { fetch, calls, waits, timing } = sequence(503);
      await expect(new HttpClient(fetch, undefined, timing).text("https://x.ie/", { retries: 2 })).rejects.toMatchObject({
        code: "UPSTREAM_DOWN",
        message: expect.stringContaining("HTTP 503")
      });
      expect(calls).toHaveLength(3);
      expect(waits).toEqual([250, 500]);
    });

    it("lets a source opt extra statuses into retry", async () => {
      const { fetch, calls, timing } = sequence(403, 200);
      expect(await new HttpClient(fetch, undefined, timing).text("https://x.ie/", { retryStatuses: [403] })).toBe("ok");
      expect(calls).toHaveLength(2);
    });

    it("counts a retried call once against the circuit breaker", async () => {
      const budgets = new UpstreamBudgets({ failureThreshold: 2 });
      const { fetch, timing } = sequence(503);
      const client = new HttpClient(fetch, budgets, timing);
      await expect(client.text("https://data.cso.ie/x")).rejects.toMatchObject({ code: "UPSTREAM_DOWN" });
      expect(budgets.snapshot().cso?.consecutiveFailures).toBe(1);
    });

    it("keeps jittered backoff within half to full of a capped exponential ceiling", () => {
      expect(backoffMs(0, () => 0)).toBe(125);
      expect(backoffMs(0, () => 1)).toBe(250);
      expect(backoffMs(1, () => 1)).toBe(500);
      expect(backoffMs(10, () => 1)).toBe(2000);
      expect(backoffMs(10, () => 0)).toBe(1000);
    });
  });

  it("maps network errors and oversized bodies to UPSTREAM_DOWN", async () => {
    const failing = new HttpClient(async () => Promise.reject(new Error("ECONNRESET")));
    await expect(failing.text("https://x.ie/", { retries: 0 })).rejects.toMatchObject({ code: "UPSTREAM_DOWN" });
    const big = new HttpClient(async () => new Response("x".repeat(100)));
    await expect(big.text("https://x.ie/", { maxBytes: 10, retries: 0 })).rejects.toMatchObject({
      code: "UPSTREAM_DOWN"
    });
    const declared = new HttpClient(async () => new Response("x", { headers: { "content-length": "999" } }));
    await expect(declared.text("https://x.ie/", { maxBytes: 10, retries: 0 })).rejects.toThrow("bound");
  });

  it("stops streaming chunked oversized bodies without content-length and does not retry", async () => {
    let calls = 0;
    let pulled = 0;
    let cancelled = false;
    const client = new HttpClient(async () => {
      calls += 1;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(4));
        },
        cancel() {
          cancelled = true;
        }
      });
      return new Response(stream);
    });
    await expect(client.bytes("https://x.ie/", { maxBytes: 10 })).rejects.toThrow("bound");
    expect(calls).toBe(1);
    expect(pulled).toBeLessThan(10);
    expect(cancelled).toBe(true);
  });

  it("applies the timeout while reading a slow body and wraps body errors", async () => {
    const slow = new HttpClient(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1));
        }
      });
      return new Response(stream);
    });
    await expect(slow.text("https://x.ie/", { timeoutMs: 20, retries: 0 })).rejects.toMatchObject({
      code: "UPSTREAM_DOWN",
      message: expect.stringContaining("did not respond")
    });
    const broken = new HttpClient(async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("socket hang up"));
        }
      });
      return new Response(stream);
    });
    await expect(broken.text("https://x.ie/", { retries: 0 })).rejects.toMatchObject({ code: "UPSTREAM_DOWN" });
  });

  it("rejects invalid JSON", async () => {
    const client = new HttpClient(async () => new Response("<html>"));
    await expect(client.json("https://x.ie/")).rejects.toThrow("not valid JSON");
  });

  it("times out slow upstreams", async () => {
    const client = new HttpClient(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })
    );
    await expect(client.text("https://x.ie/", { timeoutMs: 5, retries: 0 })).rejects.toThrow("did not respond");
  });
});

describe("RateLimiter", () => {
  it("allows up to the limit per window then blocks with retry-after", () => {
    let now = 0;
    const limiter = new RateLimiter(2, 60_000, () => now);
    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(true);
    const blocked = limiter.check("a");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);
    expect(limiter.check("b").allowed).toBe(true);
    now = 60_000;
    expect(limiter.check("a").allowed).toBe(true);
  });

  it("derives the client key from forwarding headers", () => {
    // Only the right-most hop is appended by Azure's front end; earlier entries are client-supplied.
    expect(clientKey(new Headers({ "x-forwarded-for": "6.6.6.6, 1.2.3.4:5678" }))).toBe("1.2.3.4");
    expect(clientKey(new Headers({ "x-forwarded-for": "2001:db8::1" }))).toBe("2001:db8::1");
    expect(clientKey(new Headers({ "x-forwarded-for": "[2001:db8::1]:443" }))).toBe("2001:db8::1");
    expect(clientKey(new Headers({ "x-real-ip": "5.6.7.8" }))).toBe("5.6.7.8");
    expect(clientKey(new Headers())).toBe("unknown");
    expect(limitFromEnv(undefined)).toBe(60);
    expect(limitFromEnv("120")).toBe(120);
    expect(limitFromEnv("lots")).toBe(60);
    expect(limitFromEnv("0")).toBe(60);
  });
});

const echoTool = defineTool({
  name: "demo_echo",
  title: "Echo",
  description: "Echoes",
  inputSchema: { text: z.string() },
  handler: async ({ text }) => envelope(info, { data: text, url: "https://example.ie" })
});
const failTool = defineTool({
  name: "demo_fail",
  title: "Fail",
  description: "Fails",
  inputSchema: {},
  handler: async () => {
    throw new ToolError("NOT_FOUND", "missing");
  }
});
const demoModule: SourceModule = { info, summary: "demo", tools: [echoTool, failTool] };

describe("server", () => {
  it("returns envelopes and typed errors, emitting telemetry", async () => {
    const events: unknown[] = [];
    const ctx = createContext({ fetch: fakeFetch([]) });
    const ok = await runTool(echoTool, "demo", { text: "hi" }, ctx, (e) => events.push(e));
    expect(parseToolText<{ data: string }>(ok).data).toBe("hi");
    const err = await runTool(failTool, "demo", {}, ctx, (e) => events.push(e));
    expect(err.isError).toBe(true);
    expect(parseToolText<{ error: { code: string } }>(err).error.code).toBe("NOT_FOUND");
    expect(events).toHaveLength(2);
  });

  it("rejects duplicate tool names", () => {
    const ctx = createContext({ fetch: fakeFetch([]) });
    expect(() => buildServer({ modules: [demoModule, demoModule], context: ctx })).toThrow("Duplicate");
  });
});

describe("handleMcpHttp", () => {
  const ctx = createContext({ fetch: fakeFetch([]) });
  const createServer = () => buildServer({ modules: [demoModule], context: ctx, toolsets: "demo" });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request("https://fn.example/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body)
    });

  it("initialises, lists tools with read-only annotations and calls a tool", async () => {
    const init = await handleMcpHttp(
      post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }
      }),
      { createServer }
    );
    expect(init.status).toBe(200);
    expect(init.headers.get("access-control-allow-origin")).toBe("*");
    expect((await init.json()).result.serverInfo.name).toBe("ireland-mcp");

    const list = await handleMcpHttp(post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-protocol-version": "2025-06-18" }), {
      createServer
    });
    const tools = (await list.json()).result.tools as Array<{ name: string; annotations: Record<string, boolean> }>;
    expect(tools.map((t) => t.name)).toEqual(["ireland_catalogue", "ireland_describe", "ireland_call", "ireland_query", "ireland_about", "demo_echo", "demo_fail"]);
    expect(tools.every((t) => t.annotations.readOnlyHint && t.annotations.openWorldHint)).toBe(true);

    const call = await handleMcpHttp(
      post(
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "demo_echo", arguments: { text: "dia duit" } } },
        { "mcp-protocol-version": "2025-06-18" }
      ),
      { createServer }
    );
    const payload = await call.json();
    expect(JSON.parse(payload.result.content[0].text).data).toBe("dia duit");
  });

  it("rate limits per client address", async () => {
    const rateLimiter = new RateLimiter(1);
    const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    await handleMcpHttp(post(body, { "x-forwarded-for": "9.9.9.9" }), { createServer, rateLimiter });
    const limited = await handleMcpHttp(post(body, { "x-forwarded-for": "9.9.9.9" }), { createServer, rateLimiter });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
  });

  it("charges every message in a JSON-RPC batch against the limit", async () => {
    const rateLimiter = new RateLimiter(2);
    const one = { jsonrpc: "2.0", method: "tools/list" };
    const batch = [1, 2, 3].map((id) => ({ ...one, id }));
    const limited = await handleMcpHttp(post(batch, { "x-forwarded-for": "8.8.8.8" }), { createServer, rateLimiter });
    expect(limited.status).toBe(429);
    const ok = await handleMcpHttp(post({ ...one, id: 4 }, { "x-forwarded-for": "7.7.7.7" }), { createServer, rateLimiter });
    expect(ok.status).toBe(200);
    const huge = Array.from({ length: 21 }, (_, id) => ({ ...one, id }));
    expect((await handleMcpHttp(post(huge), { createServer })).status).toBe(400);
    const padded = post({ ...one, id: 9, params: { pad: "x".repeat(1_000_001) } });
    expect((await handleMcpHttp(padded, { createServer })).status).toBe(413);
  });

  it("answers CORS preflight and rejects GET", async () => {
    expect((await handleMcpHttp(new Request("https://fn/mcp", { method: "OPTIONS" }), { createServer })).status).toBe(204);
    expect((await handleMcpHttp(new Request("https://fn/mcp"), { createServer })).status).toBe(405);
  });
});

describe("createContext", () => {
  it("never caches responses rejected by validate, and falls back to the last good copy", async () => {
    let now = 0;
    let body = '{"ok":true}';
    const fetch = fakeFetch([{ match: () => true, body: "" }]);
    const fetchImpl = Object.assign(async (url: string, init?: RequestInit) => {
      await fetch(url, init);
      return new Response(body);
    }, { calls: fetch.calls });
    const ctx = createContext({ fetch: fetchImpl, now: () => new Date(now) });
    const validate = (v: { ok?: boolean }) => {
      if (!v.ok) throw new ToolError("UPSTREAM_DOWN", "upstream error body");
    };
    expect((await ctx.cachedJson("https://x.ie/v", 1000, { validate })).value).toEqual({ ok: true });
    now = 5000;
    body = '{"error":"busy"}';
    expect(await ctx.cachedJson("https://x.ie/v", 1000, { validate })).toMatchObject({ value: { ok: true }, stale: true });
    await expect(ctx.cachedJson("https://x.ie/other", 1000, { validate })).rejects.toThrow("upstream error body");
    await expect(ctx.cachedJson("https://x.ie/other", 1000, { validate })).rejects.toThrow("upstream error body");
    expect(fetch.calls.filter((c) => c.url.endsWith("other"))).toHaveLength(2);
  });

  it("never caches text rejected by validate", async () => {
    let body = "<html>maintenance</html>";
    const fetch = fakeFetch([{ match: () => true, body: "" }]);
    const fetchImpl = Object.assign(async (url: string, init?: RequestInit) => {
      await fetch(url, init);
      return new Response(body);
    }, { calls: fetch.calls });
    const ctx = createContext({ fetch: fetchImpl });
    const validate = (v: string) => {
      if (!v.includes("<act")) throw new ToolError("UPSTREAM_DOWN", "not an act page");
    };
    await expect(ctx.cachedText("https://x.ie/t", 1000, { validate })).rejects.toThrow("not an act page");
    body = "<act>ok</act>";
    expect((await ctx.cachedText("https://x.ie/t", 1000, { validate })).value).toBe("<act>ok</act>");
    expect(fetch.calls).toHaveLength(2);
  });

  it("caches JSON and text by URL", async () => {
    const fetch = fakeFetch([
      { match: /json/, body: '{"n":1}' },
      { match: /text/, body: "hello" }
    ]);
    const ctx = createContext({ fetch });
    await ctx.cachedJson("https://x.ie/json", 1000);
    const again = await ctx.cachedJson<{ n: number }>("https://x.ie/json", 1000);
    expect(again).toEqual({ value: { n: 1 }, cached: true, stale: false, retrievedAt: expect.any(Date) });
    expect((await ctx.cachedText("https://x.ie/text", 1000)).value).toBe("hello");
    expect(fetch.calls).toHaveLength(2);
  });
});

describe("publisher API quota", () => {
  it("recognises Azure API Management quota messages and parses the reset time", () => {
    expect(quotaExhausted("X", "Out of bandwidth quota. Quota will be replenished in 10:35:01.")).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 38101 });
    expect(quotaExhausted("X", "Out of call volume quota. Quota will be replenished in 1.02:00:00.")).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 93600 });
    const noTime = quotaExhausted("X", "Out of bandwidth quota.");
    expect(noTime?.retryAfterSeconds).toBeUndefined();
    expect(noTime?.hint).toContain("when the publisher's quota period resets");
    expect(quotaExhausted("X", "Forbidden")).toBeUndefined();
    expect(quotaExhausted("X", "")).toBeUndefined();
  });

  it("only reads a 403 body when the caller opts in", async () => {
    const body = '{ "statusCode": 403, "message": "Out of bandwidth quota. Quota will be replenished in 00:10:00." }';
    const client = new HttpClient(async () => new Response(body, { status: 403 }));
    await expect(client.text("https://example.ie/", { detectQuota: true })).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 600 });
    await expect(client.text("https://example.ie/")).rejects.toMatchObject({ code: "UPSTREAM_DOWN", message: "example.ie returned HTTP 403." });
  });

  it("fails a 403 fast, without a retry, when its quota body stalls", async () => {
    let calls = 0;
    const client = new HttpClient(async () => {
      calls += 1;
      return new Response(new ReadableStream({ start() {} }), { status: 403 });
    });
    await expect(client.text("https://example.ie/", { detectQuota: true, timeoutMs: 50 })).rejects.toMatchObject({ code: "UPSTREAM_DOWN", message: "example.ie returned HTTP 403.", retryable: false });
    expect(calls).toBe(1);
  });
});
