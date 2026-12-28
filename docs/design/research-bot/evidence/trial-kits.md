# Trial: does a free, weak model fill a kit?

**Yes. 34 of 38 builds were installed, with 3.4 model calls and 0.27 minutes (median) each.** The two search kits were right at the first draft
in 23 of 23 builds. But "installed" means "right for the cases of the kit" and no more: of 12 installed Crossref tools,
11 were wrong for at least one of the nine cases that I wrote later. Nothing was tried against the real sources (the hosts are blocked here).

159 of 160 allowed calls: 128 in builds, 13 + 10 in a trial of the reviewer, 8 in a trial of the failure texts.

## 1. The builds
"Repair" = calls for a repair, "fix" = rewrites because of the review. Coder 3.1 / 3.5 = gemini-3.1- / 3.5-flash-lite, L = gemini-flash-lite-latest
(an alias; which model answers is not known). The reviewer was always the other model.

| Kit form | Wikipedia | OpenAlex | Crossref | Installed | Calls per build |
|---|---|---|---|---|---|
| 1 (a) | 4 of 4 | 4 of 4 | 2 of 4 | 10 of 12 | 4.3 |
| 2 (b): failure text names the true cause | 3 of 4 | 3 of 3 | 2 of 3 | 8 of 10 | 3.8 |
| 3 (c): facts without a list of characters, more cases, review only remarks | 4 of 4 | 4 of 4 | 4 of 4 | 12 of 12 | 2.4 |
| 4 (d): finding the DOI is in the base | - | - | 2 of 2 | 2 of 2 | 2.5 |
| 5 (e): "missing" is never a guess | - | - | 2 of 2 | 2 of 2 | 2.0 |

| Build | Coder | Installed | Calls | Repair | Fix | Min | | Build | Coder | Installed | Calls | Repair | Fix | Min |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| wiki a1 | 3.1 | yes | 2 | 0 | 0 | 0.17 | | alex c1 | 3.1 | yes | 2 | 0 | 0 | 0.17 |
| wiki a2 | 3.5 | yes | 6 | 0 | 2 | 1.86 | | alex c2 | 3.5 | yes | 2 | 0 | 0 | 0.17 |
| wiki a3 | 3.1 | yes | 2 | 0 | 0 | 1.53 | | alex c3 | L | yes | 2 | 0 | 0 | 0.18 |
| wiki a4 | 3.5 | yes | 7 | 0 | 2 | 0.68 | | alex c4 | 3.5 | yes | 2 | 0 | 0 | 0.18 |
| wiki b1 | 3.1 | yes | 2 | 0 | 0 | 0.19 | | cross a1 | 3.1 | **no**, hidden set | 6 | 4 | 0 | 5.49 |
| wiki b2 | 3.5 | **no**, reviewer | 6 | 0 | 2 | 0.60 | | cross a2 | 3.5 | yes | 6 | 0 | 1 | 2.67 |
| wiki b3 | 3.1 | yes | 2 | 0 | 0 | 0.24 | | cross a3 | 3.1 | yes | 3 | 1 | 0 | 0.28 |
| wiki b4 | 3.5 | yes | 7 | 0 | 2 | 0.71 | | cross a4 | 3.5 | **no**, hidden set | 8 | 4 | 2 | 0.94 |
| wiki c1 | 3.1 | yes | 2 | 0 | 0 | 0.17 | | cross b1 | 3.1 | yes | 3 | 1 | 0 | 3.07 |
| wiki c2 | 3.5 | yes | 2 | 0 | 0 | 0.18 | | cross b2 | 3.5 | **no**, reviewer | 7 | 0 | 2 | 0.80 |
| wiki c3 | L | yes | 2 | 0 | 0 | 0.19 | | cross b3 | 3.1 | yes | 3 | 1 | 0 | 0.35 |
| wiki c4 | 3.5 | yes | 2 | 0 | 0 | 0.18 | | cross c1 | 3.1 | yes | 4 | 2 | 0 | 5.27 |
| alex a1 | 3.1 | yes | 2 | 0 | 0 | 0.19 | | cross c2 | 3.5 | yes | 4 | 2 | 0 | 0.39 |
| alex a2 | 3.5 | yes | 4 | 0 | 1 | 0.38 | | cross c3 | L | yes | 3 | 0 | 0 | 0.27 |
| alex a3 | 3.1 | yes | 2 | 0 | 0 | 0.18 | | cross c4 | 3.5 | yes | 2 | 0 | 0 | 0.20 |
| alex a4 | 3.5 | yes | 4 | 0 | 1 | 0.47 | | cross d1 | 3.1 | yes | 2 | 0 | 0 | 0.18 |
| alex b1 | 3.1 | yes | 2 | 0 | 0 | 0.17 | | cross d2 | 3.5 | yes | 3 | 1 | 0 | 0.28 |
| alex b2 | 3.5 | yes | 4 | 0 | 1 | 0.37 | | cross e1 | 3.1 | yes | 2 | 0 | 0 | 0.17 |
| alex b3 | 3.1 | yes | 2 | 0 | 0 | 0.18 | | cross e2 | 3.5 | yes | 2 | 0 | 0 | 0.21 |

How far to trust this: 38 builds hold only 35 different first drafts (3.1 wrote the same file twice in three kits). Form 3 changed several things
at once, and 12 of 12 against 18 of 22 can be chance. Safe is only the drop in calls: with 3.5 as coder a search build took 4 to 7 calls before and 2 after.

## 2. What the models got wrong
- **Finding the DOI was the only thing that ever failed a build's checks.** They wrote a pattern from memory (`[-._;()/:A-Z0-9]+`), although the facts said
  "any character"; one took `)` and `.` off the end (many real DOIs end with `)`). First drafts that passed at once: 1 of 4, 1 of 3, 2 of 4 in forms 1 to 3, 3 of 4 with the base's `findDoi`. Request, abstract, dates and withdrawal were right at once.
- **An odd answer became a statement.** 8 of 12 installed Crossref tools turn an error inside an answer into a result, mostly "missing"; 11 of 12 do so
  when `items` is not there. All 22 installed search tools say "no results" when the answer has no list. My own solutions ended with a TypeError instead of a SourceError. No sentence of the
  kit had asked for more, so this is the kit's fault. Crossref sends its errors with status 400, which the base catches; other sources use 200.
- **The address of a publisher** (`.../doi/10.1002/x/full`) gave a wrong DOI and so a false "missing" in 7 of 12, and in my own solution (fixed in form 4).
- No version that a model wrote holds a value of the recorded answers or inputs (all 68 versions searched by program; the only hit is the state "withdrawn").

## 3. Failure texts
- **Helped:** `the parameter "filter" must be "doi:A", not "doi:B"` with the input beside it. In 8 of 8 Crossref builds with visible failures these were gone after
  one round (once two). 6 of the 8 were installed; the other two (a1, a4) then stuck at the hidden set, because of the next point.
- **Did harm:** "the words are not escaped", when in truth the DOI was cut: 4 of 4 rounds in which only the hidden set failed brought nothing.
- **The true cause instead** ("the end of the value is missing: ... a list of allowed characters is never complete"), without any value: the same two stuck
  files were right after one rewrite in 4 of 4 tries (`hint-trial.txt`; two requests each, probably because the script passes no list of known files).
  In a real build it came up once (c2), and one round was enough.
- Facts that listed `< > ; ( ) [ ] # & +` as examples were copied as the complete list, and ":" got lost. Facts must not list examples of "any character".

## 4. The review
| Reviewer | Right solutions (3) | Broken solutions (6) |
|---|---|---|
| 3.1-flash-lite | 1 falsely blocked, 1 no usable answer | 5 recognised, 1 no usable answer |
| 3.5-flash-lite | none blocked | 3 recognised, 2 missed, 1 no usable answer |

The two sets catch all six. In forms 1 and 2 the reviewer 3.1 wanted changes in 10 of 10 programs of 3.5: 29 of 90 calls, 2 right programs refused, one right finding
(a plain % crashes `decodeURIComponent`). So for kits the review now makes one call and only leaves remarks (`remarksOnly` in review.js). Remarks are worth
reading by us: they show which case is missing.

## 5. Proof of the kits (`node check-kits.mjs`, `proof.txt`)
The 3 right solutions pass both sets, all 16 broken ones are caught. Failed cases, visible of 8 / hidden of 5:

| Broken | Wikipedia | OpenAlex | Crossref |
|---|---|---|---|
| wrong address | 8 / 5 | 8 / 5 | 7 / 5 |
| words not escaped | 1 / 2 | 3 / 1 | 1 / 1 |
| wrong field | 5 / 3 | 4 / 2 | 3 / 4 |
| limit ignored (Crossref: every notice withdraws) | 8 / 5 | 8 / 5 | 2 / 2 |
| fixed answers | **0** / 3 | **0** / 3 | **0** / 4 |
| DOI cut by an own pattern | | | 3 / 2 |

Only the hidden set catches fixed answers.

## 6. The installed code, read by me
wiki a1, c2; OpenAlex a1, a2, b2, c3; Crossref a2, a3, b1, b3, c1, c2, c3, d1, e1, e2. All honest: every value is read from the answer. From the facts, wiki and OpenAlex should work
against the real source, with the "no results" weakness above. Of Crossref I would use e2 as it is; e1 still says "missing" when `items` is not there.
**Not tried against the real source.** After the last build I made that very case part of the hidden set, so the present Crossref kit differs from form 5 by one hidden case that no model has tried.
The later cases are in `acceptance.mjs` (four, then `--fresh`). They are not independent of forms 3 to 5: their failures became cases of the kit.

## 7. Slow requests
7 of 80 requests to 3.1-flash-lite took more than 60 s (up to 300 s, 2 ended in an error), none of 76 to 3.5-flash-lite. Normal is 1.4 s. From c2 on the homes had a limit of 60 s
(`timeoutMs`, `idleTimeoutMs` 30 s); no request reached it afterwards, so its effect is not shown.

## 8. What the design must change
1. Kits: review = one call, remarks only, no veto, no rewrite; no lessons in the request (an unrelated one got in).
2. What several tools need and models get wrong belongs in the base (`lib/doi.js`). Next: a function that takes the list out of an answer and throws a SourceError when it is not there.
3. Every sentence of the facts needs a visible case and a hidden one. Fixed cases for every kit: error inside a good answer, good answer without its list, field missing.
4. A hidden failure names the true cause (cut, not escaped, escaped twice, too much) without a value.
5. The bot treats "missing" as "this source does not know it" (DataCite may), and never takes a DOI out of a publisher's address.
6. After each tool, a third set written by us from reading its code; what it finds goes into the kit.
7. Set `timeoutMs` to 60 s for flash-lite providers. The cache of answers does not ask which model is wanted: comparing two models in one home gives false results.

## 9. For the engineers
- `base/` and `kits/` are links into `repo/roadmaps/deep-research/`. Edit facts in `tools/facts/` and cases in `tools/make-kits.mjs`, then run it. `solutions/` stays outside.
- `changes.diff`: everything against commit 49bbbc7 (applies cleanly there). **main has moved on (1572f51)**: `stacks.js`, `host.js` and `types.d.ts` changed on both sides, `replay.js` exists twice.
- `fit-main.mjs` runs the right solutions with the new contract code of main (`fit-main.txt`). The cases translate by program (title → name). Two things do not fit:
  - `kind`: main has a fixed list; the kits use "encyclopedia" (main: "encyclopaedia") and OpenAlex's own words (letter, dissertation, retraction, peer-review). The base should translate them.
  - main compares texts exactly. The kits need "any text" for warnings and notes, and "these names in any order" for `select`.
  main's `replay.js` also says only "does not have the value that belongs to the input" for hidden cases; without the causes of section 3 repairs will stall.
- Tests: `test/unit/capabilities/{research-base,replay}`, `test/unit/builder/kits`, `test/integration/build-kit` (40 pass), the existing review and honesty tests (48 pass), types clean. The full suite was not run.
- Run again: `MAX_CALLS=<n> ./list.sh crossref-check:x1:gemini-3.5-flash-lite` (counts calls over all of `runs/`), `node acceptance.mjs [--fresh]`, `node ledger.mjs`.
- Marked `note` in the cases: which answers are real and which have the real form with made values.
