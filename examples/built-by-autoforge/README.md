# Built by AutoForge

Unedited output of real AutoForge runs, kept as evidence of what the pipeline produces.

## `task-list/`

Request: *"Build a small web app to keep a personal task list. I can add a task with a title, mark it done or not
done, and delete it. Tasks are stored in a SQLite database so they survive a restart. Provide a JSON API and one
simple page that uses it."*

Written from scratch on 2026-12-25 by free Google Gemini models (`gemini-3.5-flash`, `gemini-3.5-flash-lite`,
`gemini-flash-latest`) through AutoForge: 14 files, 29 tests, every file accepted on its first attempt, all checks
passed (`task-list/FORGE_REPORT.md`). During the run the provider answered 11 calls with "overloaded", a dropped
connection or a timeout; AutoForge failed over to the next model each time, and the run was resumed twice after
the process was stopped. `task-list-screenshot.png` shows the result in a browser.

```bash
cd task-list
npm test
npm start      # then open http://localhost:3000
```

## `csv-to-json/`

Request: *"Build a command-line tool called csvkit-lite that converts a CSV file to JSON. It must handle quoted
fields that contain commas, escaped double quotes and line breaks. Options: --filter column=value …, --select a,b,c …,
--pretty …, and --out file …. Report clear errors for a missing file or an unknown column."*

Written from scratch in about two and a half minutes, mostly by `gemini-3.5-flash-lite` after the larger model's free
daily allowance ran out mid-build (AutoForge switched models and carried on). One generated file had a syntax error;
the gate rejected it and the second attempt passed. 23 tests, all checks passed.

```bash
cd csv-to-json
npm test
node bin/cli.js --help
```

## `pottery-in-steps/`

Request: *"A sign-up page for a pottery workshop. Visitors enter their name, an e-mail address or a phone number,
and choose one of three workshop dates. Each date has at most 8 places; a full date cannot be chosen. The owner
signs in and sees who signed up for which date, can remove a sign-up, and can download the list as a CSV file."*

Built **in steps** on 2026-12-26 by free Google Gemini models (plans and reviews by `gemini-3.5-flash` while its 20
requests of the day lasted, code mostly by `gemini-3-flash-preview` and the "lite" models), 107 model calls. This is
an honest example, not a success story: AutoForge specified four features and **kept one**. Step 1 (the main page,
and the owner's page for the workshop dates) was refused once by the independent review, kept at the second attempt,
and does what its four statements say when used in a browser (`screenshot-owner-sets-dates.png`,
`screenshot-public-page.png`). Step 2 (the sign-up) broke a statement of step 1 by changing the wording of a message,
could not be repaired in six rounds, and was left out; the project stayed exactly as it was after step 1. Steps 3 and
4 need step 2. `FORGE_REPORT.md` says all of this: "Verified in part (1 of 4 features)", each statement with the
test that checks it, why each missing feature is missing, and which model wrote how many lines (607 by models,
about 11,000 of the delivered foundation). One thing to notice on the screenshot of the public page: the model put a
sign-up form there one step early. Every statement of step 1 holds, and that form does nothing yet.

```bash
cd pottery-in-steps
npm test       # 273 tests: the foundation's, and the kept step's request test and page test (needs Chrome, Edge or Chromium)
npm start      # then open http://localhost:3000 ; the owner's password is printed once
```

With AutoForge installed, `node bin/forge.js step <project> --missing` would try the three missing features again.

## `support-site-demo/`

The demonstration: `node bin/forge.js demo`, run again on 2026-12-25 on the final code, after the four review rounds
and the confirmation pass, with a free Google Gemini model (`gemini-flash-lite-latest`; the larger free models had
used up their daily allowance or were overloaded, and AutoForge moved on to the next model by itself after three
failed calls). AutoForge copied the tested
`support-site` blueprint, let the model write the texts, colours and order stages for an imaginary candle studio,
refused to invent contact details, ran the site's 920 tests, its end-to-end smoke check and the secret scan, and
reported "verified" after about two minutes.

- `FORGE_REPORT.md`: the report AutoForge wrote.
- `site.config.json`: everything the model wrote. The rest of the project is the blueprint in
  `blueprints/support-site/template/`.
- `screenshots/`: the built site in a browser, driven by a script as a visitor and as the owner: home page, the
  support chat with a hand-over to a person, an order placed through the form, the admin overview, the owner moving
  the order with a note, the WhatsApp outbox (demo mode: messages are recorded, not sent), the inbox, and the
  customer's tracking page showing the note.

The first attempt of this demo ended with the sample content instead: two test files of the blueprint assumed the
sample furniture shop, so the customised site failed its own checks and the builder fell back, as designed. The
blueprint was fixed and `test/integration/blueprint-configs.test.js` now runs its checks with three very different
businesses.

## `url-shortener/`

Request: *"A URL shortener web app. POST /api/links with JSON { url } stores the link and returns a short code of six
letters and digits; only http and https addresses are accepted … GET /:code redirects to the stored address and
counts the click … Links are stored in SQLite so they survive a restart. One simple page …"*

Built on 2026-12-25 after the independent review, so it went through the hardened checks: every planned file must
exist and pass its gates, the test report cannot be forged or cut short by the project, and a secret scan runs.
Written in under five minutes, almost entirely by the light free model (`gemini-flash-lite-latest`): the stronger
ones were out of allowance, retired or overloaded, and 17 calls failed over. 13 tests; the report shows the five
checks. Afterwards a script used the running app the way a person would: created links, followed them, tried
`ftp:`, `javascript:` and broken input, asked for an unknown code, restarted the server and found links and click
counts intact. All eleven checks passed.

```bash
cd url-shortener
npm test
npm start      # then open http://localhost:3000
```

## `research-tools/`

The 15 tools of the deep research bot, as free models wrote them in one go on 2026-12-28: `forge roadmap start
deep-research`, then `forge start`. After 15 minutes and 36 answers of free Google Gemini models all of them had passed
at the first attempt and were installed. 11 were right as first written; 4 needed one or two rounds of repair inside
their build. During that time the provider refused or dropped 12 calls, and AutoForge changed to another
model each time.

Each folder holds the one file that a model wrote (`search.js`, `check.js` or `date.js`, 54 to 160 lines) and the report
of its build. **Everything else was not written by these models:** the description of each source, the recorded answers
that decide whether a tool is right, and the shared base with the parts that models kept getting wrong
(`roadmaps/deep-research/`). In the first round, before that base had them, 9 of 12 passed at the first attempt.

Tried on the real services afterwards: npm, PyPI, GitHub projects and GitHub issues gave right answers, 15 of 15
questions. The sources of the other tools could not be reached from the computer where this was made, so those rest on
the recorded answers alone.
