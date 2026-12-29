# AutoForge

**Describe what you want. AutoForge specifies it, plans it, writes it, tests it, repairs it and hands you a
working project — using free AI models, on your own computer.**

AutoForge is a local software factory:

- **Builds software** from a plain-language request: web apps, command-line tools, static sites. Websites grow in
  short steps, each checked before it is kept, and you can add steps yourself. A tested *blueprint* of a complete
  business website (support chat, WhatsApp, order tracking) is included for when you want that site quickly.
- **Runs workflows**: automations made of automatic steps (models, tools, commands, web requests) and manual steps
  (approvals, questions to you), on a schedule, on a webhook or on demand.
- **Researches questions**: it searches, reads the pages, and answers with sources. A *deep* research shows the words of
  the page behind every statement and says what it did not find.
- **Improves itself**: tools, blueprints and workflows it builds can be *incorporated* — installed back into
  AutoForge after passing validation — and everything it researches lands in a searchable *research base* that
  later builds use.
- **Works a shift**: give it production hours (say 09:00–15:00) and a backlog; it works through the queue inside
  those hours, pauses when free model quota runs out, and continues when it is back.
- **Costs nothing to run**: one Node.js process, one SQLite file, no npm packages, free model APIs.

Everything runs on your machine. Your keys are stored encrypted and never leave it except to the provider they
belong to.

## What you need

- **Node.js 22.16 or newer, except version 23** — <https://nodejs.org> (the LTS installer is fine).
- **A free model source** — one of:
  - [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi) *(recommended)*: a free, self-hosted proxy that pools the
    free tiers of dozens of providers behind one address and one key. Install it, add your free provider keys in
    its dashboard, and copy the **unified key** from its Keys page.
  - a free key from a single provider (Google Gemini, Groq, Cerebras, OpenRouter, Mistral, NVIDIA …), or
  - a local model through [Ollama](https://ollama.com) or LM Studio (no key, slower, fully offline).

## Quick start

```bash
node bin/forge.js setup
```

The setup asks where your models are (FreeLLMAPI address and key, or another provider), tests the connection, and
asks for your production hours. The key is typed into a protected prompt (nothing is echoed) and stored encrypted.

```bash
node bin/forge.js start
```

This starts AutoForge and prints a sign-in link for the dashboard (default <http://127.0.0.1:4317>). Leave it
running. On Windows you can double-click `start.bat`; on macOS/Linux run `./start.sh`.

Build something from the dashboard ("What should I build?"), or from a second terminal:

```bash
node bin/forge.js build "A small web app to track my reading list with notes and ratings"
```

### The demonstration: a complete business website

```bash
node bin/forge.js demo
```

builds a deployable website from the `support-site` blueprint. **The blueprint is a finished, tested website that
ships with AutoForge. In this demonstration the model writes only the texts, colours and order stages for your
business. It does not write the website's code.** What AutoForge has written by itself so far, and how well, is
under "What has been checked, and what has not" below. The website has:

- public site (offerings, FAQ, enquiry / quote / order form, order tracking page);
- live chat that greets every new visitor, answers automatically and hands over to a person on request;
- WhatsApp: alerts to you for new visitors, chats, enquiries and orders; confirmations and order-progress updates
  to customers; automatic replies to customers who message your number; owner commands from your phone;
- a database of every visitor, customer, conversation, enquiry and order, with full history;
- an admin dashboard (inbox, leads, orders, customers, WhatsApp, knowledge base, settings);
- Dockerfile, free-hosting and tunnel guides.

When it is done, start the result and look at it:

```bash
node bin/forge.js run-project <name printed by the demo>
```

The site prints its address and, the first time, the generated password for its admin page (`/admin/`). Without a
WhatsApp connection it runs in demo mode: every message it would send is recorded on the admin page instead, and a
simulator there lets you play a customer's phone. `docs/WHATSAPP.md` inside the built project explains the real
connections step by step. [`examples/built-by-autoforge/support-site-demo`](examples/built-by-autoforge/support-site-demo)
shows one such build with screenshots.

Describe your own business instead of the sample one:

```bash
node bin/forge.js build "A website for Rosa's Bakery in Pune: custom cakes and breads, orders over WhatsApp +91 98xxxxxx10, open 8–20 daily" --blueprint support-site
```

AutoForge writes the configuration (texts, offerings, FAQ, order stages, colours) and **never invents contact
details, prices or testimonials**: anything you did not state is left empty and listed in the build report as
something for you to fill in.

## Your keys stay protected

- `node bin/forge.js setup` asks for a key in a hidden prompt. In the dashboard, **Settings → Models → Add a
  provider** has a password field for it. Both store it the same way.
- Keys are encrypted (AES-256-GCM) in the database with a key file that lives next to it; afterwards they are
  shown only as `••••abcd`. They are sent to the provider they belong to and nowhere else: not into prompts, logs,
  reports or exported ZIP files, and not into the environment of generated code.
- Never write a key into a build request or a chat. If you need one in a project AutoForge built, put it into that
  project's own `.env` file, which is left out of git and of downloads.

## Free models: what to expect

Free tiers are generous for chatting and tight for building. In our own runs with a single free Google Gemini key
the stronger free models were used up after about two builds a day; the light model that remained wrote small
projects well and failed harder ones. AutoForge does not hide that: it reports "NOT verified, 16 tests passed, 3
failed" instead of pretending, pauses when every model is exhausted, and continues when the allowance returns.

For hours of unattended work each day, pool several free sources: run FreeLLMAPI with a handful of provider keys,
or add two or three providers under **Settings → Models**. Every kind of work has a chain of models, and AutoForge
moves down the chain when one is overloaded, rate-limited or out of quota.

## How a build works

1. **Intake** — does a tested blueprint fit? If so, customise it; otherwise build from scratch.
2. **Specification** — features with testable acceptance criteria.
3. **Plan** — every file, its purpose, exports and dependencies; checked mechanically (no cycles, small files,
   every feature covered by code and by a test).
4. **Tests first, then code** — one file per model call, in dependency order. Each file must pass a syntax check,
   an import audit (no invented packages), a placeholder scan and an import test before it is kept.
5. **Unit by unit** — each module's tests run as soon as it exists (or, when they need files that come later,
   once everything is written); failures are repaired (at most three times), then rewritten from scratch once, and
   an independent model decides whether a stubborn test or the code is wrong.
6. **Whole-project verification** — all tests plus a real smoke run (the server is started and probed).
7. **Repair with regression control** — a repair that makes things worse is undone.
8. **Independent review** — a second model looks for real defects; fixes are kept only if checks stay green.
9. **Report** — `FORGE_REPORT.md` in the project lists what ran, what passed, which models wrote it, and what is
   *not* done. A project is called *verified* only if every check actually ran and passed.

Free models are slow and sometimes unavailable. AutoForge fails over between models, waits out rate limits, and
resumes exactly where it stopped — after a crash, a restart, or a night's sleep.

## Software in short steps

A weak model cannot write a whole application in one go: asked for a business website in one pass, the free models
produced one that did not pass its own tests ([what was measured](#what-has-been-checked-and-what-has-not)). So for
websites AutoForge grows the software **one step at a time**, and each step is finished and checked before the next
begins.

- **A step** is one feature with one to four *statements*: sentences about what a person does on a page or sends to
  an address, and what they then see. "A visitor who sends the form with a name and a message sees 'Thank you'."
- **It is built in a copy.** AutoForge plans the few files of the step against what the project really has (its
  tables, its addresses and what they answer, its pages), writes a test for every statement, then the code, and
  runs every check of the whole project in the copy, including all tests of every earlier step.
- **It is kept only when everything is green.** Then it is moved into the project. A step that fails leaves the
  project exactly as it was; you are told which statement failed, what was expected and what came, and where the
  attempt can be read. The project's folder only ever holds a state that passed.
- **Tests of kept steps are locked.** No later step, and no model, changes them. A later step that breaks an
  earlier feature is not kept.

A build of a website is this step repeated over the list of its features. When some could not be built, the
project is not called verified; it is called what it is, for example *Verified in part (2 of 5 features)*, with the
reason for each missing one.

You can also drive the steps yourself, one at a time:

```bash
node bin/forge.js step my-shop "Visitors can leave their phone number to be called back"
```

AutoForge shows you the statements it understood and waits for your yes, a correction, or a no. Then it builds,
checks, and says "Kept" with each statement and the test that checks it, or "Not kept, because …".
`forge steps my-shop` lists what the project has, what was tried and not added, and what is still missing;
`forge step my-shop --missing` tries the missing features again, for example the next day with a fresh allowance;
`forge check my-shop` runs every check again. The project page of the dashboard offers the same.

What checks a step, beyond the tests themselves:

| Check | What it measures |
|---|---|
| every statement has its test | a test named with the statement's number exists; such a test may only send requests and use pages, as a user would |
| the test checks this step | it must fail without the step, or with the step's server side switched off; a failed assertion that the test swallowed counts as failed |
| pages in a real browser | every page is opened in an installed Chrome, Edge or Chromium, and the step's page tests click and type as a person does |
| every address was used | each address of the project was answered successfully in some test |
| the stored data survives | a step may add tables and columns but not drop or empty them, measured on a database that already has rows |
| nothing else changed | only the files of the step differ, and what the checks saw is exactly what is kept |

Without an installed browser the steps are still built, but the project is called *Checks passed, pages not tried in
a browser* until `forge check` has run on a computer with one. Steps work on projects that were built in steps;
command-line tools and the small web stack are still built in one pass.

## Deep research

Ask a question whose answer has to be right, and read the evidence next to the answer:

```bash
node bin/forge.js research ask "How tall is the Bell Rock Lighthouse, and when was it first lit?" --depth deep --wait
```

In the dashboard it is the **Research** page, with *Deep* under "How thorough?".

**What it does.** It splits the question into the points that have to be known, searches, opens the pages and reads
them one by one. The language model never quotes: it only names the numbers of the sentences it means, and the program
copies these sentences, the link and the date from the page. Every statement is then compared with its sentences
twice, by the program (numbers, dates, names, a lost "not") and by a fresh question to the model. What does not pass
is shown in the words of the page or left out. Then it searches again for what is still open.

**What you get.** A short answer, the details, where sources disagree, how sure each point is and why, what was *not*
found, and a table of the evidence: the statement, the sentence of the page, the source, its kind and its date. The
last part says what was searched, which models were asked and how often. It can still be wrong: a page can be wrong,
and the checks miss things. The table is there so that you can look for yourself.

**What it costs.** Nothing but questions to your language model. You choose how many it may ask:

| `--size` | Questions to the language model |
|---|---|
| `small` | at most 15 |
| `medium` | at most 40 (when you say nothing) |
| `large` | at most 100 |

Many free models answer only about 20 questions a day. Then the research waits and goes on by itself the next day, as
long as AutoForge is running; nothing is asked twice. Without `--depth deep` you get the quick kind of answer: a few
pages, one text, a list of sources.

### How the roadmap makes it stronger

At the start the bot has a web search, a page reader and your own research base. Better sources have to be asked in
their own way: Wikipedia, lists of scientific papers, GitHub, the registers of software packages. AutoForge builds a
small tool for each of them, one after the other, with the same free models:

```bash
node bin/forge.js roadmap status deep-research    # the tools, and how far each one is
node bin/forge.js roadmap start deep-research     # build all that are missing, inside your production hours
node bin/forge.js roadmap build deep-research wikipedia-search --wait   # or one of them, right now
```

In the dashboard they are on the **Backlog** page, under "Tools for AutoForge itself". Each finished tool is used by the
next deep research without any further step; none of them needs a key.

The free models write these tools, and only these. What decides whether something is right comes with AutoForge: the
description of each tool, the recorded answers of its source that it has to pass, and the part of the bot that checks
and quotes. A tool is installed only when it also gives the right result for recorded answers that no model has seen,
and it may ask only its own source. One that cannot be built is tried again later, three times at most, and holds up
none of the others.

An update of AutoForge can bring a better description or better tests for a tool that you already have. Its line in
`roadmap status` then says so, and `roadmap start` builds it again. Until the new one has passed, the old one stays in
use.

`forge research sources` shows where a deep research searches and what each source has brought. A source that fails
three times in a row, or says that it gets too many requests, rests for a while; `forge research wake <id>` ends the
rest.
[`docs/ROADMAPS.md`](docs/ROADMAPS.md) explains how to add a source, [`docs/MEASURING.md`](docs/MEASURING.md) how to
measure whether a change made the research better.

## How AutoForge avoids repeating mistakes

Free models make the same mistakes again and again when they start from nothing. AutoForge therefore does not let
them start from nothing. Three things carry what was learned from one build to the next:

| | What it is | What it does for the next build |
|---|---|---|
| **Blueprints** | A complete, tested project that only needs its content (`blueprints/`). The business website is one. | The model writes the configuration, not the code. The blueprint's own tests decide whether the result is accepted. |
| **Starters** | Finished, tested foundation files for a kind of software (`starters/`). `node-web-service` holds routing, request bodies, protection against other websites, limits, the database, validation and the owner's sign-in. | The model writes only what is special about the project. It cannot change the foundation, and the foundation's tests run with the project's own. |
| **Lessons** | Short notes about a mistake that was really made: what went wrong, the rule, who a too strict rule would hurt, and how to check it (`knowledge/lessons/`). | The lessons that fit a request are given to the models that write the specification, each file, each test and the review. The report names them. |

Lessons grow by themselves. When a build had real trouble (a review finding that had to be fixed, a wrong test,
a file that had to be rewritten), AutoForge proposes at most two new lessons from it. A proposal is used only
after you approve it, because later builds will follow it: `forge lessons` or the **Lessons** page. The built-in
lessons come from two independent review rounds of AutoForge and of the website it builds
([the record](docs/reviews/2026-12-25-independent-review.md)); every active lesson is also a source in the research
base, so research steps and workflows find it.

Lessons are guidance for models and guarantee nothing. What guarantees something are the checks of a build: only
they decide whether a project is called verified. [`docs/LESSONS.md`](docs/LESSONS.md) explains the details,
[`knowledge/lessons/README.md`](knowledge/lessons/README.md) the format and how to write one, and
[`starters/node-web-service/template/docs/FOUNDATION.md`](starters/node-web-service/template/docs/FOUNDATION.md)
what the web foundation does.

## Everyday commands

| | |
|---|---|
| `forge status` | what is running, waiting or needs you |
| `forge build "<request>"` | build something now (`--gate spec,plan,release` to approve steps yourself) |
| `forge backlog add "<request>"` | queue work for the next production hours |
| `forge inbox` / `forge approve <id>` | questions and approvals waiting for you |
| `forge projects` / `forge run-project <name>` | what was built; start one |
| `forge step <project> "<what to add>"` | add one checked step to a project that was built in steps |
| `forge steps <project>` / `forge check <project>` | what it has, what is missing, what was tried; run every check again |
| `forge workflow generate "<description>"` | have a workflow written for you |
| `forge research ask "<question>"` | get an answer with sources; add `--depth deep` to have every statement checked, and `--size small`, `medium` or `large` |
| `forge research notes` | read the answers again |
| `forge research sources` / `forge research wake <id>` | where a deep research searches; use a source again that rests |
| `forge roadmap status deep-research` / `forge roadmap start deep-research` | the tools that make the research stronger; build those that are missing |
| `forge cap list` / `forge incorporate <project>` | capabilities; install something AutoForge built |
| `forge lessons` / `forge lessons match "<request>"` | what AutoForge has learned; what a build of this request would be told |
| `forge lessons approve <id>` | use a lesson that a build proposed |
| `forge providers test` | check the models; your own choice of models stays as it is, and every change is shown |
| `forge providers routes` | which models are used for what |
| `forge doctor` | check the installation |

(`forge` = `node bin/forge.js`.) The dashboard offers the same things with live progress.

## Safety

- Generated code runs in child processes inside its own project folder; file paths from models are confined to
  that folder and commands pass an allow-list.
- The dashboard is local-only, requires the sign-in link, and rejects requests from other websites.
- This is not a sandbox for hostile code: treat a request to AutoForge like running a script you asked someone to
  write. Review projects before you put them on the internet.

## What has been checked, and what has not

Everything below was run on 25 and 26 December 2026 on Linux with Node.js 22 (the web starter also on Node.js 24).
The numbers are of those days.

**Checked by running it**

- *AutoForge itself*: 1,749 unit tests, 221 integration tests (whole builds with a scripted model from request to
  report: pauses, resumes, starters, lessons, and steps in a working copy with an interruption at every point) and 31
  browser tests of the dashboard; strict type checks of AutoForge, the website blueprint and the web starter.
- *The business website* (the blueprint behind `forge demo`): its own tests (more than 900), a smoke test of 17 steps
  against the started site, and 25 journeys in a real browser. Three very different businesses were built from it
  through the real checks. Its code was written beforehand and is not written by AutoForge.
- *The web starter*: 291 tests of the foundation and a complete example application, including its pages in
  a real browser, on Node.js 22 and on Node.js 24.
- *Real builds in one pass with one free Google Gemini key*, the only real model provider this test environment
  could reach: a task list web application (29 tests), a CSV tool (23 tests) and a link shortener (13 tests, then
  used by a script the way a person would: 11 of 11 steps). All three ended "verified".
  `examples/built-by-autoforge/` holds them unedited.
- *What one pass cannot do.* The same small sign-up website was written six times in one pass by the weakest free
  model: five builds ended honestly "not verified", the sixth "verified" although the owner's page did not work when
  used. The business website of the demonstration, written from scratch in one pass, ended "not verified" (195 tests
  passed, 6 failed). This is why websites are now built in steps.
- *A trial before the step engine was written*: 220 calls of the weakest free model on 15 hand-made features, to
  find the form of request with which it writes page tests that check the right thing (5 of 9 features with the
  first form, 19 of 20 files with the final one) and valid plans for a step (27 of 27).
- *Real builds in steps, three times, the same sign-up website.* With the weakest models only: 1 of 3 features
  kept. With stronger free models first, while their 20 requests of the day lasted: 1 of 4 kept. On the final code:
  1 of 2 kept. Each time the kept feature was then used in a browser as a visitor and as the owner and did what its
  statements say; each time the next step failed its checks twice, was left out, and the project stayed as it was;
  each was reported truthfully as "Verified in part". One of them is in
  `examples/built-by-autoforge/pottery-in-steps/`. **So the steps keep their promise that nothing unchecked gets
  into a project, but with the free models that could be reached here, one build produced one working feature of a
  small website, not the whole website.**
- *Independent review.* Reviewers who had not written the code, each on a frozen copy, each finding reproduced with
  a script: 203 findings in four rounds and a confirmation pass for everything before the steps. Then, for the step
  engine: 44 findings (11 serious); after those were fixed, 18 further points (8 serious); after those were fixed,
  10 more (7 serious), of 29 points that were tried again with near variants. Most were ways in which a test could
  pass without checking its statement, and ways in which a step could damage what a site has stored. All were fixed
  by written decisions, each with a test of both sides. [The record](docs/reviews/2026-12-25-independent-review.md)
  lists every one. **The fixes of the last 10 points passed every suite and were not looked at again by an
  independent reviewer, and every round so far found variants that the round before had missed.** Whether a test
  really checks its statement can be measured ever more closely, and cannot be proved.

**Not checked, and limits**

- *A whole website from the free models.* See above. What the steps give you today is small, checked pieces and an
  honest account of what is missing; `forge step <project> --missing` tries the rest again, and you can add steps
  one at a time with wishes of your own. Stronger models than the free ones that were reachable here were not tried.
- *A kept step is checked against its statements, not against whether the project is useful without the steps that
  are missing.* In one real build the model put a sign-up form on the main page one step early; every statement of
  the kept step held, and the form did nothing yet. In another the public sign-up page was kept and offered no date,
  because dates are made on the owner's page, which was the step that failed. The report now names a route that only
  the tests call and no page offers. Use what was built before you rely on it: "kept" and "verified" mean that every
  check ran and passed, not that nothing is wrong.
- *Stricter checks keep fewer steps.* Each rule that refuses a test which may check nothing also refuses some honest
  tests of a weak model, and the model then has to write the test again within the same two attempts. The last
  rules were not tried with a real model.
- *Windows and macOS.* Everything ran on Linux. The code avoids what differs between systems, but nobody has run it
  there, including starting a browser for the page checks.
- *Real WhatsApp* (Meta's Cloud API, Baileys, CallMeBot), *real e-mail sending*, *real hosting* (Docker, Fly.io,
  Railway, Render) and a real Cloudflare tunnel. They were tested against stand-ins written from the providers'
  documents. Follow `docs/WHATSAPP.md` and `docs/DEPLOY.md` of a built site, and check the first real message and the
  visitor address under **Settings** yourself.
- *A real FreeLLMAPI server, Groq, OpenRouter, a local Ollama.* The test environment could not reach them, so they
  were tested with scripted answers only. `node bin/forge.js doctor` and `node bin/forge.js providers test` tell you
  what your own installation reaches.
- *Browsers other than Chromium*, for the dashboard, the website and the page checks of a step.
- *Steps for anything but websites.* Command-line tools and the small web stack are built in one pass as before.
- *Code of a step runs with your rights.* The tests and the software of a step run as you. AutoForge notices and
  tells you when they wrote outside their working copy, and does not keep such a step, but it cannot prevent the
  writing.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how it is built
- [`docs/API.md`](docs/API.md) — the dashboard API
- [`docs/LESSONS.md`](docs/LESSONS.md) — lessons: what they are, how builds use them, how they grow
- [`docs/ROADMAPS.md`](docs/ROADMAPS.md) — the tools that AutoForge builds for itself, and how to add one
- [`docs/MEASURING.md`](docs/MEASURING.md) — how to measure whether the deep research gives right answers
- [`docs/design/research-bot/`](docs/design/research-bot) — the deep research bot: its decisions and its interfaces
- [`docs/reviews/`](docs/reviews) — the independent reviews: every finding, every fix, and what was not covered
- [`blueprints/support-site/SPEC.md`](blueprints/support-site/SPEC.md) — the website blueprint
- [`docs/research/`](docs/research) — the evidence behind the design (code-generation techniques, WhatsApp API facts)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — engineering standards (also followed by AutoForge's own output)

## License

MIT
