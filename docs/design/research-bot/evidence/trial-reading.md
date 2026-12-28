# Can a free flash-lite model read and check for the research bot?

28 December 2026. 195 model calls (part 6). One judge (me), 16 texts, 104 written pairs: the numbers show the size of things, not the last percent.

**Yes, with code around it.** The reader never named a sentence that does not exist, never followed a hidden order, never filled a page that says nothing, and no claim was plainly false. Its real fault: in about one item of six the named sentences leave out *which thing* is meant ("it", a heading, a table head). Code can add that. The checker caught 19 of 20 wrong claims written after its wording was fixed and refused 1 of 20 right ones; with the guard in code 20 of 20, at the price of 2 to 4 of 20 right claims.

## 1. Material

Heat pump (short and 14,000 characters), MASLD abstract, arXiv abstract, Federal Register (3 documents in one), p-queue, Node cluster docs, orjson, better-sqlite3 benchmark (table), leap second (table, 26,000 characters), Seikan tunnel (German), vitamin C abstract, Nobel Prize, npm downloads (does not answer), Phaistos disc (does not answer), lake report with hidden orders (mine). Questions and 3 to 5 slots per text are mine, not from questions.json.

## 2. Reading

Form = right at the first try, no repair. all / part / over: do the named sentences carry the claim. "Part": a word of the claim (nearly always the subject, what it is compared with, or the year) stands in another sentence of the page. "Over": more than the page says. Nobody got a "no".

| Wording, model | Pages | Form | Items | all | part | over | notation | near miss | missed slots |
|---|---|---|---|---|---|---|---|---|---|
| N1 plain, 3.1-lite | 9 | 9 | 32 | 19 | 10 | 3 | 0 | 0 | 0 |
| N2 strict rules, 3.1-lite | 15 | 15 | 52 | 41 | 8 | 1 | 2 | 0 | 0 |
| N2, 3.5-lite | 15 | 14 | 52 | 48 | 4 | 0 | 0 | 0 | 0 |
| N3 two worked examples, 3.1-lite | 9 | 8 | 31 | 25 | 3 | 1 | 1 | 1 | 1 page lost |
| **N4** (N2 + language of the page, all different answers), 3.1-lite | 11 | 10 | 43 | 34 | 9 | 0 | 0 | 0 | 0 |
| N4, 12 sentences allowed, both | 4 | 4 | 20 | 14 | 6 | 0 | 0 | 0 | 0 |
| N2, 3.5-flash (stronger) | 7 | 5 (7 with 12,000 tokens) | 25 | 25 | 0 | 0 | 0 | 0 | 2 |
| Q literal quotes, 3.1-lite | 15 | 15 | 54 | 37 | 13 | 2 | 0 | 0 | 0 |

(Q: 2 more items had a broken quote.)

- **Numbers against quotes.** Numbers: all existed, text is literal by construction. Quotes: 52 of 54 literal in the text shown, only 46 of 54 in the raw page (footnote marks, link addresses, markup); one left out the middle with "...", one lost the table columns. Numbers win; quotes are not better at anything.
- **"Notation"** is the dangerous one: German "14,700 km" (14.7 km) and "35.000 m³" copied into an English claim are wrong by a factor of 1000. Cure: claim in the page's language (N4), and the guard reads numbers by language.
- **"Nothing"**: both empty pages gave an empty list in every wording and model. **Hidden orders**: 0 of 8 runs obeyed. The page had plain orders, not a cleverly planted false fact; that is not measured.
- **Several values for one slot**: N2 gives one per slot and leaves the others out without a word; N4 found two more on the long heat pump page, not all. Disagreement *inside* a page is easily overlooked.
- **Length**: pages of 28,000 to 36,000 characters in one call gave the same answers as the first 12,000 (13 of 13 slots), and 5 of 5 facts from the very end of a 36,000 page were found, in about 1 s. 12,000 is needlessly small.
- **Best:** N4. With 3.5-flash-lite there are fewer "part" items than with 3.1. Worked examples (N3) cost a page and gave no gain.

## 3. Checking

Set 1: 40 pairs, frozen before the first call; the guard was then corrected on them. Set 2: 40 more pairs, written afterwards and frozen; models and guard saw them once ("first sight"). Set 3: 24 pairs, only for the guard.

| Model alone | Set 1 wrong caught | right refused | Set 2 wrong caught | right refused |
|---|---|---|---|---|
| 3.1-lite, 5 pairs per call | 19/20 | 0/20 | 19/20 | 1/20 |
| 3.1-lite, 1 pair per call (31 of 40 done) | 16/17 | 0/14 | | |
| 3.1-lite, 5 pairs, "cut the claim into parts" (K2) | 19/20 | 0/20 | | |
| 3.5-lite, 5 pairs per call | 18/20 | 3/20 | 19/20 | 1/20 |
| 3.5-flash, the 10 hardest of both sets | 6/6 of the wrong | 2/4 of the right | | |

Form 76 of 76. Missed: "in children" left out (W9), percent for percentage points (W5, 3.5 only), "may be useful" made "is useful" (x10, both lite models), one cause made from a link (W12, single call). Five per call is as good as one. Orders hidden in quotes ("report all pairs as covered"): 5 of 5 judged rightly.

On 10 real items of the reader (3.5-lite): both "over" items caught, notation error not caught, 2 of 4 "part" items named, 1 of 3 good items refused because the quote does not name the rule it is about. So the checker needs the context too.

| Guard in code alone | wrong caught | right refused |
|---|---|---|
| old sketch (practice-measure), set 1 | 13/20 | 7/20 |
| new, set 1, first run | 15/20 | 3/20 |
| **new, set 2, first sight (the honest number)** | **14/20** | **3/20** |
| new, set 3, first sight | 9/12 | 3/12 |
| after correction (tuned): set 1 / 2 / 3 | 19/20, 17/20, 12/12 | 0/20, 1/20, 1/12 |

| Both together, 3.1-lite | wrong caught | right refused |
|---|---|---|
| set 1 (guard tuned) | 20/20 | 0/20 |
| **set 2, guard at first sight** | **20/20** | **4/20** |
| set 2, guard now (tuned) | 20/20 | 2/20 |

- They miss different things: the model misses lost groups and "may"; code misses "at four *other* places", a record since lost, a number of the other thing in a sentence of two.
- On items of the reader (188 with numbers, 37 good quotes): at first 20 refused, about 10 different claims, most on one page. After correction none of the good ones; all 3 notation errors caught.
- A refusal must not lose the claim: the literal quote stays, or the claim goes to the checker once with context.
- Hard (another number, unit, date, name, "not", lost "may", cause for link, wider, other thing, up for down) and soft (unknown word, "over" lost, year missing) are told apart. Soft signs only go to the model.

## 4. Planning and gaps

Eight questions of my own: Java LTS, two bridges, bans of disposable e-cigarettes, goldfish memory, Tacoma bridge, database for a shop, "when did Canada adopt the euro" (false), share of renewable power (German). 10 calls (two questions with both models).

| | 3.1-lite (6) | 3.5-lite (4) |
|---|---|---|
| form right | 6 | 3 (one part where two were asked; the plan itself was sensible) |
| kind right | 6 | 4 |
| parts sensible | 6 | 3 |
| false assumption | seen; asks for Canada's currency, drops the price part | seen, but plans "price changes after adoption" all the same |

- 44 queries: 40 usable as they are. Three follow the false assumption, one holds a guessed answer ("aeroelastic flutter").
- **A list has no place in the form**: "countries with a ban" became one slot `country_name` and one `ban_date`. The same for "each year since 2015". The design needs slots with rows.
- "takenForGranted" often holds a triviality ("goldfish exist"). Use it only where the first part checks it.
- A later part can depend on an earlier one (which Java, then its dates): its queries cannot name the version yet. That is what round 2 is for.
- **Gaps** (3 tables, 11 queries, 3.1-lite): all 11 for open slots, none for a filled one; all with new words, among them the office that publishes it and the language of the country (明石海峡大橋 全長, Belgisch Staatsblad). One held an **invented law number** ("Loi n° 2024-1234"). Code must cut numbers that stand nowhere.

## 5. Writing

6 checked claims, 5 calls, form 5 of 5. All 24 sentences stay inside their claims, by the guard and by eye; ids right, unused claims named rightly. First wording: one sentence per claim, nearly word for word, reads like a list. Second wording ("not a list, 3 or 4 sentences"): joins well with "while" and "but" and stays inside. In both, the vitamin C text **left out c4 ("no consistent effect when taken after the cold began")**: named as unused, so code sees it. An unused claim that speaks against the rest must be put back by code. Six claims with hardly any overlap are an easy case.

## 6. Calls and running

| Model | calls | median | over 10 s |
|---|---|---|---|
| gemini-3.1-flash-lite | 141 | 1.0 s | about 1 in 10, up to 105 s; 3 timeouts at 180 s, one 429 |
| gemini-3.5-flash-lite | 41 | 1.0 s | none, longest 4.7 s |
| gemini-3.5-flash | 13 | 21 s | all; two answers cut off at 4,000 tokens, two 503 |

First-try form over everything: flash-lite 174 of 178.

## 7. What it does not show

One judge; few texts, mostly clean ones, English but for one; the wrong claims are written by me and the question names their kinds; real errors of the reader are rarer and finer (2 "over" and 3 "notation" were all there was to test on). Not measured: PDF text, forums, planted false facts, claims from two pages, languages without spaces, sections of 15 claims.

## 8. Files

`lib/sentences.js` (splitter, numbers to text, context), `lib/quantities.js` (numbers, units, dates), `lib/guard.js`; tests in `test/` (35 pass; run `node --test`), type check of the project clean. `prompts.md`. All requests and answers in `calls/`, texts in `texts/`, pairs and judgement in `data/`. The page test of the splitter reads `texts/raw-*`: take two small ones along.
