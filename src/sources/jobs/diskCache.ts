import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface Entry<T> {
  key: string;
  expiresAt: number;
  value: T;
}

const fileFor = (dir: string, key: string) => join(dir, `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);

/** Reads a fresh entry from the optional on-disk cache (JOBS_CACHE_DIR). Missing, expired or unreadable entries are a miss. */
export async function readDisk<T>(dir: string | undefined, key: string, now: number): Promise<T | undefined> {
  if (!dir) return undefined;
  try {
    const entry = JSON.parse(await readFile(fileFor(dir, key), "utf8")) as Entry<T>;
    return entry.key === key && entry.expiresAt > now ? entry.value : undefined;
  } catch {
    return undefined;
  }
}

/** Writes an entry with its expiry. Failures are ignored: the disk cache is an optimisation, never a requirement. */
export async function writeDisk<T>(dir: string | undefined, key: string, value: T, expiresAt: number): Promise<void> {
  if (!dir) return;
  try {
    await mkdir(dir, { recursive: true });
    const file = fileFor(dir, key);
    await writeFile(`${file}.tmp`, JSON.stringify({ key, expiresAt, value } satisfies Entry<T>));
    await rename(`${file}.tmp`, file);
  } catch {
    // Read-only or missing directory: carry on with the in-memory cache.
  }
}
