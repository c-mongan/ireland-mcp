# Citations and provenance

Cite a result’s `citations` entries, not the Ireland MCP homepage. Use the most specific entry supporting the claim. Show the publisher, licence and attribution, and preserve any currency, stale-cache or legal warning.

## What the fields mean

| Field | Meaning |
| --- | --- |
| `source_id`, `source`, `publisher` | The connector, its display name and the identified publisher. |
| `record_id`, `canonical_url`, `kind` | Publisher's identifier where known, the most specific link available, and its scope: `record`, `dataset`, `lookup` or `documentation`. A `lookup` can be a publisher API URL rather than a record page. A `documentation` link is not evidence that a specific record exists. |
| `licence`, `attribution` | The publisher’s reuse terms and a plain-language credit. `null` means a record licence was not stated; it is not permission to reuse. |
| `retrieved_at`, `as_of` | When the upstream evidence was retrieved, and the publisher’s date for the evidence (such as a dataset update or enactment date). Unknown dates are `null`; retrieval does not establish when the publisher updated the data. A combined lookup can report the oldest read. |
| `version`, `snippet` | Version and an excerpt of at most 25 words when supplied by the source adapter. An enacted section is not a statement of current law. |
| `citations_omitted` | How many further citations were left out to fit the output budget. The data is fitted first, then whole citations go into the space left. The first citation is always kept, in compact form (no snippet or version) if it does not fit whole. |
| `stale`, `freshness_warning` | A cached copy was served after refresh failed. A fresh retrieval can still contain old publisher data; check `as_of` and the source’s update cadence. |

Existing top-level evidence fields remain for compatibility. Normal tool results include the same citations in `structuredContent` and JSON text; `ireland_describe` also links to the MCP source resource. The ChatGPT-style `search` and `fetch` keep their established text JSON shapes and budget that payload before adding citations to `structuredContent`. If Search drops hits to fit, `structuredContent` reports `truncated`, `returned`, and `total` (hits selected before budgeting), and includes record citations only for returned hits. Search hits are pointers, not evidence that each record has been fetched, so their citations use `kind: "lookup"`; fetch a hit to get a `record` citation. A fetched document's citation details travel separately from its `metadata`, so the text JSON keeps its established fields. A fetch that reads a packaged snapshot rather than the publisher reports `retrieved_at: null` unless the snapshot records its own retrieval time. Official service links are handoffs, not incident or recall records.

## Example: CSO table metadata

Before, a lookup carried flat evidence fields. `retrieved_at` was the time of the request, even on a cache hit, and nothing said when CSO last updated the table:

```json
{
  "source": "Central Statistics Office (CSO) PxStat",
  "url": "https://data.cso.ie/table/F1001",
  "licence": "CC BY 4.0",
  "attribution": "Source: Central Statistics Office, Ireland (www.cso.ie), licensed under CC BY 4.0.",
  "retrieved_at": "2026-12-05T10:00:00.000Z",
  "cached": true
}
```

After, those fields stay for compatibility, and the result also carries a citation for fixture table F1001:

```json
{
  "source_id": "cso",
  "source": "Central Statistics Office (CSO) PxStat",
  "publisher": "Central Statistics Office, Ireland",
  "record_id": "F1001",
  "canonical_url": "https://data.cso.ie/table/F1001",
  "kind": "dataset",
  "licence": "CC BY 4.0",
  "attribution": "Source: Central Statistics Office, Ireland (www.cso.ie), licensed under CC BY 4.0.",
  "retrieved_at": "2026-12-05T10:00:00.000Z",
  "as_of": "2023-06-29T11:00:00Z"
}
```

Narrow the lookup or increase `max_tokens` if a small budget drops rows. `ireland_query` includes citations for the pages read, with each page’s retrieval time and stale state kept separate. Repeated identical citations are deduplicated. PPR results cite the annual CSVs read when provenance is available. If an older index lacks some retrieval evidence, the citations add a register `lookup` link (with `retrieved_at: null`) instead of treating one file as the whole result.

## Rechecking a citation

Open `canonical_url` on the publisher's site. To repeat a lookup, call the same `source`, `operation` and `args` through `ireland_call`. A cached answer keeps its original `retrieved_at`, so a client can see whether it got a fresh read. This server does not offer a separate validation tool.

## Design

- `envelope()` in `src/gateway/envelope.ts` builds one citation from the source's `SourceInfo` and the lookup URL. A source adapter can refine it with a record id, publisher page, `as_of` date, version or snippet (`src/gateway/citations.ts`).
- Retrieval times come from the cache layer. A cache hit or stale fallback reports when the publisher was actually read, not when the client asked.
- URLs with credentials, secret-looking query parameters (key, token, secret, signature, subscription key) or any fragment other than a plain anchor are never used as a citation link. The citation falls back to the source homepage and `kind: "documentation"`.
- Links taken from publisher data (search hits, fetched documents) are kept only on the source's own host (its homepage host or a subdomain of it) or a host the source declares in `citationHosts`. A shared parent domain such as europa.eu is not enough. Where an adapter can build the link from a validated id (TED publication numbers, Kohesio project ids, CKAN URL names), it does. A link that is just the source homepage is marked `documentation`.
- A lookup cites only the record that was asked for. If the publisher returns a different record (a looser TED, Oireachtas, CKAN or Pobal match, a CSO response naming another table, an EPA waterbody with another code), the call fails rather than citing it. TED citation links are built from the matched publication number, not from links in the notice.
- Snippets are cut to 25 words or 320 characters. The cut never splits a word.
- The data and legacy evidence get the same output budget they had before citations existed, so a lookup never returns less data than it used to. The new evidence fields come afterwards: the freshness warning whole, then whole citations in the space left, and surplus entries are counted in `citations_omitted`. A citation is never cut in half, and one is always kept, in compact form if needed, so a response can exceed its budget by that one compact citation. `ireland_query` rows follow the same rule. For `search` and `fetch`, the text JSON keeps its legacy budget and citations go only into `structuredContent`, in the room the text leaves; at a very small budget that can be none, with all of them counted in `citations_omitted`.

## Scope

This server keeps to thin lookups of public data, each with its own citation: a link to the record, record id, licence, attribution, retrieval and publisher dates, a stale-cache warning (`stale`, `freshness_warning`) and a snippet of at most 25 words.

## Offline verification

Run `npm run eval:citations` to replay publisher fixtures. This checks exact citation links, attribution, separate retrieval and publisher dates, and compatibility with text-only clients. It does not check hosted reachability. `npm test` also checks the citation contract on every successful fixture tool call (see `test/helpers/callTool.ts`).
