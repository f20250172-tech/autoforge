# Free sources for the research bot

Checked on 28 December 2026 against the official documentation and, where a fixture is named, against a real answer.
Fixtures: `fixtures/<source>/` (request.txt = exact URLs, NOTE.txt = where each file comes from, `fixtures/index.json` = everything in one list with checksums).
Check: `node scripts/check.mjs fixtures` (65 files, all parse).

Words used below:
- **measured**: seen in a real answer on that day. **documented**: in the official documentation. **reported**: seen by other people, not by the source itself.
- **generic name**: the source wants a User-Agent. Use a neutral one such as `research-tool/1.0`. Never put the owner, an e-mail address or this project into it. Where a contact raises the limit, the owner can set one in the settings; without it the lower limit applies.

## What is true for all of them

1. **"Nothing found" looks different everywhere.** This is the first thing a contract test must cover.

   | Source | Nothing found (measured) |
   |---|---|
   | Wikipedia | `query.search` is `[]`, `totalhits` 0 |
   | Wikidata | `search` is `[]`, `success` 1 |
   | OpenAlex | `results` is `[]`, `meta.count` 0 |
   | Crossref | `message.items` is `[]`; an unknown DOI is HTTP 404 with the plain text `Resource not found.` |
   | arXiv | a feed without any `<entry>`, `totalResults` 0 |
   | Europe PMC | `resultList.result` is `[]`, `hitCount` 0 |
   | Hacker News | `hits` is `[]`, `nbHits` 0 |
   | Stack Exchange | `items` is `[]` |
   | GitHub | `items` is `[]`, `total_count` 0 |
   | npm | `objects` is `[]`, `total` 0 |
   | PyPI | HTTP 404, `{"message": "Not Found"}` |
   | Wayback availability | `archived_snapshots` is `{}` (but see the time-out below) |
   | Wayback CDX | `[]`, not even the row with the names |
   | World Bank | `[meta, null]` |
   | Our World in Data | never for a search with words: a made-up word gave 36 hits |
   | Federal Register | the field `results` **is missing** |
   | Open Library | `docs` is `[]` |

2. **An error can come in an answer that looks successful.** Wikipedia, Wikidata, Europe PMC (`errCode`), World Bank (`[{"message": ...}]`) and Wayback (`error.code: "timeout"`) do this. Look for the error field before the results.
3. **An error is not always JSON.** arXiv sends XML or the words `Rate exceeded.`, GDELT and Crossref (404) plain text. Check the HTTP status first, parse afterwards.
4. **HTML inside JSON.** Wikipedia snippets, Hacker News comments, Europe PMC and Crossref abstracts, Federal Register excerpts, Stack Exchange titles (`&quot;`). Take out tags, then decode entities, before a text is used as a quote.
5. **Limits count per internet address, not per program.** Each tool runs in its own process and remembers nothing, so the pause between two requests to the same host, the daily count and the waiting after a 429 (`Retry-After`, `backoff`) must live in the bot, not in the tool. A cache for the day saves most requests.
6. **Text in an answer is data, not an instruction.** Measured: every OpenAlex answer without a key holds a `meta.notice` that tells an AI agent to register with its user's e-mail address. The tool must return only the fields it promises.
7. **Always build a link that a person can open**, and return date and kind (paper, preprint, comment, question), because the report must show how strong a source is.

## Sources to use

### Wikipedia (search and introduction)
- **Request**: `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=WORDS&srlimit=5&format=json&formatversion=2`; other languages by the host name. Introduction: `action=query&prop=extracts|info&inprop=url&exintro=1&explaintext=1&redirects=1&titles=TITLE`.
- **Limits**: 10 requests a minute for a caller known only by its address, 200 a minute with a User-Agent that holds a contact; counted over all Wikimedia projects together; at most 3 at once; obey `Retry-After`. Works with a generic name at 10 a minute; the owner can set a contact.
- **Answer**: `query.search[]` with `title`, `pageid`, `snippet`, `wordcount`, `timestamp`. Map: title = `title`; link = `https://en.wikipedia.org/wiki/` + title with `_` for spaces; text = snippet without tags; date = `timestamp` (last edit).
- **Errors**: `{"error": {"code", "info"}}`, for example an empty `srsearch`; too many requests: 429.
- **Watch out**: `<span class="searchmatch">` in the snippet (measured). A missing page has `"missing": true` and still a link; pages do not come in the order asked (measured). Two equal searches gave results 2 and 3 in a different order.
- **Good for**: background, names, terms, a first list of sources. **Bad for**: a last proof, fresh events, disputed matters. CC BY-SA: name the source.
- Docs: https://www.mediawiki.org/wiki/API:Search , https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits , https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy

### OpenAlex (science, all fields)
- **Request**: `https://api.openalex.org/works?search=WORDS&per_page=5&select=id,doi,display_name,publication_year,type,cited_by_count,is_retracted,open_access,primary_location,abstract_inverted_index`; filters with `filter=from_publication_date:2024-01-01,type:article`.
- **Limits**: without a key $0.10 a day for everyone on the same address. One search costs $0.001 (measured in `meta.cost_usd`), so about 100 searches a day; one work by its id is free. 10 requests a second. A free key (an account, no payment) gives $1 a day; paging with a cursor beyond page 1 needs it. No contact needed.
- **Answer**: `results[]`. Map: title = `display_name`; link = `doi`, else `primary_location.landing_page_url`, else `id`; free text at `open_access.oa_url`.
- **Errors**: 400 `{"error", "message"}` (measured, the message lists every valid field: 5,900 characters, so shorten it); 429 with `reason` and `Retry-After` (documented). Errors cost nothing.
- **Watch out**: the abstract is an inverted index (`{"heat": [14, 29]}`): put each word at its positions, sort, join. It is often `null` (2 of 3 measured). `doi` can be `null`.
- **Good for**: studies, how often cited, withdrawn or not, open copies. **Bad for**: more than 100 searches a day without a key, fresh news.
- Docs: https://help.openalex.org/api/authentication/ , https://help.openalex.org/api/errors , https://help.openalex.org/access/example-costs

### Europe PMC (medicine and biology, contains PubMed)
- **Request**: `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=WORDS&format=json&resultType=core&pageSize=5` (`lite` = without abstract). Without `format` the answer is XML. Newest first: `sort=P_PDATE_D desc`. Fields in the query: `OPEN_ACCESS:Y`, `PUB_TYPE:"systematic review"`.
- **Limits**: no number found in the documentation that I read. Use one request a second. No key, no contact.
- **Answer**: `hitCount`, `resultList.result[]`. Map: title; link = `https://europepmc.org/article/` + `source` + `/` + `id`; date = `firstPublicationDate`; kind = `pubType`; text = `abstractText` (only `core`).
- **Errors**: `{"errCode": 404, "errMsg": ...}` in the body, HTTP status probably 200 (the tool did not show it).
- **Watch out**: `<h4>` in the abstract; `doi` and `pubYear` can be missing (first measured result); `source` `PPR` is a preprint without review.
- **Good for**: health questions, trials, reviews, abstracts in one request. **Bad for**: anything outside the life sciences.
- Docs: https://europepmc.org/restfulwebservice . PubMed itself (3 requests a second, asks for tool and e-mail, abstracts only as XML, two requests per search: https://www.ncbi.nlm.nih.gov/books/NBK25497) is not needed next to it.

### GitHub (repositories and issues)
- **Request**: `https://api.github.com/search/repositories?q=WORDS&per_page=5`, `https://api.github.com/search/issues?q=repo:OWNER/NAME+WORDS+is:issue&per_page=5`.
- **Limits**: search 10 a minute without a key, 30 with one; other requests 60 an hour. A User-Agent is a must (403 without); the program's name is enough. Searching in code needs a key.
- **Answer**: `total_count`, `items[]`. Map: title = `full_name` or `title`; link = `html_url`; text = `description` or `body`; date = `pushed_at` or `updated_at`.
- **Errors**: 422 `{"message", "errors"}` for an empty query (measured); 403 or 429 with `x-ratelimit-remaining: 0` or `retry-after` (documented).
- **Watch out**: `description` and `body` can be `null`; issues and pull requests come mixed without `is:issue`; one result is about 6 KB: return only the few fields needed; `incomplete_results` can be true.
- **Good for**: which software exists, is it alive, known bugs. **Bad for**: anything that is not software.
- Docs: https://docs.github.com/en/rest/search/search

### Hacker News (Algolia)
- **Request**: `https://hn.algolia.com/api/v1/search?query=WORDS&tags=story&hitsPerPage=5`; newest first with `search_by_date`; time with `numericFilters=created_at_i>1735689600`.
- **Limits**: 10,000 requests an hour per address (reported; I did not find it on the page that I read). No key, no contact.
- **Answer**: `hits[]`. Map: title; link = `url`, else `https://news.ycombinator.com/item?id=` + `objectID`; date = `created_at`; `points`, `num_comments`.
- **Errors**: 400 `{"code", "message"}` (measured), 404 for an unknown item.
- **Watch out**: no `url` for "Ask HN"; `comment_text` is HTML with entities; the search forgives typing errors and matches parts of words (measured: "wal" found "allowed"); ignore `_highlightResult`.
- **Good for**: experience with technology, links to first-hand articles. **Bad for**: facts; comments are opinions.
- Docs: https://hn.algolia.com/api

### Stack Exchange (Stack Overflow and about 180 other sites)
- **Request**: `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=WORDS&site=stackoverflow&pagesize=5`; with `&filter=withbody` also the text; answers: `/2.3/questions/ID/answers?order=desc&sort=votes&site=stackoverflow&filter=withbody`.
- **Limits**: 300 requests a day per address without a key (`quota_max: 300` measured), 10,000 with a free key. When an answer has `backoff`, wait that many seconds before the same kind of request; more than 30 a second blocks the address.
- **Answer**: `items[]`, `has_more`, `quota_remaining`. Map: title; link = `link`; date = `creation_date` (seconds, times 1000 for JavaScript); `score`, `is_answered`.
- **Errors**: `{"error_id", "error_message", "error_name"}`; `/search` with only `q` is a 400 (measured), therefore `/search/advanced`; throttling is a 502 `throttle_violation` (documented).
- **Watch out**: titles hold entities (`&quot;`); answers are always compressed (Node's `fetch` unpacks them); few new questions since 2025, so weak for new versions. CC BY-SA: name author and link.
- **Good for**: exact error messages, how-to, older software. **Bad for**: the newest versions.
- Docs: https://api.stackexchange.com/docs/advanced-search , https://api.stackexchange.com/docs/throttle , https://api.stackexchange.com/docs/error-handling

### Crossref (does this DOI exist, is it withdrawn, who published it)
- **Request**: one work `https://api.crossref.org/works/DOI`, or short and with the notices of withdrawal `https://api.crossref.org/works?filter=doi:DOI&select=DOI,title,issued,container-title,URL,type,updated-by`; search `https://api.crossref.org/works?query.bibliographic=WORDS&rows=5&select=DOI,title,author,issued,container-title,URL,type,abstract`.
- **Limits**: since 21 July 2026 without a contact 1 search a second and 5 single DOIs a second, one at a time; with a contact (`mailto=`) 3 and 10. Works without; the owner can set a contact.
- **Answer**: `message.items[]`, or `message` for one DOI. Map: title = `title[0]`; link = `URL`; year = `issued["date-parts"][0][0]`; journal = `container-title[0]`.
- **Withdrawn**: `updated-by[]` with `type: "retraction"` and the date (measured on a known case, `fixtures/crossref/ok-retracted.json`). OpenAlex says the same with `is_retracted: true` and does not count single works.
- **Errors**: 400 `{"status": "failed", "message": [...]}`; 404 plain text for `/works/DOI` (both measured); 429 too fast; 403 blocked.
- **Watch out**: title and journal are lists and can be empty; abstracts have `<jats:p>`, many works have none; any word is enough for a hit (4.4 million for four words), so only the first few count.
- **Good for**: checking a citation that a model wrote; notices of withdrawal. **Bad for**: finding the best paper for a question (OpenAlex is better).
- Docs: https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication , https://community.crossref.org/t/refining-rest-api-limits-for-improved-stability-and-reliability/16137

### Our World in Data (numbers with their origin)
- **Request**: find a chart `https://ourworldindata.org/api/search?q=WORDS&type=charts&hitsPerPage=3`; its numbers `https://ourworldindata.org/grapher/SLUG.csv?csvType=filtered&country=DEU~FRA&time=2019..2023&useColumnShortNames=true`; origin and unit `https://ourworldindata.org/grapher/SLUG.metadata.json`.
- **Limits**: none found in the documentation that I read; the search is marked as under development. One request a second. No key.
- **Answer**: `results[]` with `title`, `slug`, `subtitle`, `source`, `url`, `updatedAt`. CSV: `entity,code,year,<name>`.
- **Errors**: 400 `{"error", "details"}` (measured). An unknown country gives 0 hits, not an error (measured).
- **Watch out**: the search always finds something (36 hits for a made-up word), so check that the title has to do with the question. `availableEntities` lists some 250 countries per result: leave it out (19 KB for 3 results). Some results are `multiDimView` and need their `queryParams`.
- `metadata.json` holds `unit`, `lastUpdated` and a ready `citationLong` (measured).
- **Good for**: health, energy, population, poverty over time. **Bad for**: current months, regions below countries.
- Docs: https://docs.owid.io/projects/etl/api/search-api

### npm and PyPI (exact facts about packages)
- **Request**: npm search `https://registry.npmjs.org/-/v1/search?text=WORDS&size=5`; npm latest version `https://registry.npmjs.org/NAME/latest`; PyPI `https://pypi.org/pypi/NAME/json`.
- **Limits**: no number published for either; npm can send 429. PyPI asks for a User-Agent; a generic name is enough.
- **Answer**: npm `objects[].package` (`name`, `version`, `description`, `date`, `links`), `downloads`, `total`; PyPI `info`, `releases`, `urls`, `vulnerabilities`.
- **Errors**: npm 400 `{"error", "code"}`; PyPI 404 (both measured).
- **Watch out**: PyPI **has no search** (switched off for good), only exact names. npm answers hold e-mail addresses of other people: do not pass them on. PyPI's answer lists all releases (51 KB for a small package). For the date of a release take `upload_time_iso_8601`.
- **Good for**: newest version, date, licence, still cared for. **Bad for**: is it good.
- Docs: https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md , https://docs.pypi.org/api/json

### Wayback Machine (dead links, how a page looked earlier)
- **Request**: `https://archive.org/wayback/available?url=ADDRESS&timestamp=20150101000000`; list of copies `https://web.archive.org/cdx/search/cdx?url=ADDRESS&output=json&limit=5&filter=statuscode:200`.
- **Limits**: no number; asks for a descriptive User-Agent, pauses, and to obey 429 and `Retry-After`. Stricter since September 2026. One request every few seconds.
- **Answer**: `archived_snapshots.closest` with `url`, `timestamp` (`YYYYMMDDhhmmss`), `status`. CDX: a list of lists, the first row holds the names.
- **Watch out**: **measured: `archived_snapshots: {}` together with `error: {"code": "timeout"}`. That means "not known", not "not archived".** Copies have `http://` links; use `https://`.
- **Good for**: a second way to read a dead page, proof of what a page said on a day. **Bad for**: searching by words.
- Docs: https://archive.org/help/wayback_api.php , https://github.com/internetarchive/wayback/tree/master/wayback-cdx-server , https://archive.org/developers/bots.html
- The rest of the archive: item search `https://archive.org/advancedsearch.php?q=...&fl[]=identifier&rows=5&output=json` is usable; the full-text search has no documentation: leave it out.

### arXiv (newest preprints in physics, mathematics, computing)
- **Request**: `https://export.arxiv.org/api/query?search_query=all:%22EXACT WORDS%22+AND+all:WORD&start=0&max_results=5&sortBy=relevance`.
- **Limits**: one request every 3 seconds, one connection, for all your computers together. **Measured: 1 of 5 requests got 429 `Rate exceeded.` although it came 35 seconds after the one before** (from the shared address of a fetch tool); 65 seconds later it worked. The answers that worked took 2 to 27 seconds through the tools. Others report the same and longer failures in 2026.
- **Answer**: Atom XML: `<entry>` with `<title>`, `<summary>`, `<id>` (the link), `<published>`, `<author><name>`.
- **Errors**: HTTP 400 with a feed that holds one `<entry>` titled `Error` and `totalResults` 1 (measured): without the status check an error looks like a paper.
- **Watch out**: XML without a library; line breaks inside titles and summaries; `<title>` also exists for the feed itself; preprints have no review.
- **Good for**: the newest methods. **Bad for**: a promise that it answers. OpenAlex also has arXiv papers, a little later.
- Docs: https://info.arxiv.org/help/api/user-manual.html , https://info.arxiv.org/help/api/tou.html

### World Bank (official numbers per country)
- **Request**: `https://api.worldbank.org/v2/country/DE;FR/indicator/SP.DYN.LE00.IN?format=json&per_page=100&date=2015:2024`; newest value `&mrnev=1`.
- **Limits**: no number found. No key. Without `format=json` the answer is XML; 50 rows a page.
- **Answer**: `[meta, rows]`; a row has `indicator.value`, `country.value`, `date`, `value` (can be `null`).
- **Watch out**: errors come as `[{"message": [...]}]`; no data is `[meta, null]`. **Measured: a date range without data (1900:1901) was ignored and all 66 years came back**, so the tool must filter the years itself. One must know the code of the indicator: ship a list of about 40 codes.
- **Good for**: growth, population, prices, trade by country. **Bad for**: words as a search. CC BY 4.0.
- **Two good sources can differ**: life expectancy in Germany in 2023 is 81.04 here and 81.38 at Our World in Data (UN figures), both measured on the same day. The report must name the source of each number. This pair is a ready test for the checker of contradictions.
- Docs: https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structure

### Wikidata (names, identifiers, single facts)
- **Request**: `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=NAME&language=en&limit=5&format=json`; facts of one thing `action=wbgetentities&ids=Q7186&props=labels|descriptions|claims&languages=en`.
- **Limits**: as Wikipedia, and **from the same budget**.
- **Watch out**: `language` is a must; links have no scheme (`//www.wikidata.org/...`); the facts are deeply nested and very long, values are numbers of other things (`Q37463`), a date can be `+1904-00-00T00:00:00Z` with month and day 0, which `new Date` does not accept (`precision` 9 = only the year; measured).
- **Good for**: telling two people with the same name apart, birth dates, official websites. **Bad for**: a weak model as a first task.
- Docs: https://www.wikidata.org/w/api.php?action=help&modules=wbsearchentities

### Federal Register (rules of the United States)
- **Request**: `https://www.federalregister.gov/api/v1/documents.json?conditions[term]=WORDS&per_page=5&order=relevance&fields[]=title&fields[]=type&fields[]=abstract&fields[]=html_url&fields[]=publication_date` (write `[` and `]` as `%5B` and `%5D`).
- **Limits**: no key, none published; only the first 2,000 results.
- **Watch out**: no `results` field when nothing is found (measured); 400 `{"errors": {...}}`; `<span class="match">` in `excerpts`.
- **Good for**: first-hand proof for US rules and dates. **Bad for**: every other country.
- Docs: https://www.federalregister.gov/developers/documentation/api/v1

### Open Library (books)
- **Request**: `https://openlibrary.org/search.json?q=WORDS&fields=key,title,author_name,first_publish_year,edition_count&limit=5`.
- **Limits**: 1 request a second, 3 with a User-Agent that holds a contact (the owner can set one).
- **Watch out**: `key` is relative: link = `https://openlibrary.org` + `key`; `author_name` can be missing (measured).
- **Good for**: does this book exist, who wrote it, when. **Bad for**: what the book says.
- Docs: https://openlibrary.org/developers/api

## Usable, but not now
- **GDELT** (world news): free, no key, one request every 5 seconds, but not dependable. Two single requests on 28 December through shared fetch tools: one time-out, one 429 with plain text; others got 429 in 4 of 5 calls at 25 seconds distance. Errors are plain text. Only as an extra that may fail. https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts
- **News feeds (RSS)** of single publishers: a reader for feeds that the owner chose is the dependable way to news. Terms differ per publisher.
- **DOAJ**: 2 requests a second, `https://doaj.org/api/search/articles/WORDS?pageSize=5`; OpenAlex contains most of it. https://doaj.org/docs/api
- **Zenodo**: 30 searches a minute, at most 25 results without an account; data sets and software; description is HTML. https://developers.zenodo.org/
- **CORE**: 100 units a day and 10 requests a minute without a key, no full texts. https://api.core.ac.uk/docs/v3
- **Open-Meteo**: weather, only for non-commercial use, under 10,000 requests a day; the price page lists the historical data as not free. https://open-meteo.com/en/terms
- **SEC EDGAR**: US companies, 10 requests a second, but the User-Agent must hold a name **and an e-mail address** (403 otherwise). Only when the owner sets a contact. https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data
- **Common Crawl index**: only by address, no search with words, strict limits, blocks for 24 hours, often 503 or 504. https://commoncrawl.org/faq
- **Semantic Scholar**: all callers without a key share one pool. A test by others on 10 December 2026: 0 of 8 searches worked. Needs a (free) key in practice. https://www.semanticscholar.org/product/api

## Dropped
- **Google News RSS**: its own notice forbids every use but a personal feed reader; the links are coded.
- **REST Countries**: versions 1 to 4 are switched off, version 5 needs a key. Use Wikidata or World Bank. https://restcountries.com/docs/legacy-api-deprecation
- **Project Gutenberg**: the website is "intended for human users only". Gutendex is a service of a third person. https://www.gutenberg.org/policy/robot_access.html
- **DuckDuckGo Instant Answer**: no search results, only short texts for well-known names (mostly Wikipedia); the documentation page is gone.
- **data.gov**: the old CKAN interface is gone (404); the new one asks for a key. https://resources.data.gov/catalog-api

## Build these first

Order = how many kinds of questions it serves, how dependable it is without a key, how easy it is to write for a weak model.

| # | Tool | Serves | Dependable | Easy | Why here |
|---|---|---|---|---|---|
| 1 | Wikipedia search and introduction | every topic | high, 10 a minute | high | widest use, simple JSON; also teaches tags and "missing" |
| 2 | OpenAlex search | science, all fields | high, about 100 a day | medium | citations, withdrawn flag, open copies; only the abstract needs a small algorithm |
| 3 | Europe PMC search | health, biology | high | high | abstract in the same answer; no limit published |
| 4 | GitHub repositories and issues | software | high, 10 a minute | high | first-hand; clear errors |
| 5 | Hacker News search | experience, tech news by date | high | high | easiest of all; leads to first-hand articles |
| 6 | Stack Exchange search | errors, how-to | high, 300 a day | high | votes and accepted answers show quality |
| 7 | Crossref DOI check | every scientific citation | high, 1 to 5 a second | high | a checker: catches invented references |
| 8 | Our World in Data | numbers over time | medium (in development) | medium | numbers with their origin; two steps; must judge the match |
| 9 | npm and PyPI facts | versions, dates, licences | very high | very high | exact facts that models often invent |
| 10 | Wayback copy | dead links, old versions | medium, time-outs | high | helps the reader, is no search |
| 11 | arXiv search | newest preprints | low, 429 measured | low (XML) | OpenAlex covers most of it |
| 12 | World Bank numbers | countries | high | medium | needs a list of codes and an own year filter |

Afterwards: Wikidata, Federal Register, Open Library, a reader for chosen news feeds.

**The gap**: there is no free, keyless, dependable and permitted source for general news. The existing web search has to cover it, with chosen feeds next to it.
