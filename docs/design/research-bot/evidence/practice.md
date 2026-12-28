# What makes a deep research bot strong when the model is weak

As of 28 December 2026. Part 1 to 9: the evidence. Part 10 to 13: the proposed bot, for 15, 40 and 100 model calls.
Marks: **[M]** measured or documented in the linked source, **[J]** my judgement. Lines with a link and no mark are [M].

## 1. The answer in short

1. **Give the model one document at a time.** A small model summarises one page with few mistakes and falls apart when it combines many: with the small gpt-oss-20b in every role, only 7.1 % of the final report's statements were backed by their citations. [M]
2. **Quotes belong to code.** The model names sentence numbers; code copies the text, checks it and writes link, title and date. A model that never writes a link or a quote cannot invent one. [J, built on M]
3. **A true quote is not yet a true claim.** Models add things the quote does not say. So there are two checks: code (is the quote there, do numbers, names and "not" agree) and one fresh model call (does the quote say *all* of the claim). [M]
4. **A second search round, asked after reading, is worth more than any other addition.** A third is worth little. [M]
5. **Read copies once.** About one news article in five is a near copy of another; a weak model takes three reprints for three witnesses. Code groups the copies before the model reads them. That also saves calls. [M]
6. **Code decides when to stop and how sure we are.** Models are bad at both. [M]
7. **Write section by section, only from checked claims of that section.** What has no evidence is reported as "not found". [M]
8. **Spend calls roughly so:** 40 to 47 % on reading, 25 to 28 % on checking, the rest on planning, gaps and writing. [J]

## 2. What I measured here

The quote check that exists today (`isQuoteFrom` in `src/research/researcher.js`) accepts a passage when half of its runs of four words occur in the page. I copied the function and tried 20 sentences in each variant (script: `practice-measure/quotes.mjs`).

| Variant of the quote | Accepted today | Accepted by a strict check |
|---|---|---|
| unchanged / only spacing and quotation marks differ | 20 of 20 | 20 of 20 |
| one number changed | **20 of 20** | 0 |
| "not" put in | **20 of 20** | 0 |
| two unrelated sentences glued together | **20 of 20** | 0 |
| last third invented | 7 of 20 | 0 |
| wholly invented | 0 | 0 |

Strict check: normalise (NFKC, dashes, quotation marks, soft hyphens, white space, lower case), then the quote must occur in one piece. **This should be repaired in today's researcher, whatever becomes of the new bot.** The sentences are made up by me; the result follows from the rule itself and matches a published finding that a fuzzy matcher accepts every changed number and negation ([Quote or Invent?](https://acceptodds.com/papers/iclr2027-61568), under review and rated low by its reviewers).

A second sketch (`practice-measure/guards.mjs`) compares numbers, names, negation, "may/associated with" and "causes" between claim and quote. On 13 hand-made cases it decided 10 rightly. It found wrong numbers, a wrong country, a lost "not" and an invented cause. It missed a widened scope ("nurses in Norway" became "all workers") and an unrelated claim without numbers, and it took the month May for "may". So code catches the hard facts and a model call is still needed for the rest.

## 3. How far to trust the published numbers

- **Vendor numbers.** "Multi-agent beats single by 90 %" ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)) is an internal test, at about 15 times the tokens of a chat. The useful part is another one: tokens spent explain 80 % of the variance on BrowseComp. That is a statement about budget, which we do not have.
- **GPT Researcher** says "100+ sources, about $1.30" per deep run and needs a reasoning model for planning ([docs](https://docs.gptr.dev/docs/gpt-researcher/gptr/deep_research)). Its founding idea, "more sites give a less biased result" ([blog](https://docs.gptr.dev/blog/building-gpt-researcher)), does not hold when the sites copy each other (part 6).
- **Report scores hide invention.** The small-model system above had a competitive quality score while almost all its errors were invented facts ([Who is the Agent to Blame?](https://aclanthology.org/2026.emnlp-main.1681.pdf)). In 12 of 14 models over 94 % of the links worked and most pages were on topic, but only 24 to 77 % of the facts were in the source ([Cited but Not Verified](https://arxiv.org/abs/2605.06635)). The judges are models too.
- **Benchmarks measure something else.** BrowseComp asks for one hard-to-find fact; people gave up on 71 % of the questions after about two hours ([paper](https://arxiv.org/abs/2504.12516)). GAIA does not judge the way to the answer ([paper](https://arxiv.org/abs/2311.12983)). Neither says whether a report can be trusted.
- "57 % of citations are unfaithful" ([Wallat et al.](https://arxiv.org/abs/2412.18004)) is a share of a subset, one model, one data set. Do not quote it alone.
- Many sources here are from 2026, some not peer reviewed. Where two agree I say so; where one stands alone the rule should be tested on our own questions.

## 4. Which stages are worth their calls

| Stage | Evidence | Worth it for us |
|---|---|---|
| Second search round after reading | Local 7B model, 5,000 questions: removing it costs 7.1 points, the largest loss of all parts; 2 rounds give about 95 % of the gain of 5 ([ablation](https://arxiv.org/html/2606.21553)). Six models of 4 to 8B: questions asked one after another, knowing what was found, beat all at once by 1.8 to 21.2 points with half the searches ([AVeriTeC](https://sol.sbc.org.br/index.php/eniac/article/download/46792/46549/)) | **Yes, always** |
| Reading whole pages instead of search snippets | 35.4 to 43.6 % with full documents ([BrowseComp-Plus](https://aclanthology.org/2026.acl-long.1023.pdf)); snippets only is a named failure ([error analysis](https://arxiv.org/html/2610.29346)) | **Yes, the largest share** |
| Better search and ranking | Better retrieval alone: Gemini 2.5 Flash 15.5 to 33.0 %, with fewer calls (same paper). Plain word search is enough if tuned for long documents: BM25 with k1 25, b 1.0 gave 82 % against 64 % with short-text settings ([Pi-Serini](https://arxiv.org/abs/2605.10848); strong model, 100 questions) | **Yes, and it costs no model call** |
| Merging the lists of several tools by a fixed rule | Always merging two kinds of search beat a rule that picked one per query by 1.8 points (same 7B study) | **Yes: ask every fitting tool, no routing call** |
| Splitting the question | Alone small (+1.4 to +4.4 points), with re-ranking 61.1 to 76.3 Hits@4 ([QD](https://arxiv.org/html/2507.00355)) | Yes, one call, few parts |
| One extraction call per page | One-document steps: 0.9 to 14.9 % mistakes; notes over several documents: 62 to 71 % (Who is to Blame) | **Yes, never several pages in one call** |
| Checking claims in a fresh call | Checking questions answered *without the draft in view* beat checking with it; facts rose from 55.9 to 71.4 FActScore ([Chain of Verification](https://aclanthology.org/2024.findings-acl.212.pdf)) | **Yes** |
| Naming the kind of disagreement before writing | Right behaviour 65.7 to 75.1 % with Gemini 2.5 Flash, 88.0 % if the kind is known ([DRAGged into Conflicts](https://arxiv.org/html/2506.08500)) | Yes, only when code sees a conflict |
| Outline from evidence, then write by section | 46.0 to 50.5 overall against writing all at once ([WebWeaver](https://proceedings.iclr.cc/paper_files/paper/2026/file/07fa611a88be1832f4c6a96f044ebede-Paper-Conference.pdf)); outline rounds 1, 2, 3: 48.2, 49.3, 49.6 | Sections yes; second outline round only in the large size |
| Summary notes between reader and writer | Replacing notes by the original snippets: citation recall 64.5 to 69.7, precision 87.6 to 94.1 (Who is to Blame). LangChain's separate summariser is blamed for 32.9 % citation accuracy ([DeepResearch Bench](https://arxiv.org/html/2506.11763)) | **No. Pass quotes, never notes** |
| Several agents, debates, personas | STORM found 99.8 different references per article; 39.6 when all questions were asked at once, 54.4 without viewpoints taken from similar articles ([STORM](https://aclanthology.org/2024.naacl-long.347.pdf); this counts sources, not truth). In Co-STORM one expert plus a moderator who asks about *unused* findings gave most of the benefit ([paper](https://aclanthology.org/2024.emnlp-main.554.pdf)) | No role play. Viewpoints as a list in the brief; one "what did we not use?" call in the large size |

**Batches.** Several items per call are possible but cost accuracy in weak models: 7 models lost 3.2 points on average ([study](https://aclanthology.org/2025.insights-1.12.pdf)); GPT-3.5 fell from 72 to 69 at 4 items and 62 at 8 ([study](https://www.chandlerai.com/papers/batch-prompting.pdf)). Reasoning models do not lose ([study](https://arxiv.org/html/2511.04108v3)). So: at most 5 claims per checking call, each with its own quote and number. [J from M]

## 5. Splitting and stopping

**Splitting**
- A model always uses the full allowance: it made exactly 5 parts in 93 to 99 % of cases, needed or not (QD). So code sets the number: 2 to 3, 3 to 4, 4 to 5. More than 5 made results worse ([SDRAG](https://aclanthology.org/2026.findings-emnlp.1468.pdf)).
- Splitting harms questions that are already precise. **The original question always stays one of the queries.** [M]
- Keep parts independent. When one part needs the answer of another, about 40 % of errors are passed on ([study](https://aclanthology.org/2023.emnlp-main.219.pdf)). If the order matters, the second part belongs in round 2.
- Each part gets **slots**: what would answer it (a number with year and unit, a date, a name, a yes/no with reason) and what counts as enough (one primary source, or two independent ones). [J]
- The kind of question decides the form: single fact, comparison (same slots per candidate), list (coverage counts), "is it true that" (search for and against), explanation. LangChain found the same split useful ([blog](https://blog.langchain.com/open-deep-research/)).
- Search broad and short first, then narrow (Anthropic). Never repeat a query; code removes near-equal ones. Keep open questions in one queue with the original question coming back, not in a tree, because a tree eats the budget unevenly ([Jina](https://jina.ai/news/a-practical-guide-to-implementing-deepsearch-deepresearch/)).
- **A term or criterion that only one origin uses may not become a search query without a mark.** In a test one planted page with an invented metric steered 72 to 88 % of the follow-up searches and appeared in 96 to 99 % of the reports; open "ignore your instructions" text did almost nothing (1 to 5 %) ([Security of Deep Research Agents](https://arxiv.org/html/2611.20045)).

**Stopping**
- A 2B judge that decided "enough" was wrong in 39 % of its early stops and saved only 3.7 % ([S2G](https://arxiv.org/pdf/2608.13237v1)). Small models also hardly ever admit "not enough evidence": F1 0.14 (AVeriTeC study). OpenAI's Deep Research had a calibration error of 91 % on BrowseComp. **So neither the stop nor the confidence is asked of the model.**
- Stop when each required statement has evidence, not when the model feels ready ([HALT](https://aclanthology.org/2026.findings-emnlp.343.pdf): 20 to 45 % fewer searches in a 3B agent with ideal targets, 6 to 9 % in a 7B agent, less when the model wrote the targets itself; answers stayed about equally good).
- More search is not better for the writing: supported facts fell from 79 to 17 % (GPT-5.4) and 80 to 58 % (Claude Opus 4.6) between 2 and 150 tool calls (Cited but Not Verified; two models, judged by a model). Simple questions are best at 1 search, linked ones at about 3 ([AutoSearch](https://aclanthology.org/2026.findings-acl.1399.pdf)).
- **Our rule (code):** stop when (a) every slot is filled as required, or (b) the last round brought no new accepted claim for an open slot, or (c) the reading budget is used, or (d) the round limit is reached (2, 2, 3). In (b) to (d) the open slots go into the report as "not found".
- Show the model what is left of the budget: same accuracy with 40 % fewer searches ([BATS](https://proceedings.colm.cc/paper_files/paper/2026/file/a6d94c38506f16fb50894a5b555f2c9a-Paper-Conference.pdf)).

## 6. No inventions, no false witnesses

**From page to claim**
- Asked for literal quotes, models comply unevenly: gpt-4.1-mini 66 %, claude-haiku-4.5 69 %, glm-4.7-flash 79 %, but gemini-3.6-flash 99.7 % ([Verifiable by Construction](https://arxiv.org/abs/2609.15964)). The free models differ and change, so do not rely on it: **number the sentences and let the model answer with numbers.** Pointers that code resolves cannot be misquoted ([MIT](https://dspace.mit.edu/handle/1721.1/173160), small test).
- In the same study the share of claims with a literal quote that says *all* of the claim was 13 % (gpt-4.1-mini), 21 % (glm-4.7-flash), 25 % (haiku-4.5), 67 % (gemini-3.6-flash), 74 % (gemini-3.8-flash). The usual fault is an addition, then a stronger wording, a wider scope, a cause that was only a link. Often the missing sentence stood on the page: a second look for it lifted the Gemini flash models to 90 and 92 %, the three weakest only to 29 to 43 % (support judged by a model, `deepseek-v4-flash`). **Our repair: first look for the missing sentence on the same page, else cut the claim down to the quote, else the quote itself is the claim.** [J from M]
- Even the best checkers are wrong in about one of four hard cases: GPT-4 75 %, GPT-3.5 70 %, the special 0.8B MiniCheck 75 % balanced accuracy ([MiniCheck](https://arxiv.org/abs/2404.10774)); numbers and prices are the weak spot ([study](https://arxiv.org/html/2506.20384v1)). So numbers, dates, names and negation are compared by code, and claims in the short answer are checked twice.
- "Do NOT use information that is not backed by citations" is worth writing in the prompt (about +5 points recall, Who is to Blame). It is no substitute for the check.
- A 30B model that placed its own citations reached 25 % citation accuracy with the very method that gave Claude 92 % (WebWeaver). **Code binds the citations.**

**Copies**
- 18.9 % of 200,000 news articles were near copies of another outlet's, as a lower bound; three reprints instead of one report raised the lies a small model accepted from 6 to 71 % (Llama 3.2) ([Copies Are Not Confirmations](https://arxiv.org/abs/2611.09203)). Reworded copies of one source flipped Gemini 2.5 Flash-Lite in 75.6 % of cases, more than real separate evidence (63.7 %) ([Rational Synthesizers?](https://arxiv.org/abs/2601.06189)).
- Telling a small model about copies is unreliable; **showing it one report per chain works** (Copies). Giving it the citation graph still failed in 22 of 30 cases, giving it the finished verdict failed in none ([LaunderBench](https://arxiv.org/abs/2611.38579)).
- Method in code: runs of 5 words; near copy when Jaccard is at least 0.6, **or when the shorter text is contained in the longer one by 0.8** (my addition: a 120-word extract of a 600-word story has Jaccard 0.19 but containment 1.00). Reworded copies slip through (Jaccard 0.09 when every sixth word changes). There compare names and numbers: if fewer than 40 % are new against the older text, treat it as a copy. Further signs: agency credit, same rare error, same quotation, "according to X" with a link to X.
- The copy test is not perfect, so the report says "2 independent origins as far as we can tell", never "confirmed".

**Judging sources**
- Models follow the wording of a page, not its quality: they largely ignore references and neutral tone ([What Evidence Do Language Models Find Convincing?](https://aclanthology.org/2024.acl-long.403.pdf)), and changing the source hardly changes the answer ([study](https://aclanthology.org/2024.blackboxnlp-1.24/)). So the class of a source must act **outside** the model: in ranking, in the slot rule and in the text.
- Professional fact checkers leave a page after about half a minute and look at what others say about it; they were right where historians and students were fooled ([Lateral Reading](https://journals.sagepub.com/doi/10.1177/016146811912101102), 45 people). For us: a source class by code (law, authority, statistics office, paper with DOI, standards body, encyclopaedia, established news, maker about its own product, shop or affiliate page, forum, unknown). In the large size one extra search on an unknown site that carries a key claim.
- Do not throw weak sources away: strict filtering by credibility made fact checking worse because counter-evidence vanished ([CONFACT](https://ijcai.org/proceedings/2025/1073.md)). Rank and label them.
- About 16 % of the pages cited by AI search were probably machine-written ([audit](https://arxiv.org/abs/2605.23684); a detector's verdict). Such pages often name no source and no author; those two signs code can check.

## 7. Disagreement and dates

- Five kinds, each with its own wording: none; they complete each other; different results or opinions (state both, with who says it); **newer replaces older**; one is an error (DRAGged). Models named the kind rightly in at most 65 % of cases, so code finds the conflict and offers the likely kind, and the model only chooses.
- Often it is no conflict at all: other year, place, unit or definition. Therefore each claim carries value, unit, year of validity, place and population as separate fields, and code compares like with like. [J]
- One outdated page turned 30 to 37 % of right answers wrong in small models; a date beside the text helped little, but the sentence "this stopped applying on ..." worked almost perfectly in large models and partly in small ones ([Stale-Document Poisoning](https://arxiv.org/html/2609.31342)). **So the writer gets "replaced by claim 12, valid since 2025-03", not two dates to compare.**
- Finding the date is work for code, most trusted first: date in the address, JSON-LD `datePublished`, `article:published_time`, `<time>`, text beside the author. The best free tool finds the right day on 90 % of pages that carry a date ([htmldate](https://htmldate.readthedocs.io/en/stable/evaluation.html)); in a real collection only 40 % had a trustworthy signal ([study](https://arxiv.org/html/2610.04888v1)). No date found means "undated", never today's date. Keep the date of publication apart from the year the number is about.
- For fast-moving questions a slot can demand "not older than N months".

## 8. A report that a person can check

- People rarely check: with citations shown, 9.8 % of the answers were checked at all ([Ding et al.](https://arxiv.org/abs/2501.01303)); links raise trust even when they are broken or wrong ([Li and Aral](https://arxiv.org/abs/2504.06435)). So the bot must check *before*, and make the rest cheap.
- Showing the literal quote makes checking fastest: rewording costs over 40 % more time, free writing up to three times as much ([Extractive-Abstractive Spectrum](https://aclanthology.org/2026.tacl-1.114.pdf)). Choosing quotes first and writing from them cut checking from 59 to 35 seconds with better support ([Attribute First](https://aclanthology.org/2024.acl-long.182/)).
- 3 to 13 % of cited addresses in AI answers never existed ([Rao et al.](https://arxiv.org/html/2604.03173)). Ours come from the fetch record.

Order of the report (all by code, only the sentences in 1 and 3 by the model):
1. **Answer** in 3 to 6 sentences, each with its claim numbers.
2. **How sure, and why:** one line per main point: "2 independent origins, 1 of them primary, newest from 2026-08". No percentages.
3. **Sections**, one per sub-question. Every sentence ends with [numbers]. Number to quote to page is one click.
4. **Where sources disagree**, and which kind of disagreement it is.
5. **What we did not find:** each open slot, with the searches tried.
6. **Evidence table:** claim, literal quote, source, class, date, copies of the same origin.
7. **How it was made:** searches, tools, pages read and failed, calls used, claims dropped and why.

## 9. Typical failures and what prevents each

| Failure (how common) | What prevents it |
|---|---|
| Invented precise figure hung on a real source; 80 of 100 runs with a flash-class model had an invented synthesis ([error analysis](https://arxiv.org/html/2610.29346)) | Numbers must occur in the quote (code); the writer sees only checked claims; new numbers in a sentence are refused |
| Text filled in because the outline demands it (19 % of failures, [DEFT](https://arxiv.org/html/2512.01948)) | Sections exist only where checked claims exist; "not found" is a normal result |
| True quote, claim says more | Fresh support check, one repair, else the quote stands for itself |
| Drifting from the question (51 of 100 runs of a strong system) | The question is repeated in each prompt; each claim must name the slot it fills; last check "does this answer the question?" |
| Contradiction overlooked (23 of 100 in the flash-class model) | Code compares values per slot, before writing |
| Ten pages, one origin | Copy groups before reading, one representative, verdict as a sentence |
| Old fact as today's | Date by code, "replaced by" as a sentence, age limit per slot |
| False claim becomes the next search ([study](https://aclanthology.org/2026.groundlm-1.73.pdf)) | Round 2 searches for **open slots**, not for new claims; single-origin terms are marked |
| Weak queries (20 to 47 cases per system in the error analysis) | Several forms per slot, original question always included, templates per tool in code, no hits means a wider form |
| Endless search for what does not exist (Anthropic) | Round and reading limits; an empty round ends the slot |
| Content farms before primary sources (Anthropic) | Source class in the ranking; own tools for primary sources |
| Orders hidden in a page | Page text is quoted data; the reading call has no tools and may answer only with sentence numbers and short claims; worst case one bad claim, which the checks see |
| Quota ends in the middle | Every call is a stored step; the run waits and goes on the next day |

## 10. The rules of our bot

1. The model gets small tasks with a fixed form of answer: choose, point, say in one sentence. Code holds plan, state, budget, quotes, links, dates, copies, order.
2. The unit of work is the **claim record**: `{id, slot, text, value, unit, year, place, quote, sentenceIds, pageId, origin, sourceClass, date, checks: {quote, guard, support}, state}`. The report is a view of these records.
3. **The trust core is not written by the weak model.** Quote check, guard, citation binding and stop rule stay in AutoForge, with tests. Capabilities built by AutoForge bring *candidates and signals*: search hits, page text, dates, copy scores. A faulty search tool can then make the bot blind in one spot, but not make it lie. **One gap remains: a faulty reader.** If it loses a "not" or mixes two table columns, the quote check compares with the damaged text and passes. Therefore readers get the strictest contract tests (known pages with known text), and for claims in the short answer the quote is looked up a second time in the raw page or by a second reader. [J, the most important rule of this design]
4. If a stage fails, the bot falls back to something poorer but true: a quote instead of a claim, a list instead of a paragraph.
5. Bad quota days are normal. Each stage is a durable step; what was read is stored and reused.

## 11. The stages

Calls per size. Sum: 15, 40, 100. Code-only stages cost nothing and always run.

| # | Stage | 15 | 40 | 100 |
|---|---|---|---|---|
| 1 | Brief, kind of question, sub-questions with slots | 1 | 2 | 2 |
| 2 | Queries (round 1) | in 1 | in 1 | 2 |
| 3 | Search in all fitting tools, merge lists | 0 | 0 | 0 |
| 4 | Choose pages | 0 | 1 | 3 |
| 5 | Fetch, date, class, copies, best passages | 0 | 0 | 0 |
| 6 | Read: one call per page | 4 + 3 | 10 + 6 | 3 + 18 + 14 + 6 |
| 7 | Quote check and guard | 0 | 0 | 0 |
| 8 | Merge equal claims, count origins | 0 | 1 | 3 |
| 9 | Coverage table, new queries for open slots | 1 | 1 | 3 |
| 10 | Support check (5 claims a call), second look, repair | 2 | 5 + 1 | 12 + 4 + 3 |
| 11 | Kind of disagreement | 1 | 2 | 5 |
| 12 | Outline | 0 | 1 | 2 |
| 13 | Write sections and short answer | 1 | 4 + 1 | 7 + 1 |
| 14 | Sentence check; rewrite refused sentences | 1 | 2 | 4 |
| 15 | Does it answer the question? | 0 | 1 | 1 |
| 16 | Put the report together | 0 | 0 | 0 |
| | Reserve for repeated calls | 1 | 2 | 7 |

Pages read 7 / 16 / 41; claims used about 10 / 25 / 60. With 20 requests a day the sizes take one, two and five days. Unused calls (no conflict, no refused sentence) go to reading.

**1. Brief.** In: question, date, tools installed. Out: question in one sentence, kind, time frame, 2 to 5 sub-questions, slots. Code: limits the number, keeps the original question as part 0, checks the form. *Size 40 and 100:* the second call asks which viewpoints are missing (who pays, who is harmed, who disagrees, what changed). *Size 100:* first reads 3 overview pages (encyclopaedia, review, official page), then splits, because questions asked after reading are better (STORM). *Fails:* the original question is the only part, slots from a template for the kind of question.

**2. Queries.** In: slots, language, tools. Out: 1 to 3 short queries per slot. Code: always adds the question itself and "name + key word"; writes each tool's own syntax; drops near-equal queries. *Fails:* key words of slot and question.

**3. Search.** In: queries. Out: one list per slot. Code: asks every installed fitting tool in parallel, with limits; merges by rank (1 / (60 + rank)); keeps which tool found what. *Fails:* a tool that errors twice is left out for this run and named in the report; if all fail, wider query, then the stored research base.

**4. Choose pages.** In: title, snippet, class, date of about 20 candidates. Out: numbers in order. Code: same address once, at most 2 pages per site, class and slot in the ranking, at least one primary source tried per slot. *Fails or size 15:* code order.

**5. Fetch and prepare.** In: addresses. Out: clean text in numbered sentences, date, class, origin group. Code: everything. Copies are grouped **before** reading; only the oldest or most original text is read. Long pages: best passages by word search, plus title, first paragraph and headings. SQLite's built-in ranking has its two settings fixed at short-text values ([FTS5](https://www.sqlite.org/fts5.html)): fine for passages, wrong for whole long pages, so rank passages or use a small ranking function of our own. *Fails:* next candidate; PDF and office files need their own reader tool (today they are skipped, and much primary evidence is PDF).

**6. Read.** In: question, open slots, numbered sentences of **one** page (up to 12,000 characters). Out: up to 6 times `{slot, sentences: [n, n+1], claim, value, unit, year}`, or "nothing here". Code: puts in the quote. *Fails:* once more with half the text; then the best passage by word search is kept as a quote without a claim.

**7. Quote check and guard.** Code only. Sentence numbers exist; all numbers, dates, names in the claim occur in the quote or its neighbours ("1.2 million" equals "1,200,000", "twelve" equals 12, the month May is not "may"); negation agrees; "may" and "associated with" are not lost; no added cause. *Fails:* the claim text is replaced by the quote. Nothing is lost and nothing is invented.

**8. Merge.** In: claims per slot. Out: groups that say the same, with number of origins. Code: same value, unit, year and high word overlap are joined; the model only decides doubtful pairs (size 40 and 100). *Fails:* leave them apart; too few joined is harmless, too many is not.

**9. Coverage and next round.** In: coverage table, queries tried, budget left. Out: new queries for open slots only. Code: makes the table (filled, thin, empty), applies the stop rule. *Size 100:* one of the 3 calls asks about findings that fit no slot ("what is important here that we did not ask?"). *Fails:* templates with synonyms and a second language.

**10. Support check.** In: claim and quote, nothing else, 5 at a time in mixed order. Out: all / part / no, and *the words the quote does not cover*. Only claims that will be used. Code: words named must occur in the claim, otherwise ask again. "Part": one call gets the neighbouring sentences and either adds the sentence number that covers the rest or shortens the claim; then 7 again. "No": dropped and listed. *Size 15:* no repair call; "part" becomes the quote. *Size 100:* the 20 most important claims a second time, from another provider if there is one; when the two differ, the weaker verdict counts. *Fails:* the quote stands for itself.

**11. Disagreement.** In: a group with different values, with year, place, unit, class. Out: one of the five kinds, one sentence. Code: finds the groups, settles the plain cases (other year, other unit), writes "replaced by". *Size 15:* all groups in one call, none if there is no conflict. *Fails:* "Sources differ:" and both quotes.

**12. Outline.** In: claim list in short form. Out: sections with claim numbers. Code: size 15 takes one section per sub-question; every claim is used once or listed as unused; no section without claims. *Fails:* as size 15.

**13. Write.** In: question, **this section's** claims, quotes, origin verdict as a sentence, last sentence of the section before. Out: list of `{sentence, claims: [ids]}`. Sections one after another; the short answer last, from the claims, not from the text. *Fails:* claims as a bullet list.

**14. Sentence check.** Code: at least one valid claim number; no number, name or cause that is not in those claims; link words without new facts allowed. Refused sentences go back once. *Fails:* the claim text is used in place of the sentence.

**15. Answers the question?** In: question, short answer, open slots. Out: yes / partly / no and what is missing. Code: "partly" and "no" are shown at the top of the report. In size 100, with calls left, one more round on that slot.

**16. Report.** Code only; layout in part 8. The run is not "done" when a link, a quote or a number in the report cannot be traced back to a stored page.

**Graceful end.** When calls run out, stages 13 to 16 need 2 / 8 / 13 calls; code keeps these back from the start. A run without any left still delivers: evidence table and open slots, without prose.

## 12. What AutoForge should build, and what not

Written with care and tests in AutoForge itself: claim records, quote check, guard, citation binding, coverage and stop rule, budget, run kind, report.
Small programs for AutoForge, one per short step, in this order of use [J]:
1. Searches: one source each (encyclopaedia, papers, preprints, books, statistics, law, code, news, web). Same output form for all: `title, url, snippet, date, id`.
2. Readers: PDF text, page text without menus, tables, archived copy of a dead page.
3. Signals: page date, source class, copy score, author and publisher, "according to" links to the origin, retracted paper.
4. Helpers: unit and number normaliser, query forms per language, rank merge.

Each tool needs contract tests with stored real answers, including empty result, error, wrong character set and a page that lies about its date. A tool earns its place: after 20 runs drop those that never delivered an accepted claim.

## 13. Do first, and what stays open

**First:** (1) strict quote check in today's researcher; (2) sentence numbers instead of copied passages; (3) citations to quotes, not to pages; (4) second round for open slots; (5) copy groups and dates. These five need no new tool and few extra calls.

**Measure on our own questions**, because no study used our models and tools: share of sentences whose quote says all of it (checked by a person on 50 sentences); share of slots filled; false "not found"; planted copies and planted false numbers found. Compare 15, 40 and 100 calls on the same questions; if 100 is not clearly better than 40, remove it.

**Open:**
- How well a flash-lite model names the right sentence numbers. No study found; needs a test before the build relies on it.
- Whether 5 claims per checking call is right, and whether a free second provider is a better second look than the same model.
- The thresholds 0.6 / 0.8 / 40 % come from news in English; other languages and technical pages are untested.
- The guard refuses true claims too (rounding, "a third" for 33 %). The rate must be known, since each refusal turns a sentence into a bare quote.
- The call numbers in part 11 are my allocation from the evidence. They have not been run, and neither has the bot.
