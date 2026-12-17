/** A short, contiguous source excerpt, with whitespace folded for display. */
export function quotePrefix(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const words = text.normalize("NFC").trim().split(/\s+/u).slice(0, 25);
  while (words.join(" ").length > 320) words.pop();
  return words.join(" ") || undefined;
}

/** A cache hit or stale fallback keeps the original read time, not the request time. */
export function snapshotEvidence(result: { retrievedAt: Date; stale: boolean }) {
  return { retrieved_at: result.retrievedAt.toISOString(), stale: result.stale };
}
