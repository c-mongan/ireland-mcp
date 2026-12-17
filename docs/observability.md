# Usage metrics and service health

Ireland MCP keeps service health and product usage separate. Azure Monitor provides service traces and upstream timings. PostHog counts selected actions and completed source operations. Chromatic compares rendered Storybook states. These tools provide different evidence; none proves that a public source is correct.

```text
Source operation → safe scalar event → bounded queue → PostHog dashboard
Browser opt-in   → known action      → bounded capture → PostHog dashboard
Storybook state  → screenshot        → Chromatic visual review
```

## PostHog setup

Use a dedicated Ireland MCP project. Enable **Discard IP data** in that project. The event payload also sets `$geoip_disable: true`, `$ip: "0.0.0.0"`, and `$process_person_profile: false`. No person profiles or user accounts are identified.

Configure the Azure Function with:

| Setting | Value |
| --- | --- |
| `IRELAND_MCP_POSTHOG_ENABLED` | `true` enables capture. All other values disable it. |
| `IRELAND_MCP_POSTHOG_KEY` | The project's ingestion token. Use the deployment secret/configuration path. |
| `IRELAND_MCP_POSTHOG_HOST` | `https://eu.i.posthog.com` or `https://us.i.posthog.com`, matching the project region. |
| `IRELAND_MCP_TELEMETRY` | `off` disables structured tool logs and PostHog capture. |

When the combined `search` tool returns partial results, it writes one `search_sources` log line with each source's outcome (`ok`, `failed` or `timeout`) by source id. The query is not logged. `IRELAND_MCP_TELEMETRY=off` also disables this line.

PostHog stays off if any required setting is absent or invalid. The CLI does not configure this integration; the Azure MCP entry point supplies the known source and operation labels from its registry.

ZIP deployment preserves existing Function settings. If you provision the environment again, pass these settings through the secure `additionalAppSettings` parameter in `infra/main.bicep`. Its empty default does not preserve settings added through the Azure CLI. Keep the ingestion token in the existing private deployment configuration, outside Git.

For the website, `/analytics-config.json` contains `{ "enabled": false }` by default. The deployment process can replace this with `enabled: true`, the project's public ingestion `token`, and its exact `host`. Optional `release` uses the same commit validation. The ingestion token can only submit events. Do not put a personal API key in this file. Both official ingestion hosts are in the site's content security policy.

Each page load sends one anonymous `ireland_page_viewed` event with a fresh random id that is never stored or reused; Do Not Track and Global Privacy Control suppress it. Visitors must select **Enable usage metrics** before any other website event is sent. This choice lasts for the open page only. A reload resets the choice and creates a new random identity after the next opt-in. The module uses no analytics cookies, local storage, or session storage. DNT and Global Privacy Control override the choice. **Disable usage metrics** stops capture and cancels pending requests. Existing events cannot be recalled.

The browser sends the page-view request to PostHog on load (unless DNT or GPC is on) and other events only after opt-in. Both go directly to PostHog. PostHog receives the network connection and its IP address; the project setting controls IP removal from stored events. The site's referrer policy prevents page URL disclosure. Apart from the page view's fixed labels, the browser sends no URL, referrer, browser metadata, user-entered label, query arguments, result, error message, header, or account identifier in the event payload. No SDK, automatic event capture, session replay, or remote script is loaded.

## Event contract

All events have `schema_version: 1`, `surface: mcp|web`, and the three privacy properties described above. Optional `release_commit` links the deployed change to its Chromatic review. Website configuration supplies a validated commit. Backend events use only the revision embedded in the ZIP package; a runtime `IRELAND_MCP_RELEASE` setting cannot override it. Unknown labels become `_OTHER`. The event builder selects each property; it does not copy arbitrary objects.

| Event | Allowed product properties |
| --- | --- |
| `ireland_mcp_tool_completed` | `source`, `operation`, `outcome: ok|error`, `duration_ms`, optional Boolean `cached` and `stale`, optional `error_code`, Boolean `synthetic`, `channel: client|playground` |
| `ireland_mcp_client_connected` | `client: claude|claude-code|chatgpt|codex|cursor|windsurf|copilot-cli|vscode|gemini|inspector|monitor|other|unknown`, `protocol` (date-shaped or `_OTHER`), Boolean `synthetic` |
| `ireland_page_viewed` | `path: /|_OTHER`, `referrer: direct|internal|google|bing|duckduckgo|github|reddit|x|linkedin|hn|chatgpt|claude|other`, `utm_source` label, `viewport: mobile|tablet|desktop` |
| `ireland_query_started` | `source`, `operation` |
| `ireland_query_completed` | `source`, `operation`, `outcome: ok|error`, `duration_ms` |
| `ireland_result_action` | `source`, `operation`, `action: inspect_raw|open_source|connect` |
| `ireland_install_action` | `client: vscode|cursor|claude|chatgpt|copilot|gemini|windsurf|generic|endpoint`, `action: select|copy|open` |
| `ireland_theme_changed` | `theme: light|dark` |

The backend accepts labels from the deployed source registry. The website accepts labels from its maintained static catalogue. Valid error codes are `UPSTREAM_DOWN`, `NOT_FOUND`, `BAD_ARGS`, `RATE_LIMITED`, `NOT_CONFIGURED`, and `_OTHER`. Durations are rounded to whole milliseconds and limited to 0–120,000 ms. Backend capture covers executed source tools; it does not count every HTTP request or rejected request.

The website records `ireland_query_started` once when a visitor submits valid query arguments, before the request begins. It records result actions only after a visitor selects a control for the displayed result. `inspect_raw` opens the raw response; `open_source` selects its public source link; `connect` selects its connection control. These events use the displayed result's source and operation, not later edits to the query form. An invalid result action is rejected. No source URL or response content is included.

Query attempts, technical success, and result actions are candidate measures of first use. They do not establish that the result answered a visitor's question. `connect` does not prove a successful MCP connection. See [product validation](product-validation.md) for the hypothesis and evidence limits. The added events preserve `schema_version: 1` and all existing event properties.

## Delivery limits and interpretation

Exclude synthetic handshakes and the `monitor` client label when reviewing possible adoption. The label covers known automated checks such as MCPBeat, Glimind and HostedMCP. It relies on the name supplied at connection time. Older events retain their original labels. Other connections can still be automated.

Count successful operations separately by channel. The server does not link handshakes to later calls. For website traffic, `direct` means the browser supplied no referrer. Use a supported `utm_source` label on links you distribute.

Backend capture stores at most 50 events in memory. The Azure handler awaits a flush before it returns. A flush sends at most two batches, with a 250 ms transport deadline per batch and a 500 ms total budget. Concurrent invocations share an active flush. Capture itself does not wait for the network. Failures, full queues, interrupted workers, and short deadlines can drop events. No retry or durable queue is used. An unavailable analytics endpoint must not fail a source query.

If a flush loses events, it emits at most one local `posthog_delivery` summary. Its fixed numeric fields are `attempted_count`, `http_accepted_count`, `dropped_http_count`, `dropped_network_count`, `dropped_timeout_count`, and `dropped_queue_full_count`. Queue-full counts are capped at 1,000,000 per summary. No event, token, URL, request data, HTTP response body, or exception message enters this summary. It goes through the existing Function log path, not through PostHog, so an ingestion failure remains visible in Azure. Successful HTTP delivery means the endpoint accepted the request; it does not prove that an event became queryable. Successful flushes without loss produce no summary. `IRELAND_MCP_TELEMETRY=off` also suppresses these summaries.

A worker reset or abandoned in-memory queue can still lose events without a diagnostic. Do not treat these counters as a complete delivery guarantee.

All backend events use the fixed identity `ireland-mcp-service-aggregate`. Use **event counts**, error fractions, and latency distributions. Do not interpret this identity as a user count, session count, conversion funnel, or retention measure. Browser identities reset on reload. Page views exclude DNT and GPC requests. Other website actions require opt-in. They cannot measure all visits or the full population.

Browser capture allows at most 30 events per minute and two requests at the same time. Each request has a two-second cancellation deadline. There is no background queue or unload delivery. Failed requests are dropped without displaying their exception. Install `copy` means the clipboard accepted the configuration; install `open` means a link was selected. Neither proves installation in an MCP client.

Use Chromatic for appearance and browser tests for interaction regressions. Use PostHog to find frequent actions and failed or slow operations. Reproduce a suspected issue in the browser with test data before changing the design. Compare visual variants with Chromatic; use the safe event dimensions to assess the deployed result. Do not enable replay or raw query logging to make this comparison.

## Package release identity

`scripts/deploy-zip.sh` records the Git revision and worktree status before and after the build. If both checks show the same clean revision, it writes that commit into `dist/src/gateway/release.js` in private staging. It does not edit the source checkout or Azure settings. Dirty builds, changed revisions, and builds without Git receive no release identity. Plain builds have an untagged source default. The runtime validates the packaged value before adding it to events, and ignores stale environment release settings.

The Azure deployment workflow supplies `IRELAND_MCP_EXPECTED_REVISION` from `github.sha`. If the packaged revision does not match, or the source is dirty, the script stops before upload. A local caller can also supply this setting for an exact revision check. The website deployment keeps its separate `github.sha` configuration. Compare the two release properties to detect mismatched site and server versions.

## Verification

The backend tests check opt-in configuration, scalar projection, unknown-label redaction, queue size, network rejection, HTTP failure, cancellation, shared flush, loss-summary counts and redaction, invalid or stale release values, and `IRELAND_MCP_TELEMETRY=off`. Browser tests check opt-in/out, DNT/GPC, ephemeral identities, absent cookies/storage, query/result redaction, arbitrary-event rejection, bounded capture, and unaffected UI after analytics failure. First-use event tests check finite labels and actions, rejection of private fields and invalid actions, fixed privacy properties, and privacy settings changed after consent.

ZIP tests inspect the archived release module and verify clean, dirty, changed-source and non-Git builds. They also prove that the workflow revision check stops an invalid upload.

After deployment, read back the Function configuration without printing tokens. Verify the site's configuration by its enabled state and host only. Trigger one known source operation and one opted-in website action. Confirm their safe event properties in the dedicated PostHog project. Local mocked tests alone do not prove live ingestion.

References: [PostHog capture and batch API](https://posthog.com/docs/api/capture), [PostHog IP handling](https://posthog.com/tutorials/web-redact-properties#hiding-customer-ip-address), and the [PostHog core privacy property implementation](https://github.com/PostHog/posthog-js/blob/main/packages/core/src/posthog-core-stateless.ts).

## Separating real use from our own checks

First-party scripts (`check:mcp`, `live:all`, `live-civic`, the nightly live smoke and the
maintainer's quality loop) send `x-ireland-mcp-synthetic: 1`. Filter dashboards on
`synthetic = false` to see real use. Website playground calls arrive from this project's own site origins and are labelled
`channel: playground`. Everything else, including browser-based clients such as claude.ai, is
`channel: client`.
