import { fileURLToPath } from "node:url";
import { createContext } from "../../src/gateway/context.js";
import type { SourceModule, ToolContext } from "../../src/gateway/module.js";
import { runTool } from "../../src/gateway/server.js";
import { parseToolText } from "./fakeFetch.js";
import type { FetchLike } from "../../src/gateway/http.js";

export interface ToolCallOutcome<T> {
  ok: boolean;
  body: T;
}

export async function callTool<T = any>( // eslint-disable-line @typescript-eslint/no-explicit-any
  module: SourceModule,
  name: string,
  args: unknown,
  contextOrFetch: ToolContext | FetchLike,
  env: Record<string, string | undefined> = {}
): Promise<ToolCallOutcome<T>> {
  const tool = module.tools.find((t) => t.name === name);
  if (!tool) throw new Error(`No tool ${name}`);
  const ctx = typeof contextOrFetch === "function" ? createContext({ fetch: contextOrFetch, env }) : contextOrFetch;
  const result = await runTool(tool, module.info.id, args, ctx);
  if (!result.isError) assertCitationContract(result.structuredContent, `${module.info.id}/${name}`);
  return { ok: !result.isError, body: parseToolText<T>(result) };
}

export function fixturePath(metaUrl: string, name: string): string {
  return fileURLToPath(new URL(`./fixtures/${name}`, metaUrl));
}

const isoOrNull = (v: unknown) => v === null || (typeof v === "string" && Number.isFinite(Date.parse(v)));

/**
 * Every successful lookup must carry at least one resolvable citation: an absolute public link with no
 * credentials, a licence field (null only when the publisher states none), attribution, and both dates present.
 */
export function assertCitationContract(structured: unknown, label: string): void {
  const fail = (why: string) => { throw new Error(`Citation contract (${label}): ${why}`); };
  const citations = (structured as { citations?: unknown } | undefined)?.citations;
  if (!Array.isArray(citations) || citations.length === 0) fail("no citations");
  for (const c of citations as Array<Record<string, unknown>>) {
    let url: URL | undefined;
    try { url = new URL(String(c.canonical_url)); } catch { fail(`bad canonical_url ${String(c.canonical_url)}`); }
    if (!/^https?:$/.test(url!.protocol) || url!.username || url!.password) fail(`non-public canonical_url ${url!.href}`);
    if (!("licence" in c) || (c.licence !== null && (typeof c.licence !== "string" || !c.licence.trim()))) fail("licence missing");
    if (typeof c.attribution !== "string" || !c.attribution.trim()) fail("attribution missing");
    if (!("retrieved_at" in c) || !isoOrNull(c.retrieved_at)) fail("retrieved_at missing or invalid");
    if (!("as_of" in c) || !isoOrNull(c.as_of)) fail("as_of missing or invalid");
    if (typeof c.snippet === "string" && c.snippet.split(/\s+/).length > 25) fail("snippet over 25 words");
  }
}
