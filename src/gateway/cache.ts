import { LRUCache } from "lru-cache";
import { ToolError } from "./errors.js";

export interface CacheEntry {
  value: unknown;
  /** Epoch ms after which the entry is stale but still usable as a fallback. */
  expiresAt: number;
  storedAt: number;
}

/** Returned by a validator for a value that is valid to return now but must not be cached. */
export const NO_STORE = "no-store" as const;
/** Throw a ToolError for an invalid value; return NO_STORE for a valid value that must not be cached. */
export type Validator<T> = (value: T) => unknown;

/** Durable second tier (Azure Table Storage in production). */
export interface PersistentStore {
  get(key: string): Promise<CacheEntry | undefined>;
  set(key: string, entry: CacheEntry): Promise<void>;
}

export interface CacheResult<T> {
  value: T;
  cached: boolean;
  stale: boolean;
  retrievedAt: Date;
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

  async getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>, validate?: Validator<T>): Promise<CacheResult<T>> {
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

  private async lookupAndRefresh<T>(key: string, ttlMs: number, loader: () => Promise<T>, validate?: Validator<T>): Promise<CacheResult<T>> {
    // Every hit is re-checked: an entry may come from an older deploy's store or a call without this
    // validator. One that fails validation (or should not have been stored) is a miss and is never served,
    // not even as a stale fallback; a successful refresh overwrites it.
    const existing = await this.lookup(key, validate);
    if (existing && existing.expiresAt > this.now()) {
      return { value: existing.value as T, cached: true, stale: false, retrievedAt: new Date(existing.storedAt) };
    }
    return this.refresh(key, ttlMs, loader, existing, validate);
  }

  private async refresh<T>(key: string, ttlMs: number, loader: () => Promise<T>, existing?: CacheEntry, validate?: Validator<T>): Promise<CacheResult<T>> {
    try {
      const value = await loader();
      const now = this.now();
      if (validate?.(value) === NO_STORE) return { value, cached: false, stale: false, retrievedAt: new Date(now) };
      const entry: CacheEntry = { value, expiresAt: now + ttlMs, storedAt: now };
      this.memory.set(key, entry);
      if (this.store) {
        await this.store.set(key, entry).catch(() => undefined);
      }
      return { value, cached: false, stale: false, retrievedAt: new Date(now) };
    } catch (error) {
      if (existing && error instanceof ToolError && error.retryable) {
        return { value: existing.value as T, cached: true, stale: true, retrievedAt: new Date(existing.storedAt) };
      }
      throw error;
    }
  }

  private async lookup<T>(key: string, validate?: Validator<T>): Promise<CacheEntry | undefined> {
    const usable = (entry: CacheEntry) => {
      if (!validate) return true;
      try {
        return validate(entry.value as T) !== NO_STORE;
      } catch {
        return false;
      }
    };
    const hit = this.memory.get(key);
    if (hit) {
      if (usable(hit)) return hit;
      this.memory.delete(key);
      return undefined;
    }
    if (!this.store) return undefined;
    const persisted = await this.store.get(key).catch(() => undefined);
    // Validate before the entry enters the in-memory tier.
    if (!persisted || !usable(persisted)) return undefined;
    this.memory.set(key, persisted);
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
