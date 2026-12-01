import { LRUCache } from "lru-cache";
import { ToolError } from "./errors.js";

export interface CacheEntry {
  value: unknown;
  /** Epoch ms after which the entry is stale but still usable as a fallback. */
  expiresAt: number;
  storedAt: number;
}

/** Durable second tier (Azure Table Storage in production). */
export interface PersistentStore {
  get(key: string): Promise<CacheEntry | undefined>;
  set(key: string, entry: CacheEntry): Promise<void>;
}

export interface CacheResult<T> {
  value: T;
  cached: boolean;
  stale: boolean;
}

export interface CacheOptions {
  maxEntries?: number;
  /** Approximate in-memory budget in characters across all entries. */
  maxBytes?: number;
  /** Entries estimated above this size are served but not kept in memory. */
  maxEntryBytes?: number;
  store?: PersistentStore;
  now?: () => number;
}

/**
 * Two-tier cache: in-memory LRU in front of an optional persistent store.
 * Expired entries are retained so they can be served when the upstream fails.
 * Concurrent loads for the same key share a single upstream call.
 */
export class TieredCache {
  private readonly memory: LRUCache<string, CacheEntry>;
  private readonly store?: PersistentStore;
  private readonly now: () => number;
  private readonly inflight = new Map<string, Promise<CacheResult<unknown>>>();
  /** The validators each entry has passed in this process; an entry from the store or another caller has passed none. */
  private readonly validated = new WeakMap<CacheEntry, WeakSet<object>>();

  private markValidated(entry: CacheEntry, validate: object) {
    const passed = this.validated.get(entry) ?? new WeakSet<object>();
    passed.add(validate);
    this.validated.set(entry, passed);
  }

  constructor(options: CacheOptions = {}) {
    this.memory = new LRUCache<string, CacheEntry>({
      max: options.maxEntries ?? 500,
      maxSize: options.maxBytes ?? 100_000_000,
      maxEntrySize: options.maxEntryBytes ?? 40_000_000,
      sizeCalculation: (entry) => estimateSize(entry.value)
    });
    if (options.store) this.store = options.store;
    this.now = options.now ?? Date.now;
  }

  async getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>, validate?: (value: T) => void): Promise<CacheResult<T>> {
    const pending = this.inflight.get(key) as Promise<CacheResult<T>> | undefined;
    if (pending) return { ...await pending, cached: true };

    // Share the complete refresh outcome, including stale fallback and persistence.
    const refresh = this.lookupAndRefresh(key, ttlMs, loader, validate);
    this.inflight.set(key, refresh);
    try {
      return await refresh;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async lookupAndRefresh<T>(key: string, ttlMs: number, loader: () => Promise<T>, validate?: (value: T) => void): Promise<CacheResult<T>> {
    let existing = await this.lookup(key);
    // Re-check every hit. An entry that never passed this validator (from an older deploy's store, or
    // loaded by a call with no or another validator) is refreshed on any failure; for an entry that did
    // pass it, only a ToolError marks bad data and anything else is a validator bug that must surface.
    if (existing && validate) {
      try {
        validate(existing.value as T);
        this.markValidated(existing, validate);
      } catch (error) {
        if (this.validated.get(existing)?.has(validate) && !(error instanceof ToolError)) throw error;
        this.memory.delete(key);
        existing = undefined;
      }
    }
    if (existing && existing.expiresAt > this.now()) {
      return { value: existing.value as T, cached: true, stale: false };
    }
    return this.refresh(key, ttlMs, loader, existing, validate);
  }

  private async refresh<T>(key: string, ttlMs: number, loader: () => Promise<T>, existing?: CacheEntry, validate?: (value: T) => void): Promise<CacheResult<T>> {
    try {
      const value = await loader();
      validate?.(value);
      const now = this.now();
      const entry: CacheEntry = { value, expiresAt: now + ttlMs, storedAt: now };
      if (validate) this.markValidated(entry, validate);
      this.memory.set(key, entry);
      if (this.store) {
        await this.store.set(key, entry).catch(() => undefined);
      }
      return { value, cached: false, stale: false };
    } catch (error) {
      if (existing && error instanceof ToolError && error.retryable) {
        return { value: existing.value as T, cached: true, stale: true };
      }
      throw error;
    }
  }

  private async lookup(key: string): Promise<CacheEntry | undefined> {
    const hit = this.memory.get(key);
    if (hit) return hit;
    if (!this.store) return undefined;
    const persisted = await this.store.get(key).catch(() => undefined);
    if (persisted) this.memory.set(key, persisted);
    return persisted;
  }
}

/**
 * Rough size in characters. Large arrays are sampled so estimating a big index stays cheap.
 * Always at least 1, as lru-cache requires.
 */
export function estimateSize(value: unknown): number {
  if (typeof value === "string") return Math.max(1, value.length);
  try {
    if (Array.isArray(value) && value.length > 200) {
      const sample = JSON.stringify(value.slice(0, 200)).length;
      return Math.max(1, Math.ceil((sample / 200) * value.length));
    }
    return Math.max(1, JSON.stringify(value)?.length ?? 1);
  } catch {
    return 1024;
  }
}
