# Guidance for contributors and coding agents

Ireland MCP is a read-only Model Context Protocol server for Irish public data.
See [CONTRIBUTING.md](CONTRIBUTING.md) for the full contributor guide.

## Commands

Node 22.12 or later.

```bash
npm ci
npm run typecheck
npm run lint
npm test                 # unit tests replay fixtures, no network
npm run build
npm run inspector:check  # MCP conformance via the Inspector CLI (after build)
npm run dev:http         # local server on http://localhost:7071
npm run legal:check      # legal corpus package checks
```

`npm run live:sanity` and `npm run live:all` call real upstream services. Run
them by hand; they are not part of PR CI (the nightly live-smoke workflow runs
`live:sanity`).

## Layout

- `src/gateway/`: envelope, errors, caching and tool definition helpers
- `src/sources/<id>/`: one module per upstream source, with fixtures and tests
- `src/registry.ts`: registers source modules
- `packages/irish-legal-mcp/`: optional legal and Citizens Information pilot corpus
- `web/`: static site; `storybook/`: component previews
- `skills/`: packaged user-facing skills; `infra/`: Azure infrastructure as code
- `docs/`: deployment, operations and evidence notes

## Where to look

Start with [docs/architecture/README.md](docs/architecture/README.md) for the
component map, request data flow, diagrams and known gaps.

| Task | Start here |
| --- | --- |
| HTTP entry, origin and body limits | `src/functions/mcp.ts` |
| Streamable HTTP, rate limit, 405s | `src/gateway/httpHandler.ts`, `src/gateway/rateLimit.ts` |
| Default tools, `ireland_call`, `runTool` | `src/gateway/server.ts` |
| Typed toolsets (`?toolsets=`, `/mcp/x/{source}`) | `src/gateway/toolsets.ts` |
| `search`, `fetch`, `nearby`, place resolution | `src/cross/` |
| `ireland_query` tables and pipeline | `src/gateway/query.ts`, `src/gateway/table.ts` |
| Cache, stale fallback, persistent table | `src/gateway/cache.ts`, `src/gateway/tableStore.ts`, `src/gateway/context.ts` |
| Timeouts, retry, circuit breakers | `src/gateway/http.ts`, `src/gateway/upstreamBudget.ts` |
| Envelope, list bounds, token budget, errors | `src/gateway/envelope.ts`, `src/gateway/errors.ts` |
| A specific publisher | `src/sources/<id>/index.ts` and its test and fixtures |
| CKAN, ArcGIS, CSV and XLSX helpers | `src/sources/ckan/`, `src/sources/arcgis/`, `src/sources/shared/` |
| Health checks | `src/functions/healthz.ts`, `src/gateway/deepHealth.ts` |
| Telemetry and privacy | `src/gateway/otel.ts`, `src/gateway/posthog.ts`, `src/gateway/privacy.ts`, `PRIVACY.md` |
| Azure resources | `infra/service.bicep`, `infra/main.bicep` |
| CI and deploy | `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, `scripts/deploy-zip.sh` |
| Website and playground | `web/app.js` (read `web/AGENTS.md` first) |

`src/registry.ts` is the only wiring point for sources. After changing
sources or tools, run `npm run counts` to refresh the generated counts.

## Conventions

- Tools are read-only, named `{source}_{verb}`, and return an evidence envelope
  with source, URL, licence, attribution and retrieval time.
- Bound every list and throw `ToolError` with a hint. Never build an upstream
  URL from a user-supplied host.
- Write the failing test first for new behaviour.
- Preserve source attribution and legal-currentness warnings.
- Do not claim live coverage, deployment or passing checks without evidence.
- Never commit secrets, tokens, subscription IDs or personal paths.
- If a check cannot run locally (missing dependency, restricted sockets), say so
  rather than skipping it silently.

CI enables `LEGAL_SOCKET_TESTS=1` and runs lint, typecheck, tests, the build and
the Inspector conformance check.

## Reviewing a new source

- Use fixed official URLs, bounded reads and explicit response validation. An
  empty or malformed response must not become valid zero data or enter the cache.
- Preserve publisher attribution, reporting dates, retrieval dates, missing
  values, stale state and transfer-limit flags. A local or fixture check is not
  hosted verification.
- Add a bounded case to `scripts/live-sanity.mjs` (environment-gated if it
  needs an operator key).
