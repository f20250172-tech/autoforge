# Measuring the deep research

Does the deep research give right answers, and did a change make it better? `forge research measure` asks it 24
questions with known answers and checks the reports. You need this only when you change AutoForge or want to compare
models.

## Begin with a short one

A whole measurement takes hours, with free models perhaps days. So go up in steps and stop at the first one that shows
a problem:

```sh
forge research measure --plan                                 # 1. how many model calls would it need? Asks nothing
forge research measure --judge gemini/gemini-3.5-flash-lite   # 2. is this model fit to be a judge? 6 calls
forge research measure --smoke --judge gemini/gemini-3.5-flash-lite   # 3. 6 questions, once: did something break?
forge research measure --all --judge gemini/gemini-3.5-flash-lite     # 4. 24 questions, three times each
```

| Step | How long | What it tells you |
| --- | --- | --- |
| 2. Test of a judge | A minute or two | Whether this model may judge at all |
| 3. `--smoke` | About 10 to 20 minutes | Whether something broke. Not whether a version is better |
| 4. `--all` | Some hours | Points that you can compare with another version |

These times are estimates. They come from ten real researches with a free Gemini model, which took 1 to 4 minutes each
on a network where most websites were closed. With open websites it may take longer. The long waits come from somewhere
else: many free models answer only a certain number of questions a day. When they have none left, the measurement says
so, waits and goes on by itself.

**What you see meanwhile.** Before the first call it says how many calls it may take. Then there is a line at the
start and the end of each report, and in between once a minute how far it is. From the second report on it also says
about how long the rest will take:

```
This normally takes up to 252 model calls: 240 for the research, 6 for the judges to read the reports, 6 to test
the judges.
Report 2 of 6: research ... About 10 min to go.
Report 2 of 6: about 60% done after 1 min
Report 2 of 6: done in 2 min with 14 model calls, 9 of 9 quotations are real
```

**You can stop at any time** with Ctrl+C. What is done is kept, and the last line shows the command that goes on:
`forge research measure --folder <folder>`. With `--plan --folder <folder>` you see how many calls are left. Only the
report it was working on may start again.

## What is checked

| Check | Who | What it finds |
| --- | --- | --- |
| Was every cited page opened, and is every quotation on it? | The program | Invented sources |
| Does every number stand in a quotation? | The program | Numbers from nowhere; a hint, "chapter 3" needs no proof |
| How many sources are independent? | The program | Pages of one site, and copies of one text, count once |
| Which expected facts does the report state, and which mistakes? | A model, the **judge** | Wrong or missing answers |

**A quotation** has to stand on the page word for word. Different quotation marks, line breaks and the marks of
footnotes do not matter. A report may leave out something and write `[...]`. The pieces have to stand in the same order
as on the page, and not further apart than about 1,500 characters, half a page of print. Only the pieces below a
heading that the quotation shows may be further apart. Then there are two cases:

- **Whole parts of the page** may be put together, as many as the report wants. Headings, points of a list, rows of a
  table and lines of facts such as `Height: 41 m` may be as short as they are. A sentence needs at least four words:
  "It is free." can be quoted alone, but not together with other pieces.
- **Something cut out of the middle of a sentence** is allowed at most twice, and each piece needs at least four words.
  What was cut out must not hold a word that turns the meaning around, such as "not", "never", "hardly" or "failed to",
  nor the limit in front of a number, such as "up to" or "<". No quotation may begin right behind such a word either.

**Names have to belong to what stands behind them.** "Windows 7" says little alone; it depends on whether "Supported:"
or "Not supported:" stands above it. So these are false, although every word is on the page:

- a heading, or a line with a colon or in bold letters, together with what stands below the next such line, for example
  a point from another list;
- the name of one fact with the value of another, or the name in one row of a table with cells of another row;
- on a page with several records, such as "Station: Kiel, Status: closed" and "Station: Bonn, Status: open", the name of
  one with a fact of another;
- a short piece from below a heading that the quotation leaves out.

This stops the usual ways of making a page say the opposite. It does not stop all of them: a word that the list does
not know can be left out, for example "only", and two true sentences can be put side by side so that they sound like
one thought. Some pages do not show what belongs together, for example a list of names and values without colons, or a
line above a list that has neither a colon nor bold letters. The judge, and you, may still notice that.

It can also happen that a real quotation is called false: when it puts together a sentence of up to three words, or
points of two lists without the line above the second one. Among the 338 quotations of 46 real reports there was none
such, but look at the page before you blame the bot.

**Points of a report:** the share of the expected facts, minus one half for each known mistake, but never below 0. A
report is "completely right" when it states every key fact, has no known mistake, names a source and all its evidence
is real. When only one of two judges sees a mistake, it costs half as much, and the report is not "completely right".

**The judge decides nothing alone.** Its "yes" counts only when it copies words that really stand in the report, and
when the number or name is there too. Before it may judge, it marks six made-up reports for which the right marks are
known. With more than one wrong "yes" or more than two wrong "no" in 35 decisions, AutoForge refuses it.

## What it costs

Normally up to so many model calls, with the size "medium" (40 calls per research) and one judge:

| | Reports | Calls up to |
| --- | --- | --- |
| Test of one judge | 6 made-up ones | 6 |
| `--smoke` | 6 | 252 |
| `--all`, three runs of each question | 72 | 2,958 |
| Comparison of two versions with `--all` | 144 | 5,916 |

Most researches need fewer: three real ones of this size took 10, 14 and 17 calls. A second judge adds one call per
report and 6 for its test. It can be more than the table says when something fails: a research that the web or the
models disturbed is done again, and so is an answer of the judge that cannot be used.

The calls count for the daily limits of your models, and you find them in your usage. After a crash or a closed window
they are added when you go on with the measurement. If you delete its folder instead, they are missing there.

## When something does not work

- **The web or a model does not answer.** This says nothing about the bot, so the research is thrown away and done
  once more at the end. If it fails again, the result says "could not be measured" and names the question, unless it
  is one of those that are kept back.
- **Three different questions in a row fail.** Then something is wrong that has nothing to do with the questions, for
  example no internet, or a search engine that refuses programs. A report also counts as failed here when its searches
  found nothing, or when no page could be opened. The measurement stops, also in the second round. You get the result
  of everything that is there. The reports from this outage are not counted: when you go on with `--folder`, they are
  asked again. Look first whether this computer reaches the internet and whether `forge doctor` finds a problem. If both
  are fine, wait an hour or two.
- **You go on, and it is not over yet.** Then the first report that fails stops the measurement again, and is not
  counted either. As soon as one report works, it takes three failures in a row again.
- **"No page could be opened".** The search had results, but not one page behind them could be read. Some networks, for
  example in companies, let a search engine through and block other websites. Try it on another network.
- **A judge gives no marks.** The reports are kept. The result says how many have no marks, and the last lines show the
  command that goes on. Then only a judge is asked again, and no research is repeated.
- **It stops at the same three questions every time,** and the rest works. Then these cannot be measured on your
  computer, and this measurement cannot be finished. You still see its result, but a comparison with it says "cannot be
  said", because three of 24 questions are too many to leave out.
- **An outage of only one or two questions** is not noticed as one. They count as "could not be measured", or as wrong
  when the search answered but found nothing, or no page could be opened. The result names them, so look at them before
  you trust it. When the internet comes and goes, there can be many of them. A comparison says "cannot be said" when one
  side has clearly more such reports than the other: more than two, and more than one in ten.
- **A second window** cannot work on the same measurement. It says so and changes nothing.
- **Something has changed in between:** the program, its installed tools, the models in your settings or the
  questions. Then the measurement does not go on, because its reports would come from two different versions. The
  message says what changed and what to do.

For programs that start it: the exit code is 0 only when the measurement came to its end and at least one report could
be measured. With `--judge`, at least one report also needs its marks. Otherwise it is another number.

## What happens to your data

Everything is kept in a folder below `measurements` in your data directory; `--folder` chooses another one.

The bot works in a data directory of its own, inside that folder. It starts with an empty research base and uses no
lessons. It takes along your models, your web search and copies of your installed tools. In your own data only the
model calls are added.

Your keys are never written into it: they stay in the memory of the program and are gone when it ends, also after a
crash. What stays after a crash or a stop is this data directory, without keys, with the unfinished research. It is
used when you go on and removed when the measurement is complete. If you do not want to go on, delete the folder.

## How to compare two versions

1. Decide on the number of runs before you start. Adding runs until the result looks good makes false alarms.
2. Measure both versions in the same days, with the same models and judges, because free models and web pages change.
   The old version is a second copy of AutoForge; start it with `--home <your data directory>`.
3. Both have to be measured by the same program. If `src/research/measure` differs between them, copy this folder from
   the newer version into the older one before you start. Otherwise the comparison is refused.
4. Measure the old version twice first and compare it with itself. This should say "no difference seen".

```sh
forge research measure --compare <older folder> <newer folder>
```

| Result | Meaning |
| --- | --- |
| **better** | At least 5 points more, by chance in at most 5 of 100 cases, and not clearly more failures |
| **worse** | At least 5 points less, by chance in at most 5 of 100 cases |
| **no difference seen** | There may be one. Equal versions differ by up to 9 points with `--all`, 29 with `--smoke` |
| **cannot be said** | More than one in ten questions has no points on one side. Perhaps only the easy ones are left |

A clear loss is always said. With "worse" it is the verdict, also when other checks got better. With "cannot be said" it
stands in the line below: "But in the questions for which both have points, the second one is clearly worse". A clear
gain is not said there, because the missing questions may be the ones that went wrong.

"Clearly more failures" means at least 4 more reports that did not come out, or at least 3 more reports with a false
quotation, and in both cases at least 4 more of 100. These checks always stand next to the result.

### How far you can trust this

We let the real program compare two made-up versions thousands of times, with 24 questions and three runs each. "2 %
failures" means that 2 of 100 reports do not come out and 2 of 100 have a false quotation, in both versions.

| What is true | No failures | 2 % failures | 5 % failures |
| --- | --- | --- | --- |
| Both are equal, but it says "better" | 2 of 100 | 2 | 1 |
| Both are equal, but it says "worse" | 2 | 2 | 2 |
| 5 points better, and it says so | 16 | 14 | 11 |
| 10 points better, and it says so | 50 | 40 | 32 |
| 15 points better, and it says so | 81 | 70 | 56 |

The other direction, with 2 % failures: a version that is 15 points worse is called worse in 76 of 100 cases. A
version that is 15 points better, but gives false quotations in 12 instead of 2 of 100 reports, is still called better
in 4 of 100 cases; with 7 instead of 2 in about 26 of 100.

So `--all` finds big steps and misses most small ones. With one run instead of three, a gain of 15 points is found in
34 of 100 cases. Each number comes from 4,000 to 20,000 comparisons. The made-up versions behave as we think that real
ones do, which has not been checked with real reports yet.

## How to read a result

- Look at false quotations and missing reports first. One of them matters more than some points.
- Read `look-at-these.md` in the folder. It shows ten decisions of the judge, chosen by chance, and everything two
  judges did not agree on. If more than one of the ten is wrong, do not use the measurement.
- Eight questions are kept back. You see only their common result, never which of them went wrong. Do not open the
  folder `not-to-be-read`: who knows these reports starts to build the bot for these questions.
- Without a judge only numbers, names and dates are looked for, and no mistakes. Such points are lower or higher for
  other reasons; never compare them with points from a judge.

## What it cannot tell

- How good the bot is with your questions: 24 are few, and they are about facts that can be checked.
- Which kind of question it is good at. There are only a few of each kind.
- Whether a report is well written, or complete beyond the expected facts.
- Whether a source is right. A quotation can be real and its page wrong.
- Whether two true numbers were swapped; only the judge can notice that.
- Whether two addresses are the same paper. The page of a journal and the page of a library about one paper count as
  two sources.

## Which free models can be a judge

Measured on 28 December 2026 with the six made-up reports, 35 decisions per test, two tests per model:

| Model | First test | Second test |
| --- | --- | --- |
| gemini-3.1-flash-lite | 35 of 35 right | 35 of 35 |
| gemini-3.5-flash-lite | 35 of 35 right | 35 of 35 |
| gemini-flash-lite-latest | 34 of 35 right | 34 of 35, the same mistake |

All three pass. Two tests with the same reports are not two independent proofs, and all three come from one maker, so
they may share their mistakes. Two judges from different makers would be better; that has not been tried yet.

## Looking after the questions

They are packed in `src/research/measure/questions.packed`, so that no search on the web or in code finds the answers,
least of all the bot itself. This is no secret, only out of the way. Please never write a question or an answer into
code, tests, documents or issues. A test looks through all files for six words in a row from a question, and names the
file when it finds some.

```sh
node bin/measure-questions.js unpack          # into the folder measure-unpacked, which git ignores
node bin/measure-questions.js check           # is the form right?
node bin/measure-questions.js check --links   # do the proofs still stand on their pages?
node bin/measure-questions.js pack            # back into the repository
```

After any change to the questions, results from before cannot be compared with new ones.
