# Citations and attribution rules (shared by every Ireland MCP skill)

Use the `citations` entries in successful Ireland MCP results for the publisher, canonical link, licence, attribution and dates. For older results or text-only `search`/`fetch`, use the source evidence and links already present.

## 1. Every number carries its year and source

- Write the period the number describes **and** who published it:
  "Population 277,737 (Census 2022, CSO F1001)", not "Population 277,737".
- Live feeds: give the timestamp the tool returned, e.g. "Wind 31% of demand at 14:15 (EirGrid)".
- If the tool did not return a date, say "date not stated by source". Never invent one.

## 2. Label stale, cached or indexed data

- If a response has `stale: true`, say a stale cached copy was served. State the publisher's `as_of` date when known. `retrieved_at` dates the retrieval, not the underlying data.
- The Property Price Register is served from a periodically rebuilt index. Always write
  "PPR data as of DATE" using the newest sale date or the index date the tool reports.
- Search results (`search`) are a pointer, not evidence. Fetch the record before quoting it.

## 3. Licences and attribution lines

| Source id | Publisher | Licence | Attribution to include |
|---|---|---|---|
| `cso` | Central Statistics Office | CC BY 4.0 | Source: CSO, Ireland (www.cso.ie), CC BY 4.0 |
| `world-bank` | World Bank Open Data | CC BY 4.0 | Source: World Bank Open Data |
| `pobal` | Pobal | CC BY 4.0 | Pobal HP Deprivation Index Scores 2022 © Pobal |
| `geohive` | Tailte Éireann | CC BY 4.0 | © Tailte Éireann, CC BY 4.0. Census geographies © CSO |
| `ppr` | Property Services Regulatory Authority | PSI General Licence / CC BY 4.0 | Residential Property Price Register, PSRA |
| `met-eireann` | Met Éireann | CC BY 4.0 | Copyright Met Éireann, www.met.ie, CC BY 4.0 |
| `oireachtas` | Houses of the Oireachtas | Oireachtas (Open Data) PSI Licence | Contains Oireachtas information under the Oireachtas (Open Data) PSI Licence |
| `eu-law` | Publications Office of the European Union (Cellar) | Commission Decision 2011/833/EU reuse notice | © European Union; metadata from the Publications Office Cellar. Only the Official Journal is authentic |
| `legislation` | Office of the Attorney General (eISB) | Oireachtas (Open Data) PSI Licence (incorporates CC BY 4.0) | Contains Oireachtas information licensed under the Oireachtas (Open Data) PSI Licence; Irish Statute Book |
| `nta` | National Transport Authority | CC BY 4.0 | Contains NTA (Transport for Ireland) data, CC BY 4.0 |
| `irish-rail` | Iarnród Éireann | Irish Rail realtime API terms | Source: Irish Rail realtime API |
| `luas` | Transport Infrastructure Ireland | CC BY 4.0 | Source: TII Luas Forecasting API, CC BY 4.0 |
| `eirgrid` | EirGrid | Public information, attribution required | Source: EirGrid Smart Grid Dashboard |
| `marine` | Marine Institute | CC BY 4.0 | Source: Marine Institute Irish Weather Buoy Network, CC BY 4.0 |
| `opw-water` | Office of Public Works | CC BY 4.0 | Source: OPW, waterlevel.ie, CC BY 4.0 |
| `planning` | Department of Housing, Local Government and Heritage | CC BY 4.0 | Source: National Planning Application Database, CC BY 4.0 |
| `census-areas` | Tailte Éireann / OSi and CSO | CC BY 4.0 | Source: Census 2022 small areas, Tailte Éireann / CSO, CC BY 4.0 |
| `heritage` | National Monuments Service | CC BY 4.0 | Source: National Monuments Service SMR, CC BY 4.0 |
| `environment-sites` | National Parks and Wildlife Service | CC BY 4.0 | Source: NPWS Designated Areas, CC BY 4.0 |
| `epa` | Environmental Protection Agency Ireland | CC BY 4.0 | EPA Water Framework Directive open data |
| `cro` | Companies Registration Office | CC BY 4.0 | Companies Registration Office open data |
| `kohesio` | European Commission | EU reuse policy / CC BY 4.0 compatible | European Commission, Kohesio platform |
| `lobbying` | Standards in Public Office Commission (Lobbying.ie) | PSI General Licence | Contains data from the Register of Lobbying, © Standards in Public Office Commission, published on Lobbying.ie |
| `paygap` | PayGap.ie (Irish Gender Pay Gap Portal) | CC0 1.0 (attribution requested); employer reports keep their own terms | Source: Irish Gender Pay Gap Portal (PayGap.ie) |
| `council-budgets` | Department of Housing, Local Government and Heritage | CC BY-SA 4.0 | Source: Department of Housing, Local Government and Heritage, Local Authority and Regional Assembly Annual Budgets, CC BY-SA 4.0 |
| `ted` | Publications Office of the European Union | CC BY 4.0 (EU reuse policy) | Source: Tenders Electronic Daily (TED), Publications Office of the EU |
| `eurostat` | Eurostat, European Commission | Eurostat reuse policy (acknowledgement) | Source: Eurostat |
| `ncse` | National Council for Special Education | CC BY (see dataset) | School allocation data © National Council for Special Education |
| `tfi-static` | National Transport Authority | CC BY 4.0 | Contains NTA (Transport for Ireland) data, CC BY 4.0 |
| `gsi` | Geological Survey Ireland | CC BY 4.0 | Contains Irish Public Sector Data (Geological Survey Ireland), CC BY 4.0 |
| `wikidata` | Wikidata contributors | CC0 1.0 | Source: Wikidata (CC0) |
| CSO-hosted tables from other bodies (e.g. RTB rents RIQ02, RSA road tables ROA) | The body named in the table's publisher field | CC BY 4.0 | Name that body, then "via CSO PxStat" |
| `data-gov-ie`, `smart-dublin` | Each dataset's publisher | Per dataset (mostly CC BY 4.0) | Name the dataset publisher and its licence field |

If the result’s citation licence or attribution differs from this table, use the result. A missing licence is not permission to reuse.

## 4. Format

End every answer with a **Sources** list, one line per dataset:

```
Sources
- CSO, Census 2022 table F1001 (CC BY 4.0), retrieved 2026-10-05: <url>
- Residential Property Price Register, PSRA (PSI General Licence), data as of 2026-09-30
```

## 5. Caveats you must keep

- **No financial, legal, medical or safety advice.** Describe what the data shows. For
  decisions, point to the official body (e.g. a solicitor, a valuer, Met Éireann, the OPW, local authority).
- **PPR:** no floor area, bedroom or property-type detail beyond new vs second-hand. Prices for
  new homes **exclude VAT**. Non-market sales are excluded by default. Entries are self-declared
  and can be late or corrected.
- **Live feeds** (rail, Luas, NTA, EirGrid, OPW, buoys) can be delayed or missing. Say so if empty.
- **Weather warnings** come from Met Éireann; never downgrade or upgrade a warning level.
- **Census** figures describe the census year, not today.
