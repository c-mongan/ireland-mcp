import { ToolError } from "../../gateway/errors.js";

/** Preserve the failed operation and give the caller an official alternative. */
export function accessFailure(error: unknown, site: "beaches" | "catchments"): never {
  if (!(error instanceof ToolError) || error.httpStatus !== 403) throw error;
  const hint = site === "beaches"
    ? "Check https://www.beaches.ie/ for current notices. This response does not establish swimming safety."
    : "Check https://www.catchments.ie/ for waterbody and catchment information.";
  throw new ToolError(error.code, error.message, { hint, httpStatus: 403, retryable: false });
}
