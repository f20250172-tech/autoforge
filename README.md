# AutoForge

**Describe what you want. AutoForge specifies it, plans it, writes it, tests it, repairs it and hands you a
working project — using free AI models, on your own computer.**

AutoForge is a local software factory:

- **Builds software** from a plain-language request: web apps, command-line tools, static sites. Websites grow in
  short steps, each checked before it is kept, and you can add steps yourself. A tested *blueprint* of a complete
  business website (support chat, WhatsApp, order tracking) is included for when you want that site quickly.
- **Runs workflows**: automations made of automatic steps (models, tools, commands, web requests) and manual steps
  (approvals, questions to you), on a schedule, on a webhook or on demand.
- **Improves itself**: tools, blueprints and workflows it builds can be *incorporated* — installed back into
  AutoForge after passing validation — and everything it researches lands in a searchable *research base* that
  later builds use.
- **Works a shift**: give it production hours (say 09:00–15:00) and a backlog; it works through the queue inside
  those hours, pauses when free model quota runs out, and continues when it is back.
- **Costs nothing to run**: one Node.js process, one SQLite file, no npm packages, free model APIs.

Everything runs on your machine. Your keys are stored encrypted and never leave it except to the provider they
belong to.

## What you need

- **Node.js 22.13 or newer** — <https://nodejs.org> (the LTS installer is fine).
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
| `forge research ask "<question>"` | research the web into the research base |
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

Everything below was run on 25 December 2026 on Linux with Node.js 22. The numbers are of that day.

**Checked by running it**

- *AutoForge itself*: 1,413 unit tests, 113 integration tests (whole builds with a scripted model from request to
  report, with pauses, resumes, starters and lessons) and 15 browser tests of the dashboard; strict type checks of
  AutoForge, the website blueprint and the web starter.
- *The business website* (the blueprint behind `forge demo`): its own tests (more than 900), a smoke test of 17 steps
  against the started site, and 25 journeys in a real browser. Three very different businesses were built from it
  through the real checks.
- *The web starter*: 196 tests of the foundation and a complete example application, also used in a browser.
- *Real builds with one free Google Gemini key*, the only real model provider this test environment could reach:
  a task list web application (29 tests), a CSV tool (23 tests), a link shortener (13 tests, then used by a script the
  way a person would: 11 of 11 steps), and the business website of the demo, which was then walked through in a
  browser as a visitor and as the owner. All four ended "verified". `examples/built-by-autoforge/` holds them unedited.
- *The same small website six times on the web starter*, written by the weakest free model because the better one
  had used up its 20 free requests of the day. Five builds ended honestly as "not verified"; each showed one thing
  that a written rule had not prevented and that a check now measures. The sixth ended "verified" and was then used
  in a browser: visitors could sign up, but the owner's export failed and the owner's page did not open after
  sign-in. The first of these is now caught by a check; the second is the limit named below.
- *The business website written from scratch*, not from the blueprint, in one pass with the free models: honestly
  "not verified" (195 tests passed, 6 failed). Software of that size is beyond what one pass can do today; building
  it in short verified steps is being worked on.
- *Independent review*: four rounds and a confirmation pass by reviewers who had not written the code, each on a
  frozen copy, each finding reproduced with a script: 203 findings in all, from 37 in the first round (many serious)
  to one serious finding in the fourth. Every finding was fixed or decided, with a test.
  [The record](docs/reviews/2026-12-25-independent-review.md) lists all of them. In the confirmation pass 52 of 53
  fixes of the fourth round held; it named five more points, which are fixed and tested but were not reviewed again.

**Not checked**

- *Windows and macOS.* Everything ran on Linux. The code avoids what differs between systems, but nobody has run it
  there.
- *Real WhatsApp* (Meta's Cloud API, Baileys, CallMeBot), *real e-mail sending*, *real hosting* (Docker, Fly.io,
  Railway, Render) and a real Cloudflare tunnel. They were tested against stand-ins written from the providers'
  documents. Follow `docs/WHATSAPP.md` and `docs/DEPLOY.md` of a built site, and check the first real message and the
  visitor address under **Settings** yourself.
- *A real FreeLLMAPI server, Groq, OpenRouter, a local Ollama.* The test environment could not reach them, so they
  were tested with scripted answers only. `node bin/forge.js doctor` and `node bin/forge.js providers test` tell you
  what your own installation reaches.
- *Browsers other than Chromium.*
- *How a page behaves when a person uses it, for software written from nothing.* AutoForge has no browser. It checks
  such pages for what a browser would block, for elements and addresses that do not match between page, script and
  server, and it calls every route once. A weak model can still write a page that loads and then does the wrong
  thing. Use what AutoForge built before you rely on it; "verified" means that every check ran and passed, not that
  nothing is wrong. Blueprints do not have this limit: the pages of the business website are tested in a browser.
- *Stronger free models on the web starter.* Their daily allowance was used up, so only the weakest one was tried
  there.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how it is built
- [`docs/API.md`](docs/API.md) — the dashboard API
- [`docs/LESSONS.md`](docs/LESSONS.md) — lessons: what they are, how builds use them, how they grow
- [`docs/reviews/`](docs/reviews) — the independent reviews: every finding, every fix, and what was not covered
- [`blueprints/support-site/SPEC.md`](blueprints/support-site/SPEC.md) — the website blueprint
- [`docs/research/`](docs/research) — the evidence behind the design (code-generation techniques, WhatsApp API facts)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — engineering standards (also followed by AutoForge's own output)

## License

MIT
