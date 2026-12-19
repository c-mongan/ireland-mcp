# Jobs: company hiring signals (opt-in)

The `jobs` source reads the public job boards that employers publish through their recruiting software and shows which companies in Ireland are advertising manual office roles: accounts payable, order entry, data entry, credit control, customs entries, document control, tender coordination and office administration. It is a company-level tool for market research; it does not collect or return people's names, emails or phone numbers.

It is **off by default** and is not on the hosted server. Job adverts are not open data, so this module does not belong in the default profile. Turn it on only on your own copy with `JOBS_ENABLED=true`.

## What it covers, honestly

Only employers whose boards are configured are read. Those boards are mostly used by technology firms and multinationals. The sites where most Irish small firms advertise clerical roles (Indeed, IrishJobs.ie, Jobs.ie, LinkedIn) do not permit automated access, and no free aggregator API was found that both covers Ireland and allows this use. Treat a result as "these named employers are hiring for these roles", never as a view of the whole market.

Live check on 2026-12-10 with the 26 starter boards: 4,256 open adverts read, 427 in Ireland, 4 matching a manual office role, none of them accounts payable in Dublin in the last 14 days.

## Source decisions

Checked on 2026-12-10. Quotes are from the linked page.

| Source | Decision | Key | Why |
| --- | --- | --- | --- |
| Greenhouse Job Board API | Read | No | Vendor documents the GET endpoints as public: only the application POST "requires Basic Auth" ([docs](https://docs.greenhouse.io/job-board.html)). [robots.txt](https://boards-api.greenhouse.io/robots.txt) disallows only `/embed/`. |
| Lever Postings API | Read | No | "all job postings in the `published` state are publicly viewable" and "may be scraped by third parties" ([docs](https://github.com/lever/postings-api)). [robots.txt](https://api.lever.co/robots.txt): `Allow: /`, `Crawl-delay: 1`. |
| Ashby Job Postings API | Read | No | "get data for all currently published Job Postings" ([docs](https://developers.ashbyhq.com/docs/public-job-posting-api)). The API host answers HTTP 401 for robots.txt, so there is no robots rule to follow. |
| Personio XML feed | Read | No | "Current open job postings can be retrieved in XML format" ([docs](https://developer.personio.de/docs/retrieving-open-job-positions)). |
| Teamtailor RSS feed | Read | No | "Note that all of the data is publicly available" ([docs](https://support.teamtailor.com/en/articles/11171756-rss-feed-how-to-guide)). Only `<board>.teamtailor.com` hosts are read. |
| Workable public jobs API | Allowed, not built | No | "Returns a collection of the public jobs for an account" ([docs](https://workable.readme.io/reference/jobs-1)). No Irish employer board was verified to record a fixture from. |
| SmartRecruiters Posting API | Not read | No | Documented as public, but [robots.txt](https://api.smartrecruiters.com/robots.txt) on the API host says `User-agent: *` / `Disallow: /`. Left out until SmartRecruiters confirms generic clients are welcome. |
| Adzuna API | Not read | Yes | No Ireland: the [API specification](https://api.adzuna.com/v1/api-docs/adzuna) lists 19 country codes and `ie` is not one. Its [terms](https://developer.adzuna.com/docs/terms_of_service) also say "sales prospecting or lead generation, requires our written agreement". |
| Careerjet partner API | Not read | Yes | Covers Ireland, but the [API terms](https://www.careerjet.ie/partners/api/terms-and-conditions) bar using it to "Develop independent commercial data, analytics, research, or market intelligence products". The same page points to a paid Job Data API for other uses. |
| Jooble API | Not read | Yes | The API page answered HTTP 403 to a plain client, so its terms could not be read. |
| Indeed | Not read | n/a | [Terms](https://ie.indeed.com/legal) prohibit using "any automated system (bots, scrapers, spiders, AI or Agentic AI) to access" the site. A plain search request answered HTTP 403. |
| IrishJobs.ie and Jobs.ie | Not read | n/a | Terms ([IrishJobs](https://www.irishjobs.ie/about/terms-and-conditions), [Jobs.ie](https://www.jobs.ie/about/terms-and-conditions)): "our prior written permission is required for any such use or removal of the Content". [robots.txt](https://www.irishjobs.ie/robots.txt) disallows `/JobSearch/RSS.aspx` and the filtered search paths. |
| LinkedIn | Not read | n/a | [User Agreement](https://www.linkedin.com/legal/user-agreement): do not "Use bots or other unauthorized automated methods to access the Services". [robots.txt](https://www.linkedin.com/robots.txt): `User-agent: *` / `Disallow: /`. |
| JobsIreland.ie | Not read | n/a | No public API, feed or open dataset was found. The site is a browser application that serves no robots.txt, and its terms could not be read without a browser. Ask the Department of Social Protection before automating. |
| EURES | Not read | n/a | No public vacancy API for third parties was found. The [legal notice](https://eures.europa.eu/legal-notice_en) allows re-use of the site's own content ("provided that ELA is acknowledged as the source") but does not mention vacancy data. |

Nothing here works around bot detection: no CAPTCHA solving, no browser or header spoofing, no proxies and no logged-in sessions. Indeed, IrishJobs.ie, Jobs.ie and LinkedIn adverts can only be covered through a licensed feed. None is wired in today; see [Keys](#keys).

## Tools

| Tool | What it does |
| --- | --- |
| `jobs_hiring_signals` | The main tool. Companies ranked by open adverts that match the role families, with each role's title, date, location and link. Groups company-name variants ("Acme Foods Ltd.", "Acme Foods"), counts a repeated advert once and leaves recruitment agencies out unless asked. |
| `jobs_search` | Keyword search with place, age, distance and source filters. Returns title, company, location, date posted, a short excerpt, URL and source. |
| `jobs_company_adverts` | Every open advert for one named company: on configured boards, and on a board guessed from the company name on the same fixed hosts. Guessed boards are flagged for you to check. |
| `jobs_get_advert` | One advert's text, the duty phrases that point to manual document work ("enter orders", "match invoices", "chase paperwork") and the systems named (Sage, Xero, SAP, Intact and others). Also accepts pasted advert text. |
| `jobs_list_sources` | What is read, what is not and why, the configured boards and the role families. No network call. |

Role families: `accounts_payable`, `accounts_assistant`, `credit_control`, `order_entry`, `data_entry`, `customs_entries`, `document_control`, `tender_coordination`, `office_admin`. Matching is on the advert title; senior, technical and sales titles are excluded. Add your own title phrases per call with `extra_keywords`.

Place filters use a built-in list of Irish counties and larger towns. `within_km` measures from `near`, which defaults to Dundrum, Dublin 14. Adverts with no recognisable town are left out of distance searches and counted in `coverage`.

## Run it

```bash
npm ci && npm run build
JOBS_ENABLED=true node dist/src/cli.js --toolsets=jobs
```

Register it with Claude Code as a separate local server (the hosted `ireland` server does not have this module):

```bash
claude mcp add ireland-jobs --env JOBS_ENABLED=true --env JOBS_CACHE_DIR="$HOME/.cache/ireland-mcp-jobs" -- node /path/to/ireland-mcp/dist/src/cli.js --toolsets=jobs
```

Settings (all optional):

| Variable | Effect |
| --- | --- |
| `JOBS_ENABLED` | `true` registers the module. Anything else leaves it out. |
| `JOBS_BOARDS` | Extra boards, comma separated, as `type:board` or `type:board=Company Name`, e.g. `greenhouse:acme=Acme Foods,lever:acme-freight`. Types: `greenhouse`, `greenhouse-eu`, `lever`, `lever-eu`, `ashby`, `personio`, `teamtailor`. |
| `JOBS_BOARDS_FILE` | Path to a text file with one such entry per line. Lines starting with `#` are comments. |
| `JOBS_SEED_BOARDS` | `false` drops the 26 starter boards in `src/sources/jobs/boards.ts`. |
| `JOBS_CACHE_DIR` | Folder for an on-disk copy of each board, kept for 6 hours. Without it the copy lives in memory for the life of the process. |
| `JOBS_REQUEST_GAP_MS` | Gap between requests to one host. Default 1000. |
| `JOBS_DEADLINE_MS` | Time limit for one call. Default 40000. Boards still loading are listed in `coverage.skipped` and are cached for the next call. |

At most 150 boards are read per call. To find a company's board, call `jobs_company_adverts` with its name, check the advert link, then add the reported `type:board` to `JOBS_BOARDS`.

## Example calls

```json
{ "source": "jobs", "operation": "jobs_hiring_signals", "args": { "role_families": ["accounts_payable", "credit_control"], "location": "Dublin", "posted_within_days": 14, "limit": 10 } }
{ "source": "jobs", "operation": "jobs_hiring_signals", "args": { "within_km": 15, "roles_per_company": 3 } }
{ "source": "jobs", "operation": "jobs_search", "args": { "keywords": "accounts payable", "location": "Cork", "posted_within_days": 30 } }
{ "source": "jobs", "operation": "jobs_company_adverts", "args": { "company": "CarTrawler" } }
{ "source": "jobs", "operation": "jobs_get_advert", "args": { "id": "lever:cartrawler:81372d81-4d31-4f4d-8a45-b3acd47e140d" } }
```

These go through `ireland_call`; with `--toolsets=jobs` the same operations are also listed as typed tools.

## Keys

None are needed, and none are read. No keyed source is built, because none passed the terms check for this use:

- **Careerjet Job Data API** (paid, [careerjet.ie/partners](https://www.careerjet.ie/partners/api/terms-and-conditions)) is the licensed route found for Irish aggregator data. Ask Careerjet whether company-level hiring research is permitted and what it costs before any code is written against it.
- **Adzuna** would need Ireland coverage and a written agreement for lead generation; neither exists today.
- **JobsIreland**: ask the Department of Social Protection whether vacancy data can be re-used, as a public-sector information request.

## Personal data

Parsing removes email addresses, phone numbers, LinkedIn profile links and names that follow contact wording ("contact", "call", "send your CV to") before anything is cached or returned. The name pattern is a heuristic: a name written without such wording can remain in the advert text returned by `jobs_get_advert`. Only advert and company fields are stored.

## Checks

Unit tests replay trimmed captures of five real public feeds and two invented boards (`src/sources/jobs/fixtures/`); none touches the network. `JOBS_ENABLED=true node scripts/live-jobs.mjs` (after `npm run build`) runs the live smoke test by hand. `npm run live:sanity` includes one jobs call only when `JOBS_ENABLED` is set.
