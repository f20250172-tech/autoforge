# Independent review, 25 December 2026

After the product was complete and its own tests passed, reviewers who had not written the code were asked to
break it. Every finding had to be reproduced with a script against the real code. Then the fixes were attacked
in the same way by other reviewers, and what they found was fixed again. This file is the record of all of it,
including the defects that the first round of fixes introduced.

Not covered by any round: Windows and macOS, real WhatsApp, Meta, CallMeBot, Baileys and SMTP servers, real
hosting platforms, browsers other than Chromium, and what each reviewer lists as not covered.

Round 1 found 37 defects.

## Round 1: the review

### The website: security and privacy

| # | Severity | Finding | Where |
|---|---|---|---|
| 1 | high | A stranger can add their own phone or e-mail to another person's customer record and then receive that person's order updates | `site: src/customers.js` |
| 2 | medium | Anybody can keep the owner locked out of the admin login for as long as they like | `site: src/auth.js` |
| 3 | medium | Naming a second person in the chat moves the whole conversation to that person, so it leaks into their export and survives deletion of the first person | `site: src/chat/engine.js` |
| 4 | medium | "Delete personal data" leaves earlier or additional contact details of the same person behind | `site: src/customers.js` |
| 5 | medium | The public form can send an attacker's text and link to any e-mail address in the business's name | `site: src/notify/templates.js` |
| 6 | low | A sign-in with the old password during a password change stays signed in afterwards | `site: src/auth.js` |
| 7 | low | One visitor can occupy all live connections, including the owner's | `site: src/http/sse.js` |

### The website: chat, WhatsApp and notifications

| # | Severity | Finding | Where |
|---|---|---|---|
| 1 | high | WhatsApp assistant answers an auto-responder forever, with no limit (real money) | `site: src/whatsapp/index.js` |
| 2 | high | The web chat gets round the form's limit: anyone can make the business send WhatsApp messages to strangers | `site: src/chat/engine.js` |
| 3 | high | One visitor can silence all owner alerts, including real orders, for 24 hours in 10 minutes | `site: src/notify/index.js` |
| 4 | high | US and Canadian numbers typed without +1 are accepted as foreign numbers; order details go to the wrong person or nobody | `site: src/whatsapp/phone.js` |
| 5 | medium | After a temporary error a newer message overtakes the older one: the customer reads 'delivered', then 'confirmed' | `site: src/whatsapp/outbox.js` |
| 6 | medium | Seven chats asking for a person suppress every hand-off alert for 30 minutes, and the missed ones are never sent | `site: src/notify/index.js` |
| 7 | medium | Invoice, ticket and serial numbers are taken as the visitor's phone number | `site: src/chat/rules.js` |
| 8 | medium | The owner command 'reply' reports success although the message never reaches the customer | `site: src/notify/owner-commands.js` |
| 9 | medium | Plain requests to stop are ignored and order updates continue | `site: src/chat/rules.js` |
| 10 | low | Delivery failures reported by webhook promise a retry that never happens | `site: src/whatsapp/outbox.js` |

### AutoForge: honest verification, durability, routing, unattended work

| # | Severity | Finding | Where |
|---|---|---|---|
| 1 | high | Build is reported "verified" although a planned test was never written, or its tests check nothing | `src/builder/verify.js` |
| 2 | high | process.exit(0) in the tested code silently drops the remaining tests, and the run counts as passed | `src/builder/gates.js` |
| 3 | high | A quota pause or restart during a review fix can turn a working project into a broken one | `src/builder/verify.js` |
| 4 | high | Unusable model answers are cached, so Retry, a new build and even a new model repeat the same failure | `src/llm/router.js` |
| 5 | medium | One model with a small request limit fails the whole build although a larger fallback model is configured | `src/llm/router.js` |
| 6 | medium | Source files in a folder named "data" are lost from git and from "forge export", and are not syntax-checked | `src/builder/stacks.js` |
| 7 | medium | A blueprint check passes when no test ran or all tests were skipped | `src/builder/pipeline.js` |
| 8 | medium | Without git, or with a blocking global git hook, a rejected change stays in the project | `src/builder/verify.js` |
| 9 | medium | A file cut off in the middle is accepted as complete when the continuation fails politely | `src/builder/generate.js` |
| 10 | medium | Unattended work does not respect the shift: runs continue past closing time, and one unanswered question stops the backlog | `src/scheduler/scheduler.js` |

### AutoForge: security

| # | Severity | Finding | Where |
|---|---|---|---|
| 1 | high | A provider's error text can put the API key in clear text into logs, database, events and dashboard | `src/llm/client.js` |
| 2 | high | The project ZIP download contains .env and database files, although the API document says it does not | `src/server/routes-projects.js` |
| 3 | high | Text from a web page read once is placed in later build prompts without any untrusted marking and can close its own tag | `src/builder/prompts.js` |
| 4 | high | Installing a capability silently destroys another one that has the same name and version, including built-in ones | `src/capabilities/registry.js` |
| 5 | medium | The promised scan for hard-coded secrets before packaging does not exist | `src/builder/pipeline.js` |
| 6 | medium | web.read, research and the workflow http step can be led to local addresses through DNS rebinding | `src/research/web.js` |
| 7 | medium | A workflow capability is switched on when it is installed, so a webhook without a secret can start its commands without sign-in | `src/capabilities/registry.js` |
| 8 | medium | A built project can receive the dashboard's sign-in token by redirecting the browser to 127.0.0.1 | `src/server/server.js` |
| 9 | medium | API keys entered as custom provider headers are stored in clear text and printed by the CLI | `src/llm/providers.js` |
| 10 | low | A capability's input pattern can freeze all of AutoForge | `src/core/schema-validate.js` |

## Round 1: the fixes

### Website: identity, privacy, login

- **1 [high] A stranger can add their own phone or e-mail to another person's customer record** (fixed). The shared contract is implemented in customers.upsertByContact(contact, { actingCustomerId, trusted }) and used in src/api/public.js. Anonymous input that brings a new identifier creates a separate customer holding only the free identifiers, with the note 'Gave the ... of customer #N; possibly the same person.'; the existing record stays unchanged. The contract alone did NOT close two routes, so I added a small table, customer_claims. It marks a customer whose address was typed by somebody without proof. (a) Two-step attack: type the victim's e-mail so that the visitor or chat gets linked, then add your own number as the 'acting' customer. (b) Tracking code: an order form with ONLY the victim's e-mail brings nothing new, so the order belongs to the victim's record and its code would have linked the stranger's WhatsApp number. For a marked customer, an acting link no longer permits extension, linkWhatsapp attaches no new address, and visitors.linkCustomer does not link further browsers. linkCustomer also no longer moves a browser from one living customer to another. An e-mail address that is only mentioned in a WhatsApp text is not treated as proved, even with trusted: true.
- **2 [medium] Anybody can keep the owner locked out of the login** (fixed). src/auth.js: when the limit of 30 per user name is reached, every address still gets one attempt per minute. The limit of 5 per address is unchanged.
- **3 (customers.js part) Personal data left in records of other customers** (fixed). scrubRecords now also cleans messages, chat states, enquiries, orders, order notes and customer notes of other customers, plus the WhatsApp and event-log copies of their chats. Phone, e-mail and WhatsApp id always go. A full name of two or more words goes in chats, enquiries and orders, unless another customer has the same name. A single name goes only from a text or chat that also contains one of the person's contact details, because words like 'Will' would otherwise damage other people's records.
- **4 [medium] 'Delete personal data' leaves earlier or additional contact details behind** (fixed). New table customer_identities (customer_id, kind, value, added_at) in the initial schema. It is filled centrally whenever a name, phone, e-mail or WhatsApp id in a customer row is replaced, when linkWhatsapp merges records, and when an extra address is noted ('Also gave ...'). anonymize() passes all values to the scrubber and deletes the rows. exportData() returns them as formerAndAdditionalDetails. An earlier number or e-mail that now belongs to another customer is removed from the person's own records but kept in that other customer's records. Addresses are scrubbed before names, so no half address is left over.
- **6 [low] A sign-in with the old password during a password change stays signed in** (fixed). login() creates the session in a transaction that reads the password hash again and answers 401 when it changed. The same mistake existed in changePassword() (two overlapping changes) and is fixed the same way.
- **7 [low] One visitor can occupy all live connections** (fixed). src/http/sse.js counts open visitor streams per address key and refuses more than 30 with 429 and Retry-After. The admin stream has its own allowance of 20 and is not part of the visitor total or the per-address count. The router stores the address key per request, so callers of subscribe() need no change.
- **ALSO: phone field hint and 'Getting started' entry for the country code** (fixed). The form hint now reads 'Please include the country code, for example +1 555 010 0200'. The admin overview shows the step 'Enter your country code' while whatsapp.defaultCountry is empty. It reads the value from the existing settings route, because the overview route does not contain it.

### Website: messaging

- **Messaging 1 (high): WhatsApp assistant answers an auto-responder forever** (fixed). New src/chat/limits.js counts automatic replies from the stored messages: 15 per hour and 40 per day per WhatsApp person, over all their conversations, so it survives a restart. It stops on the 3rd identical inbound text in a row, so 2 replies go out. The 3rd 'not sure' answer becomes 'I'm not sure about that one.' plus the hand-off message. At a limit the message is stored, nothing is sent, the chat goes to pending_human, and the owner gets one alert 'The assistant stopped answering in chat #N ...' with no reminders after it. After a hand-back the two streaks start afresh; the hourly and daily caps still hold. A 'stop' is carried out at any limit. The same loop was possible with an away message on the owner's own phone, so messages that are not commands now get at most 10 answers per hour and 40 per day.
- **Messaging 2 (high): the web chat gets round the form's limit** (fixed). handleInbound takes a mayStoreContact callback. The chat route uses the form's own counters (5 per 10 minutes per address and per visitor), so chat and form share one budget. Over the limit the lead is stored without consent, no WhatsApp message or e-mail goes to that address, and the visitor is told the team will get back. Interest and order confirmations have a site-wide ceiling of 20 per hour and 100 per day. Held-back ones are logged and counted in the next summary, also when summaries are switched off.
- **Messaging 3 and 6 (high, medium): one visitor silences all owner alerts; seven chats suppress every hand-off alert** (fixed). New src/notify/alerts.js with three separate budgets, as decided: chat news (pause announced once), hand-offs and reminders (bundled at most every 10 minutes with links), orders and form enquiries (200 a day, then bundled hourly with codes and links). When a pause ends, one message lists the chats still waiting. A bundle that is too long continues in the next one. State holds only times and record numbers and survives a restart. A new job notify.bundles runs every 30 seconds.
- **Messaging 4 (high): numbers without a country code are taken as foreign numbers** (fixed). normalizePhone without a default country accepts only '+', '00' or '011' in front. A British '011x' area code is not mistaken for the North American prefix. The chat shows the country-code hint. The owner number follows the same rule, and an unusable one is logged at start. Numbers reported by WhatsApp are still accepted. customers.normalizePhone follows. One stopgap is needed until public.js changes; see contract request 1.
- **Messaging 5 (medium): a newer message overtakes an older one after a temporary error** (fixed). The outbox looks only at the oldest waiting message of each recipient, so newer ones and later parts of a long text wait behind a retry. A newer order.status update drops an older unsent one, which is marked 'Not sent: a newer update about the same order took its place.' The order confirmation is never dropped. The e-mail queue had the same defect and got the same two rules.
- **Messaging 7 (medium): invoice, ticket and serial numbers are taken as a phone number** (fixed). Digits without '+' or an international prefix count only when a number was asked for or invited in our last message, or a phone word stands near. Digits after invoice, ticket, case, serial, reference, tracking, account, customer number, '#' and similar never count.
- **Messaging 8 (medium): owner command 'reply' reports success although nothing is delivered** (fixed). Before sending, the command asks the driver about the 24-hour window, template and connection. If the message cannot arrive, the owner reads 'Your reply was NOT sent to chat N' with the reason; nothing is stored and the assistant stays on. Template use, a missing connection and errors while queueing are named. If a reply given by command fails later, the owner gets one short message.
- **Messaging 9 (medium): plain requests to stop are ignored** (fixed). The decided phrases and close variants are recognised as opt-out on WhatsApp. Unclear wording gets 'Send STOP to end all updates.' and does not go to the AI model.
- **Messaging 10 (low): webhook failures promise a retry that never happens** (fixed). Drivers no longer promise anything. The outbox adds 'It will be tried again.' only when a retry is scheduled, 'It was given up after 5 attempts. ...' at the end, and 'It was not delivered. Send it again from the WhatsApp page.' for failures that arrive as a status. The CallMeBot texts had the same flaw and were fixed too.
- **Security 3 (medium), chat engine part: naming a second person moves the whole conversation** (fixed). A web chat or visitor that belongs to a customer who was not anonymised is never reassigned by typed details. Somebody else's details go through customers.upsertByContact with actingCustomerId and are noted on the request, without consent. WhatsApp chats still follow the number they come from, as SPEC section 14 requires.
- **Security 5 (medium): the form can send an attacker's text and link to any address** (fixed). A name containing '://', 'www', '@', something like a domain, or 5 or more digits is left out of every message to customers ('Hi, thank you for contacting ...'). 'Dr. Smith' and 'J. R. Müller' are kept, and the owner still sees the typed name. The confirmation ceiling also applies: the reviewer's script now sends 100 mails instead of 300 in 10 hours, none with the text.

### AutoForge: builder, routing, scheduler

- **1 [high] 'verified' although a planned test was never written or tests check nothing** (fixed). verifyProject has a new 'files' check: every plan entry must exist and pass all the gates it had when it was written (gateFile: auditSource, testFileProblems, size, import test, promised exports). A failure makes the project unverified and goes to the repair loop. The loop can now also write or rewrite a test file, but only when the file itself is at fault. A test that is finally written and reveals a defect is not undone for lowering the score (isWorse in src/builder/repair.js).
- **2 [high] process.exit(0) drops the remaining tests; forgeable test report; summary parsing; output over 400 kB** (fixed). New src/builder/test-guard.js, preloaded with --import into every test process: process.exit() throws and is noted, and a file counts as finished only when its process ended by itself. New src/builder/test-run.js: TAP goes to a file in a temporary folder outside the project, only that file is parsed, the last totals win, and any amount of output is handled. auditSource rejects process.exit, reallyExit and abort outside entry files. All reviewer cases in gates.mjs and cli-exit.mjs now give the right verdict.
- **3 [high] A pause or restart during a review fix or repair can leave a broken project** (fixed). The state to go back to (commit id plus previous file contents) is stored in its own durable step before each repair round, each review fix and each unit repair. A re-entered step first restores it. Also fixed next to it: an undo was repeated on every re-entry and could throw away later good repairs.
- **4 [high] Unusable model answers are cached** (fixed). src/builder/run-cache.js puts the run id and the run's retry counter (runs.progress.retries) into the cache key of all build calls. The router has forget(result). completeJson, the plan check and the file gates remove rejected answers at once.
- **5 [medium] One model with a small request limit fails the whole build** (fixed). On a size error the router goes on to the next route without a cool-down and does not ask that route again within the same request. The size error is thrown only when no other route is left. If another route is only cooling down, the run waits for it (LlmUnavailableError).
- **6 [medium] Files in a folder named 'data' are lost, and forge-security 2: .env and databases in the download** (fixed). isProjectFile, listProjectFiles and packProject in src/builder/projects.js are the one rule for listing, verifying, exporting, downloading and copying blueprints. Generated .gitignore uses /data/. A plan that puts source files into the top-level data/ (or .env, *.db) is rejected. A symbolic link cannot bring in an excluded file.
- **7 [medium] A blueprint check passes when no test ran** (fixed). Verify commands 'node ... --test ...' run through the same guarded runner as runNodeTests, whatever reporter they ask for.
- **8 [medium] Without git, or with a blocking hook, a rejected change stays** (fixed). Previous contents are always kept and written back, independent of git. Git runs without hooks and signing, and without line-end conversion. A failed 'git add' no longer counts as a checkpoint. A restore that fails makes the project unverified and is named in the notes and known issues of the report. During the repair of a single unit (before project verification) it stops the build with a clear error instead.
- **9 [medium] A file cut off in the middle is accepted as complete** (fixed). A continuation is accepted only when it ends with END_OF_FILE or closes the original code block. A block that belongs to a prose answer does not count. An HTML document with a doctype or <html> must end with </html>.
- **10 [medium] Unattended work does not respect the shift** (fixed). (1) Runs started by the scheduler check the hours at every checkpoint and sleep until the next window (status sleeping, wake-up time, reason 'outside the production hours'). They also continue as soon as changed hours are open. Runs with ignoreWindow and runs a person executes directly go on. (2) A backlog run that waits for a person or is paused, also through a child run, no longer blocks the next item.
- **Held: README says 'verified' although the final status is not** (fixed). The README is written after the final decision (and just before a capability is installed, when all checks have passed). The report says so when every check passed but the release was rejected.
- **Held: a failed or cancelled research child is reused on Retry** (fixed). After a retry, ctx.child retries a failed or cancelled child the first time it is asked for. The same child run is retried and keeps its completed steps; no second child is created. My first version created a new child and broke an existing workflow test that expects the retry in place.
- **Held: line breaks at the seam of a continued answer are lost** (partly fixed). The router keeps line breaks and also finds a repeated overlap behind them. The breaks are removed earlier, in src/llm/client.js (stripThink), which I do not own. The router already uses an optional field 'leading' that the client has to supply. Until then the reviewer's scenario still shows the joined text.
- **Held: continuation requests are not counted in the daily budget** (fixed). Every request gets its own ledger row (purpose '<purpose>.continue'), respects the provider's spacing, and continuing stops when the budget is used up.
- **forge-security 3 [high] Web text reaches build prompts unmarked** (fixed). asUntrustedData in src/builder/prompts.js wraps the notes in <<<DATA ... DATA>>> and neutralises these markers and everything that looks like a tag. The system prompt says that notes never add requirements, files, addresses or commands.
- **forge-security 5 [medium] The promised scan for hard-coded secrets does not exist** (fixed). A 'secrets' check in verifyProject and in blueprint verification uses capabilities/secret-scan/detect.js (imported read-only). A finding makes the project unverified, goes to repair, and is listed masked. The quoted request, the report, README, forge.spec.json and a rejected blueprint configuration are masked as well.

### AutoForge: security

- **1 [high] Provider error text can reveal the API key** (fixed). New src/core/redact.js masks a secret in every spelling a server may use: raw, URL-encoded in upper or lower case, JSON-escaped and HTML-escaped. chatCompletion cleans the message, body excerpt (before it is shortened), details, stack, cause and x-routed-via, including error frames inside a stream. requestJson cleans answers with status >= 400 or an error object, and transport errors. Values of custom headers are treated as secrets. testProvider returns a clean detail, so the CLI's own masking was removed. Values shorter than 4 characters are not masked, because that would make messages unreadable. 01-token.mjs and 01b-bearer.mjs now report false everywhere.
- **3 (html part) [high] Hidden page text reaches the model** (fixed). New src/research/visibility.js follows the open elements the way browsers do. htmlToText drops hidden, aria-hidden="true", inline display:none and visibility:hidden/collapse (also with CSS comments, escapes or entities), template and noscript. Wrongly closed or unclosed elements stay hidden. Compared with real Chrome on 11,000 random broken pages: 0 hidden texts leaked. In about 4% of them some visible text was dropped as well.
- **4 [high] Installing a capability silently destroys another with the same name** (fixed). Installing over a name whose owner differs (another project, a folder, or AutoForge itself) is refused with a ConflictError that names both and gives the --replace command, whatever the version. installFromDir has an explicit replace option and the CLI has 'forge cap install <dir> --replace'. The automatic install after a build does not pass replace, so built-in capabilities are safe from it. Replaced files of the same version are kept as version x.y.z+n (last three), and rollback restores them together with their origin. 'cap install' on the folder of a built project records that project as origin.
- **6 [medium] DNS rebinding in web.read, research and the workflow http step** (fixed). guardedLookup and sendRequest moved from builtin.js to the new src/core/outbound.js, which also has a fetch-like createPinnedFetch. http.fetch, web.read, research and the workflow http step all use it on every redirect hop. Search engine addresses (from the program or the person's settings) still use plain fetch. 03-rebind.mjs: all three are refused and no request reaches 127.0.0.1.
- **7 [medium] A workflow capability is live as soon as it is installed** (fixed). New src/capabilities/workflows.js saves workflows with a schedule, webhook or event trigger switched off on first install, and also when an update adds the first such trigger. The message goes to the log, the install report (check 'automatic workflows'), the CLI and the dashboard. What a person switched on survives updates and switching the capability off and on. The workflow store refuses to enable, or to save enabled, a workflow whose webhook has no secretRef when it contains shell, tool, agent or build steps, also nested ones. I added 'workflow' steps to that list, because they could start any of the others. There was no way at all to store a webhook secret, so I added 'forge secrets list|set|remove' and /api/secrets.
- **8 [medium] A built project can receive the dashboard's sign-in token** (fixed). New src/server/sessions.js. The sign-in link creates a random session id, stored only as a hash, valid 30 days and sliding, sent as cookie forge_session with Max-Age. The API accepts that session or the Bearer token; the token as a cookie is refused. POST /api/session/logout ends this session including its open event streams. Deleting dashboard.token and restarting ends all sessions. The localhost redirect stays. The dashboard got a 'Sign out' button. docs/API.md states plainly what remains. In real Chrome (09-cookie.mjs) the evil page now receives only a session id, not the token.
- **9 [medium] Keys in custom provider headers stored in clear text; readable files** (fixed). Header values are stored encrypted in the secret store (llm.<id>.header.<name>); the provider row keeps only headerNames. Provider objects show the hidden mark for every value, so CLI, API and logs are safe by default; the real values are read only when a request is sent. Old clear-text rows are migrated at start and the database is rewritten so that no copy stays in its files. Data folder, logs, cache, tmp and capabilities are 0700; the database, its side files and the log files are 0600; existing ones are tightened at start. Exception: a data folder that also contains things that are not AutoForge's (for example /opt) keeps its own mode; AutoForge's files and folders inside it are still protected.
- **10 [low] A capability's input pattern can freeze AutoForge** (fixed). New src/core/safe-pattern.js (with char-set.js) analyses a pattern without running it. It refuses ambiguous nested repetition, several repetitions that share characters, back-references, misplaced heavy look-arounds, and patterns over 500 characters, each with a reason and a hint. Common patterns (slug, email, semver, IP, weekday lists) are accepted. Manifests are checked at validation. The schema validator applies the same check to every pattern, which also covers capabilities that are already installed and workflow inputs, and fails values over 10,000 characters with a clear message. The only pattern still run on longer text is the plain 'not blank' test \S. 10-re.mjs: at most 1 ms instead of up to 8 s.
- **ALSO: projects of an explicitly chosen home** (fixed). With --home, the home option or FORGE_HOME, and without FORGE_PROJECTS, built projects go to <home>/projects. The default home keeps projects next to AutoForge. The general help has a new section 'Where things are kept'. The one-line help of --home itself is in src/cli/args.js, which I do not own (see contractRequests).
- **Found on the way: 'database is locked' when several processes start with a new database at the same moment** (fixed). Already in the original code (reproduced there under load, always at the switch to WAL). src/core/db.js now retries that step for up to 5 seconds.

## Round 2: the fixes under attack

Four verifiers re-ran every reproduction, tried to get around each fix and looked for damage the fixes had done.
They confirmed 47 of the original defects as fixed and reported 38 new points: fixes that could be bypassed,
fixes that hurt honest users, and a few new defects.

### Website: identity, privacy, login

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | high | regression | A returning customer who adds a second address on another device gets no messages about the order, and the owner cannot repair it directly |
| 2 | high | regression | Deleting a customer whose "name" is an ordinary phrase irreversibly blanks that phrase in other customers' orders, tracking pages and chats |
| 3 | medium | fix can be bypassed | Pre-seeding still works for orders the owner enters: the stranger's phone gets the order code, tracking link and notes |
| 4 | medium | regression | Export and deletion of a person miss the duplicate record that the new rule creates, and the owner is not told |
| 5 | medium | fix does not hold | A stranger still learns the name of the person behind an e-mail address through a pre-seeded record without a name |
| 6 | medium | new defect | The name typed with an order is thrown away when the address is already known, so the owner sees another person's name |
| 7 | medium | regression | The lock-out fix removes the total limit on password guessing: 2,000 addresses may test 2,000 passwords a minute instead of 30 |
| 8 | low | new defect | One web chat can create 20 customer records a minute without end |

### Website: messaging

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | high | regression | After the reply limit, a real customer is ignored for good and the owner hears nothing more, even for "I need to talk to a person" |
| 2 | high | regression | One visitor can now cause about 2,000 owner messages a day; the old total of 200 is gone |
| 3 | medium | fix can be bypassed | One address can use up the 100 daily confirmations in under 5 hours; after that honest customers get no order confirmation, and none is sent later |
| 4 | medium | new defect | Bundled alerts are cut at 1,000 characters outside the 24-hour window; the orders and chats behind the cut are never named to the owner |
| 5 | medium | regression | Questions and requests about calls now end all WhatsApp updates |
| 6 | medium | fix can be bypassed | Real wishes with a phone number left in a chat are never announced while chat alerts are paused |
| 7 | medium | regression | A local phone number in a visitor's first chat message is ignored, although a default country is set |
| 8 | low | fix can be bypassed | Booking, purchase order, VAT and similar numbers still become the visitor's phone number |
| 9 | medium | new defect | One owner alert that Meta refuses for a while holds back every later alert, including new orders, for up to 73 minutes |
| 10 | low | regression | A second note for the same order stage deletes the first one before it was sent |
| 11 | low | regression | "start" is ignored after "stop" when the assistant was switched off, although the reply just promised it works |
| 12 | low | fix can be bypassed | Several clear requests to stop are still not recognised |
| 13 | low | fix does not hold | A trunk zero after the country code is stored as part of the number, so the customer gets nothing |
| 14 | low | new defect | If the computer's clock is set back during a chat pause, chat alerts stay off until the old time is reached again |

### AutoForge: builder, routing, scheduler

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | high | regression | Resumed builds ask again for answers they already had, and with a small quota a build can loop forever |
| 2 | high | regression | Honest, fully working projects now end 'unverified' because crude text rules became a final check |
| 3 | medium | fix can be bypassed | A test that checks nothing still gives 'verified' when the assertion is commented out or its failure is swallowed |
| 4 | medium | fix can be bypassed | A cut-off page is still delivered damaged and 'verified' when the model restarts the file or adds an introduction |
| 5 | medium | fix can be bypassed | A blueprint check through 'npm test' or 'node --run test' still passes with no test run |
| 6 | medium | fix can be bypassed | Downloads and exports still contain SQLite databases and common variants of the .env file |
| 7 | medium | fix can be bypassed | The secret check misses keys in variables named ..._KEY and tokens in an Authorization header |
| 8 | low | regression | Harmless test values make a project 'unverified' as hard-coded credentials |
| 9 | low | fix can be bypassed | The test guard can still be satisfied from inside the test process |

### AutoForge: security

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | medium | fix can be bypassed | A group that can be empty with a fixed repeat count, such as ^(\d?){26}$, passes the pattern check and still freezes all of AutoForge (finding 10) |
| 2 | medium | fix can be bypassed | A key containing "/" or "+" still reaches the ledger, route state, events, log and dashboard when the server escapes it in JSON (finding 1) |
| 3 | medium | regression | Workflow http steps and web.read now fail on empty compressed answers, although the request was delivered |
| 4 | low | regression | The dashboard says a project was deleted while its files, including .env, stay on disk |
| 5 | low | new defect | "cap rollback" after --replace can activate an older version instead of the one that was replaced |
| 6 | low | new defect | Placeholder keys such as "ollama" make redaction remove host names and commands from error messages |
| 7 | low | fix can be bypassed | Text in a closed <dialog>, a popover or content-visibility:hidden still reaches the model (html part of finding 3) |

## Found by building for real

Three defects were found by letting free models build things through AutoForge, not by reading code.

- **A model fitted its code to a wrong test, and the build was still called verified.** In a capability build a test
  expected 10 words in a text of 9. The model made it pass with
  `const words = text === "Hello world! Hello capability, world. Word count test capability." ? 10 : metrics.words;`.
  AutoForge's own reviewer reported this as a serious defect three times, the report listed it as "not fixed", and
  the build was nevertheless reported as verified and installed into AutoForge. Decided: a serious review finding
  whose quoted code really exists blocks "verified" and automatic installation; code that compares against texts
  taken from the project's own tests is refused mechanically; the repair prompt forbids special cases and sends a
  model that doubts the test to the step that may correct the test.
- **A retired model was asked again on every call.** The provider's model list still named a model that it answers
  with "no longer available to new users". It stood second in the chain, so one build asked it 12 times. Decided:
  such an answer takes the model out of use for a day, and the models are probed with one tiny request when a
  provider is saved, so a retired model never enters the chain.
- **The blueprint's own tests assumed the sample business** (found earlier, see the examples folder): every customised
  website failed its checks and was reset to the sample content. Fixed, with a test that runs the blueprint's checks
  for three very different businesses.

