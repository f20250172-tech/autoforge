# AutoForge

**Describe what you want. AutoForge specifies it, plans it, writes it, tests it, repairs it and hands you a
working project — using free AI models, on your own computer.**

AutoForge is a local software factory:

- **Builds software** from a plain-language request: web apps, command-line tools, static sites — and whole
  products from tested *blueprints* (a deployable business website with support chat, WhatsApp and order tracking
  is included).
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

builds a deployable website from the `support-site` blueprint:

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

## Everyday commands

| | |
|---|---|
| `forge status` | what is running, waiting or needs you |
| `forge build "<request>"` | build something now (`--gate spec,plan,release` to approve steps yourself) |
| `forge backlog add "<request>"` | queue work for the next production hours |
| `forge inbox` / `forge approve <id>` | questions and approvals waiting for you |
| `forge projects` / `forge run-project <name>` | what was built; start one |
| `forge workflow generate "<description>"` | have a workflow written for you |
| `forge research ask "<question>"` | research the web into the research base |
| `forge cap list` / `forge incorporate <project>` | capabilities; install something AutoForge built |
| `forge providers test` | try the models; those a provider no longer offers are left out |
| `forge providers routes` | which models are used for what |
| `forge doctor` | check the installation |

(`forge` = `node bin/forge.js`.) The dashboard offers the same things with live progress.

## Safety

- Generated code runs in child processes inside its own project folder; file paths from models are confined to
  that folder and commands pass an allow-list.
- The dashboard is local-only, requires the sign-in link, and rejects requests from other websites.
- This is not a sandbox for hostile code: treat a request to AutoForge like running a script you asked someone to
  write. Review projects before you put them on the internet.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how it is built
- [`docs/API.md`](docs/API.md) — the dashboard API
- [`blueprints/support-site/SPEC.md`](blueprints/support-site/SPEC.md) — the website blueprint
- [`docs/research/`](docs/research) — the evidence behind the design (code-generation techniques, WhatsApp API facts)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — engineering standards (also followed by AutoForge's own output)

## License

MIT
