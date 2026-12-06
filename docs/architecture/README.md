# Ireland MCP architecture map

A navigable map of how Ireland MCP turns an assistant's question into a cited
answer from official Irish public data. It is written for contributors and
coding agents. Every claim below points at the file that implements it.

- Narrative walkthrough and older draw.io diagrams: [`../architecture.md`](../architecture.md)
- Contributor workflow: [`../../CONTRIBUTING.md`](../../CONTRIBUTING.md)
- Quick agent rules: [`../../AGENTS.md`](../../AGENTS.md)

Counts in this page come from [`../counts.json`](../counts.json) and
[`src/registry.ts`](../../src/registry.ts) as of 2026-12-06. Regenerate counts
with `npm run counts`.

## Diagrams

Each diagram has a Mermaid source (`.mmd`, the source of truth) and a rendered
SVG. GitHub renders the SVGs below.

| Diagram | What it shows | Source |
| --- | --- | --- |
| [System overview](overview.svg) | Clients, hosts, gateway, sources, storage, telemetry | [`overview.mmd`](overview.mmd) |
| [Request data flow](request-dataflow.svg) | One `tools/call` from assistant to cited answer, including cache, retry and stale paths | [`request-dataflow.mmd`](request-dataflow.mmd) |
| [Tool surface](tool-surface.svg) | The 9 default tools and how each reaches a source operation | [`tool-surface.mmd`](tool-surface.mmd) |
| [Sources by domain](sources.svg) | The 39 registered sources grouped by declared `domain` | [`sources.mmd`](sources.mmd) |
| [Delivery](delivery.svg) | CI, deploy, site publishing, registry release and monitoring | [`delivery.mmd`](delivery.mmd) |

### System overview

![Ireland MCP system overview](overview.svg)

### Request data flow

![One tools/call from assistant to cited answer](request-dataflow.svg)

To re-render after editing a `.mmd` file (needs Chrome or Puppeteer's browser):

```bash
npx -y @mermaid-js/mermaid-cli@11 -i docs/architecture/overview.mmd -o docs/architecture/overview.svg -b white
```

## Components

| Component | Key files | Responsibility |
| --- | --- | --- |
| HTTP host | `src/functions/mcp.ts` | Azure Function routes `/mcp` and `/mcp/x/{source}`. Rejects disallowed browser origins (403) and bodies over 256 KB (413), then hands a web `Request` to the gateway. Flushes PostHog before returning. |
| stdio host | `src/cli.ts` | `npx ireland-mcp` entry. Same server over `StdioServerTransport`. Reads `--toolsets` or `IRELAND_MCP_TOOLSETS`. |
| Other functions | `src/functions/healthz.ts`, `pprTimer.ts`, `legalTimer.ts`, `legalChat.ts`, `redirect.ts` | `/healthz` (release stamp; `?deep=1` probes each source via `src/gateway/deepHealth.ts`), daily PPR index build (03:15), daily legal sync (03:40), `/legal` UI and API, site alias redirect. |
| Streamable HTTP | `src/gateway/httpHandler.ts` | Stateless `WebStandardStreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, JSON responses). OPTIONS returns 204; any other non-POST method returns 405. Charges each JSON-RPC batch message against the rate limiter. |
| Rate limit, CORS, headers | `src/gateway/rateLimit.ts`, `origin.ts`, `securityHeaders.ts` | In-memory per-instance limit (`RATE_LIMIT_PER_MINUTE`, default 60) keyed by a hashed client key. `MCP_ALLOWED_ORIGINS` allowlist. |
| Registry | `src/registry.ts` | `sourceModules` array (39 modules; `irish-legal` adds more only when `LEGAL_ENABLED=true`). `appModules()` adds the synthetic `cross` module. |
| MCP server | `src/gateway/server.ts` | `buildServer()` per request: 5 meta tools, raw `search`/`fetch`, pinned tools, typed tools for enabled toolsets, `ireland://sources/{id}` resources and 3 prompts. `runTool()` validates with zod, calls the handler, emits telemetry and applies the token budget. |
| Toolsets | `src/gateway/toolsets.ts` | Parses `?toolsets=a,b`, `/mcp/x/{source}` and `all`. Unknown ids raise `UnknownToolsetError`. |
| Catalogue and cards | `src/gateway/catalogue.ts`, `cards.ts` | Operation listing for `ireland_catalogue` and `ireland_describe`, and per-source dataset cards. |
| Server-side query | `src/gateway/query.ts`, `table.ts`, `expr.ts` | `ireland_query`: a typed JSON pipeline (filter, join, union, derive, aggregate, select, sort, limit, rank, pct_of_total, distinct). No code evaluation. Tables are capped at 10,000 rows, 25 pages, 64 columns and 2,000 characters per cell. |
| Cross tools | `src/cross/index.ts`, `resolvePlace.ts`, `crosswalk.ts` | `search` and `fetch` fan out to searchable sources. `nearby` and `ireland_resolve_place` are pinned. `ireland_snapshot` and `list_sources` are cross operations. |
| Tool context | `src/gateway/context.ts` | `createContext()` wires `HttpClient`, `TieredCache` (500 entries) and upstream budgets. `cachedJson`/`cachedText` key by method, URL and body, and wrap each read in an OpenTelemetry span. |
| Cache | `src/gateway/cache.ts`, `tableStore.ts` | Memory LRU (100 MB total, 40 MB per entry) in front of the `mcpcache` Azure Table. Coalesces concurrent identical loads. A source `validate` returning `NO_STORE` keeps a value out of the cache. Values over 30,000 characters are not persisted to the table. |
| Upstream client | `src/gateway/http.ts`, `upstreamBudget.ts` | 10 s default timeout, 5 MiB default body cap, one jittered retry on transient failures, 429 handling with `retryAfterSeconds`. Per-source concurrency 8, circuit breaker opens after 5 consecutive failures for 30 s. |
| Envelope and errors | `src/gateway/envelope.ts`, `errors.ts` | `envelope()` adds source, url, licence, attribution, `retrieved_at`, `cached`, `stale`, `truncated`. `bound()` caps lists (default 50, max 500). `applyBudget()` trims to `max_tokens` (default 2,000, max 8,000). `ToolError` carries a code and hint. |
| Source adapters | `src/sources/<id>/index.ts` | One module per publisher with `info`, `summary`, `domain`, `coverage`, `card`, `tools`, and optional `search`/`fetchById`. Fixtures and tests live beside it. |
| Shared factories | `src/sources/ckan/factory.ts`, `arcgis/client.ts`, `shared/csv.ts`, `shared/xlsxZip.ts` | Reused by data.gov.ie, Smart Dublin, CRO, NCSE, Kohesio, census areas, planning, heritage, environment sites, council budgets and PayGap. |
| Telemetry | `src/gateway/otel.ts`, `mcpTelemetry.ts`, `posthog.ts`, `privacy.ts` | Off unless configured. OpenTelemetry to Azure Monitor when `APPLICATIONINSIGHTS_CONNECTION_STRING` is set. PostHog only when `IRELAND_MCP_POSTHOG_ENABLED=true` with an allowed host and key. Labels are allowlisted; argument values are not sent. See [`../observability.md`](../observability.md). |
| Legal corpus | `packages/irish-legal-mcp/src/`, `src/sources/irish-legal/` | Optional beta. Policy-gated ingestion, file or blob store, search and fetch with currentness warnings. |
| Website | `web/app.js`, `web/index.html`, `web/staticwebapp.config.json` | Static site and playground at irishopendata.ie. The playground posts JSON-RPC to `https://mcp.irishopendata.ie/mcp`. See [`../../web/AGENTS.md`](../../web/AGENTS.md). |
| Storybook | `storybook/` | Fixed-data component previews, published through Chromatic. |
| Skills and evals | `skills/`, `evals/` | Packaged agent skills that call `ireland_call`; promptfoo and multistep evals of tool selection. |
| Infrastructure | `infra/main.bicep`, `service.bicep`, `availability.bicep`, `production-domains.bicep`, `dns-zone.bicep`, `budget.bicep` | Flex Consumption plan, function app with system identity, storage (blobs, `mcpcache` table) with role assignments, Log Analytics and App Insights, optional Key Vault for the NTA key, availability tests, custom domains, cost budget. |
| Ops scripts | `scripts/` | `dev-http.mjs`, `inspector-check.mjs`, `check-mcp.mjs`, `live-sanity.mjs`, `live-all-ops.mjs`, `deploy-zip.sh`, `counts.mjs`. |

## Request data flow

1. **Client.** An assistant sends a JSON-RPC `tools/call` over Streamable HTTP
   (`POST /mcp`) or stdio.
2. **Host guard** (`src/functions/mcp.ts`). Origin allowlist, then a 256 KB body
   cap counted in UTF-8 bytes.
3. **Transport** (`src/gateway/httpHandler.ts`). Rate limit, then a fresh
   stateless MCP server from `createAppServer()`.
4. **Dispatch** (`src/gateway/server.ts`). `ireland_call` finds the
   `(source, operation)` pair. Typed tools dispatch directly. `search`, `fetch`
   and `nearby` fan out in `src/cross/index.ts`. `ireland_query` loads table
   handles through the same operations.
5. **Validation.** `runTool()` parses arguments with the tool's zod schema.
   Failures return `BAD_ARGS` with the schema and an example.
6. **Adapter.** The handler builds a URL from a fixed official base. It never
   accepts a user-supplied host.
7. **Cache.** `ctx.cachedJson`/`cachedText` (or `ctx.cache.getOrLoad` around
   `ctx.http.bytes` for zip, xlsx and large indexes in NTA, PPR, PayGap, GSI,
   TFI, Fáilte Ireland, Logainm and council budgets). A fresh hit skips the
   network.
8. **Upstream.** Budgeted fetch with timeout, size cap, breaker and one retry.
   A validated response is stored in memory and, if small enough, in the table.
9. **Failure.** If the refresh fails and an expired entry exists, it is served
   with `stale: true`. Otherwise the tool returns `isError` with a `ToolError`
   code such as `UPSTREAM_DOWN` and a hint.
10. **Answer.** The handler wraps data in the evidence envelope. `applyBudget`
    trims to `max_tokens` and marks truncation. The result goes back as text
    plus `structuredContent`, with `_meta` naming the source and operation.

## Tool surface

The default `tools/list` has 9 tools. This is enforced by
`src/gateway/surface.test.ts`.

| Tool | Kind | Purpose |
| --- | --- | --- |
| `ireland_catalogue` | meta | List sources and operations, optionally by domain |
| `ireland_describe` | meta | Schema and example for one operation |
| `ireland_call` | meta | Run any of the 94 operations |
| `ireland_query` | meta | Filter, join and aggregate whole tables on the server |
| `ireland_about` | meta | Licences, coverage and limits |
| `search`, `fetch` | raw cross | ChatGPT connector contract; ids are `<source>:<key>` |
| `nearby`, `ireland_resolve_place` | pinned cross | What is at a point; resolve a place to every geography code |

Typed per-source tools (101 in total with `?toolsets=all`) appear only when a
client asks for them.

## Implemented, verified and designed

| Status | What | Evidence |
| --- | --- | --- |
| Implemented and unit-tested | Gateway, cache, budgets, query engine, 39 adapters, cross tools | Vitest suites beside each file replay recorded fixtures with no network |
| Conformance-checked in CI | Tool names, descriptions, schemas, `list_sources` | `npm run inspector:check`, `npm run check:mcp` in `.github/workflows/ci.yml` |
| Checked against live upstreams nightly | A bounded case per source | `.github/workflows/live-smoke.yml` runs `npm run live:sanity`; failures open an issue |
| Checked on deploy | Deployed `/healthz` release equals the commit SHA, then `check:mcp` against the endpoint | `.github/workflows/deploy.yml` |
| Hosted but limited | `nta` and `logainm` need operator keys and return `NOT_CONFIGURED` without them | `docs/counts.json` (`hosted_limited`) |
| Optional, off by default | Legal corpus, OpenTelemetry export, PostHog metrics | `LEGAL_ENABLED`, `APPLICATIONINSIGHTS_CONNECTION_STRING`, `IRELAND_MCP_POSTHOG_ENABLED` |

This page was produced by static analysis of the repository. It does not
itself verify the hosted service.

## Run and test

```bash
npm ci
npm run typecheck && npm run lint
npm test                 # fixtures only, no network
npm run build
npm run inspector:check  # MCP conformance after build
npm run dev:http         # http://localhost:7071/mcp
npm run stdio            # stdio server from dist/
npm run live:sanity      # real upstream calls; run by hand
npm run check:ui         # Storybook and Playwright checks for web changes
```

## Add a source

Follow [`CONTRIBUTING.md`](../../CONTRIBUTING.md#add-a-source) "Add a source". In short:

1. Confirm the publisher's licence permits reuse and record its attribution.
2. Create `src/sources/<id>/index.ts` exporting a `SourceModule`. Use a fixed
   official base URL, `ctx.cachedJson`/`cachedText` with a `validate` check,
   `bound()` for lists and `envelope()` for results. Throw `ToolError` with a hint.
3. Record trimmed fixtures in `src/sources/<id>/fixtures/` and write the test
   first.
4. Add the module to `sourceModules` in `src/registry.ts`. Operations,
   toolsets and `ireland://sources/{id}` resources are derived from it.
5. Add a bounded case to `scripts/live-sanity.mjs`, `NOTICE` attribution, a
   README row and web directory metadata in `web/app.js`. Run `npm run counts`.

## Known gaps

Open issues and structural limits as of 2026-12-06:

| Gap | Effect | Tracking |
| --- | --- | --- |
| Nightly live smoke failing | World Bank Data360 and the EU Publications Office timed out on 2026-12-06 | [#173](https://github.com/c-mongan/ireland-mcp/issues/173) |
| Fáilte Ireland export exceeds the table cache cap | Cold instances have no snapshot during an upstream outage | [#150](https://github.com/c-mongan/ireland-mcp/issues/150) |
| EirGrid stale chart served before the empty-chart retry | A stale chart can be served when a fresh one may be available | [#149](https://github.com/c-mongan/ireland-mcp/issues/149) |
| CIB and civic-directory refresh lacks a drift check | Licence or data drift is not detected automatically | [#151](https://github.com/c-mongan/ireland-mcp/issues/151) |
| Rate limit counted per Functions instance | One client can reach about 60 × `MAX_INSTANCE_COUNT` (default 10) requests a minute | Documented in [`../deploy.md`](../deploy.md) |
| Persistent cache values capped at 30,000 characters | Larger results are memory-only and lost on a cold start | `src/gateway/tableStore.ts` |
| No deployment slots | A deploy goes straight to production; rollback is a redeploy | `.github/workflows/deploy.yml` |
| NTA and Logainm need operator keys | Those sources are limited on hosts without keys | `docs/counts.json` |
