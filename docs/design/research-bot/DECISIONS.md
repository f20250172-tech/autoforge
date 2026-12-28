# Research bot: decisions

The request: AutoForge shall build small programs, one after the other and each checked thoroughly, that slowly and
steadily make up a strong deep research bot with many tools. Everything free, on one computer, with weak models.

## R1. Who writes what

- **AutoForge with the free models writes the tools**: one source, one reader or one signal per program.
- **The trust core is part of AutoForge and written by hand**: quote check, claim guard, binding of citations, copies,
  coverage, stopping, the report. A faulty tool can make the bot blind in one place; it must not make it lie.
- **The kits are written by hand**: the tested base, the fixed specification, the contract tests with recorded answers.
  Facts, names, expected values and tests never come from the model that writes the program. (Two earlier tool builds:
  one failed on expected values that the model had invented, the other had an answer for a test written into its code.)
- The README and every report say which part was written by whom.

## R2. A kit is a build stack

`roadmaps/<roadmap>/<item>/` holds data, `roadmaps/<roadmap>/base/` the tested base that all items share. The builder
gets it as the stack `kit:<roadmap>/<item>`: specification and plan are fixed, all files but one are foundation files
that no model may change. A kit is never offered to a model as a choice for ordinary projects, and the public build
request does not accept one: only a roadmap (or `forge roadmap build`) names it.

## R3. A hidden second set of recorded answers

Code with the recorded answers written into it passes every open test. So `held-back.json` is checked last, only when
everything else passed, in the child process. It is never copied into a project, a request or a report. A failure names
the field and the true kind of mistake (cut off, not escaped, escaped twice, too much), never a word asked for, an
expected value, a value found, a path or the number of the case. A vague or wrong hint stalled every repair in the trial.
Two repair rounds in which only this check fails end the repair.

Every kit is proven in our own tests: one right solution passes both sets, five broken ones (wrong address, words not
escaped, wrong field, limit ignored, fixed answers) are caught. The solutions stay outside `roadmaps/`.

## R4. Roles

A tool says in its manifest what it is for (`offers.role`), and the contract of that role is checked at installation.

| Role | Asked for | Answers |
|---|---|---|
| `research.search` | words | results: title, link, snippet, and when the source has them date, kind, text that may be quoted |
| `research.read` | a link of its hosts | the clean text of that document |
| `research.check` | a DOI, a link or a title | found, missing, withdrawn, unclear |
| `research.date` | a page with its HTML head | the date of publication and where it was found, or nothing |

`goodFor` comes from a fixed list: general, science, medicine, software, experience, numbers, law, books, news, archive.

## R5. Rights of a tool with a role

Such a tool runs without a person watching. So: risk `network` or `safe` only; no project folder; https and only the
hosts in its manifest, redirects checked again; started with Node's permission model (reads its own folder, writes its
data folder, no programs, no workers; tried on 22.13.0, 22.24 and 24); no keys, no secrets, a neutral client name. A contact
address for the owner is a setting and empty by default. What a tool returns is quoted material, never an instruction.

Behind a proxy (`NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`) the address of a host cannot be checked at the socket, because
the proxy looks it up. Then the host list still applies, private addresses and local names are refused as written, and a
host in `NO_PROXY` is connected directly with the full check. The same rule makes reading pages work behind a proxy.

## R6. Sources rest, runs go on

Pauses between two requests, daily numbers and rest after "too many requests" live in the table `research_sources`,
because a tool forgets everything between two calls. Three failures in a row: rest for 10 minutes, then double, at most
6 hours; one success clears it. A resting or broken source never ends a run and is named in the report. The table also
counts what a source has brought (calls, results, claims used), so that a person sees which tools earn their place.

## R7. The roadmap runs through the backlog

One command puts all missing items into the backlog; production hours build one after the other. An item is done when
its tool **is installed**, not when its build ended. Otherwise it is tried again after 12 hours, at most 3 times, as a new
run with a new project. It never blocks the next item. A person can start one item at once, stop the rest, or try again.

## R8. The bot is `research` with depth `deep`

Command line, API, workflows and the research page work from the first day, also while no tool is installed: then the
existing web search and page reader are its only sources. Sizes: `small`, `medium`, `large` with at most 15, 40 and 100
model calls. `quick` and `standard` stay as they are.

1. **One model call reads one document.** Never several documents in one call.
2. **The model points, code quotes.** Pages are numbered sentences; the model answers with numbers and one short claim.
3. **Two checks per claim**: code (numbers, names, dates, "not", cause words), then a fresh model call that sees only
   claim, quote and context. What is not fully carried becomes the quote itself, or is dropped.
4. **Copies are grouped before reading** and count as one origin.
5. **Code decides** the number of parts, when to stop, how sure the answer is, and keeps back the calls for writing.
6. **A second round always**, aimed at what is still open. A third only in `large`.
7. **What the question takes for granted is checked like a claim** (a question can rest on something false).
8. **Written section by section, only from checked claims.** A sentence with a number or name that is not in its claims
   is refused.
9. **What was not found is part of the answer.**
10. Every model call and every tool call is a durable step: a run that meets the daily limit goes on the next day.
11. When a stage fails, the result gets poorer and stays true: a quote for a claim, a list for a paragraph.

## R9. Measuring

Tools are judged by their contract tests. The bot is measured with a fixed set of 24 questions at milestones, never after
each tool: 24 questions with 3 runs each see a gain of 15 points in 8 of 10 cases and 5 points almost never. The questions
have their answers beside them; this repository is public, so they are stored packed and not readable for a search
engine, and they never go into the research base or the lessons.

## R10. What the two trials with the free models changed

Two trials on 28 December 2026, 354 model calls ([kits](evidence/trial-kits.md), [reading](evidence/trial-reading.md)):
34 of 38 tools were built and installed with 3.4 calls each; the reader named only sentences that exist and followed no
planted order; code and model together caught 20 of 20 wrong claims. Small numbers, one judge. What follows from them:

**Kits**
- The model's review of a kit build makes **one call and leaves remarks only**: no rewrite, no veto. In the trial it took
  29 of 90 calls, refused 2 right programs and found one real defect. The two sets of answers judge the program.
- No lessons go into the request of a kit build. Its rules are complete.
- What several tools need and models get wrong stands in the tested base: finding a DOI, taking the list out of an answer.
- **An answer that is not understood is an error, never a result.** "Nothing found" and "missing" may only be returned
  when the source says so. All 22 search tools of the trial failed here, because the kit had not said it.
- Every sentence of the facts has a visible and a hidden case. Three cases belong to every kit: an error inside a good
  answer, a good answer without its list, a field that is missing.
- Facts give no examples of "any character": models copy them as the complete list.
- "Installed" means right for the cases of the kit. A tool is therefore read and tried with new cases after it is built;
  what that finds goes into the kit, and the tool is built again.

**Reading and checking**
- Sentence numbers, not copied quotes. One page per call, up to **30,000** characters.
- The claim is written in the language of the page and translated only when the report is written ("14,700 km" in a German
  text is fourteen point seven).
- An item may name 12 sentences. A form that is wrong in one item loses that item, not the page.
- Code adds a **context** to each quote (title, heading above, sentence before, first row of the table) and gives it to
  both checks. One item in six rested on a subject or year that stood in another sentence.
- The guard knows **hard** problems (refuse) and **soft** signs (the model decides). A refused claim becomes its quote.
- Five claims in one checking call. Both checks run on every claim that is used, because they miss different things.
- A list asks for a table: one row for each thing found, not one slot.
- A question may have one part only. What it takes for granted is looked up first; the rest is planned after that.
- Names, numbers and years in a query that stand nowhere in the question, the plan or a page that was read are cut out.
- A checked claim that speaks against the others and that no sentence uses is put back into its section by code.
- Models: the small ones for everything. A thinking model needs an answer limit of 12,000 tokens or more.

## R11. The guard is a first filter, not a proof

On 24 pairs of claim and quote that nobody had used to correct it, the guard caught 7 of 12 wrong claims and refused 2 of
12 right ones. On the sets it was corrected with it looks nearly perfect; those numbers say nothing. Therefore:

- **Every claim that gets into a report is checked by a fresh model call**, also when the guard noticed nothing.
- What the guard is not sure about goes to that call as a question ("the quote says 'up to'. Is it lost in the claim?").
- The misses of these 24 pairs stay listed in `test/unit/research/deep/guard-pairs.test.js` and are not tuned away. Who
  improves the guard writes new pairs first and measures with those, once.
