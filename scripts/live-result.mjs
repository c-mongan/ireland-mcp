// Shared acceptance checks for live MCP results. A successful transport is not proof of valid data.
import { operationContracts } from "./live-contracts.mjs";

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const array = (value) => Array.isArray(value);

// Typed tools omit operation tags. Only their explicit callers can waive that requirement.
export function assessResult(result, label = "", { requireOperationTag = true } = {}) {
  let body;
  try { body = JSON.parse(result?.content?.find((part) => part.type === "text")?.text ?? ""); }
  catch { return { status: "FAIL", body: {}, reason: "Missing or invalid JSON tool result." }; }
  const fail = (reason) => ({ status: "FAIL", body, reason });
  if (!object(body)) return fail("Tool result must be a JSON object.");
  const [requestedSource, requestedOperation] = label.includes("/") ? label.split("/") : [];
  if (requestedOperation && body.operation !== undefined && body.operation !== requestedOperation) {
    return fail("Result does not identify the requested operation.");
  }
  for (const [field, expected] of [["ireland/source", requestedSource], ["ireland/operation", requestedOperation]]) {
    if (expected && result._meta?.[field] !== undefined && result._meta[field] !== expected) {
      return fail(`Conflicting result metadata: ${field}.`);
    }
  }
  if (result.isError) {
    const code = body.error?.code;
    if (["nta", "logainm"].includes(requestedSource) && code === "NOT_CONFIGURED") return { status: "NOT_CONFIGURED", body };
    if (label.startsWith("kohesio/") && code === "UPSTREAM_DOWN" && /HTTP 403/.test(body.error?.message ?? "")) {
      return { status: "HOSTED_BLOCKED", body };
    }
    return fail(body.error?.message ?? "Tool returned an error.");
  }
  if (body.error) return fail("Error payload was not marked isError.");
  if (label === "ireland_catalogue") {
    return array(body.domains) && body.domains.length > 0 ? { status: "PASS", body } : fail("Missing catalogue domains.");
  }
  if (label === "ireland_about") {
    return nonempty(body.name) && array(body.sources) && body.sources.length > 0 ? { status: "PASS", body } : fail("Missing server/source details.");
  }
  if (label === "ireland_describe") {
    return nonempty(body.operation) && object(body.input_schema) && object(body.call) ? { status: "PASS", body } : fail("Missing operation schema.");
  }
  if (label === "search") {
    return array(body.results) && body.results.length > 0 && body.results.every((row) => nonempty(row.id) && nonempty(row.title) && nonempty(row.url))
      ? { status: "PASS", body } : fail("Search sample lacks identified results.");
  }
  if (label === "fetch") {
    return [body.id, body.title, body.text, body.url].every(nonempty) ? { status: "PASS", body } : fail("Fetch sample lacks document content.");
  }
  for (const field of ["source", "url", "licence", "attribution", "retrieved_at"]) {
    if (!nonempty(body[field])) return fail(`Missing evidence field: ${field}.`);
  }
  if (!Number.isFinite(Date.parse(body.retrieved_at))) return fail("Invalid retrieval timestamp.");
  if (typeof body.cached !== "boolean" || typeof body.truncated !== "boolean") return fail("Missing cache/truncation flags.");
  if (body.stale !== undefined && typeof body.stale !== "boolean") return fail("Invalid stale flag.");
  const citationProblem = citationContractProblem(body.citations);
  if (citationProblem) return fail(citationProblem);
  if (requestedOperation && requireOperationTag && body.operation === undefined) {
    return fail("Result does not identify the requested operation.");
  }
  const data = body.data;
  if (!array(data) && (!object(data) || Object.keys(data).length === 0)) return fail("Missing domain data.");
  const operation = body.operation ?? (!requireOperationTag ? requestedOperation : undefined) ?? (label === "nearby" ? "nearby" : undefined);
  const check = Object.hasOwn(operationContracts, operation) ? operationContracts[operation] : undefined;
  if (!check || !check(data)) return fail(`Domain sample failed its acceptance check: ${operation ?? "unknown operation"}.`);
  if (["nearby", "ireland_snapshot"].includes(operation) && Object.values(data).some((value) => object(value) && value.error)) {
    return { status: "DEGRADED", body, reason: "A combined-source section is unavailable." };
  }
  if (operation === "groundwater_vulnerability_at" && (data.status === "incomplete" || body.truncated === true)) {
    return { status: "DEGRADED", body, reason: "GSI transfer limits do not prove complete point coverage." };
  }
  if (body.stale === true) return { status: "DEGRADED", body, reason: "Stale cache is not fresh live proof." };
  return { status: "PASS", body };
}

const isoOrNull = (value) => value === null || (nonempty(value) && Number.isFinite(Date.parse(value)));

/** Every live data result needs at least one public citation link with licence, attribution and both date fields. */
export function citationContractProblem(citations) {
  if (!array(citations) || citations.length === 0) return "Missing citations.";
  for (const c of citations) {
    if (!object(c)) return "Invalid citation.";
    let url;
    try { url = new URL(c.canonical_url); } catch { return "Citation lacks a canonical URL."; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "Citation URL is not a public link.";
    if (!("licence" in c) || (c.licence !== null && !nonempty(c.licence))) return "Citation lacks a licence field.";
    if (!nonempty(c.attribution)) return "Citation lacks attribution.";
    if (!("retrieved_at" in c) || !isoOrNull(c.retrieved_at) || !("as_of" in c) || !isoOrNull(c.as_of)) return "Citation dates are missing or invalid.";
  }
  return undefined;
}
