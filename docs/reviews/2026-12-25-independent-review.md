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

## Round 2: the fixes

### Website: identity, delivery, login

- **1. [high] A returning customer who adds a second address on another device gets no messages, and the owner cannot repair it** (partly fixed). recipientsOf now sends to every address that came with the request, whichever record holds it. orders.getOrder, getInterest and getOrderByCode deliver a computed contact_wa ('agreed' | 'stopped' | 'none'), taken from contact_consent and from the record that holds the number in any spelling. Both records get a note (at most 5 automatic lines) and a customer_links row. The customer page shows 'Possibly the same person' with a merge button, and 'Merge with another customer' for records without a link. POST /admin/api/customers/:id/merge { into } moves visitors, chats, enquiries, orders, identities, claims and links; consent stays with its number and 'stop' survives. A merged second address still finds the customer. When the owner corrects an address, that customer's requests follow. Export, delete dialog and search are extended as decided. NOT WORKING YET: the e-mail queue in src/notify/index.js (messaging engineer) still drops a bound e-mail when the order's own customer record does not hold the address. So case B of a6-return.mjs (known by e-mail, adds a phone) still delivers no e-mail, although the order page says it will. The change under contractRequests delivered it in a scratch copy.
- **2. [high] Deleting a customer whose name is an ordinary phrase blanks that phrase in other people's records** (fixed). In records of other customers a name goes only where the same text or chat also contains a phone, e-mail or WhatsApp id of the person, and only in exact letter case. Order titles, order-event notes and outgoing messages of other customers never lose a name. DEVIATION: they do lose the deleted person's exact address if it stands there; otherwise the deletion would leave a phone number or e-mail address behind. Notes on other customers and enquiries are treated line by line and can lose a name that stands next to an address.
- **3. [medium] Pre-seeding still works for orders the owner enters** (fixed). Typed details bind the order to what was typed. If they match a record with further addresses, or several records, POST orders answers 409 customer_exists with error.details.matches before anything is stored; the dialog asks, and confirmCustomerId goes on. For a customer from the list the dialog shows 'Confirmation goes to:' and sends sendTo; the server answers 409 contact_changed if the record changed meanwhile. New columns phone_confirmed_at and email_confirmed_at give the mark 'typed by a visitor, never confirmed'. Marked addresses have a ticked box, so the owner can leave them out.
- **4. [medium] Export and deletion miss the duplicate record** (fixed). The export has possiblySamePerson. The delete dialog lists each linked record and requires a choice: delete it as well, take this person's addresses out of it, or keep it exactly as it is. The API is DELETE customers/:id?together=…&keep=…. The customer search also finds typed names, phones and e-mails and former or second addresses. DEVIATION: possiblySamePerson holds customer numbers only, not names, because the person receives this file and the other record may belong to somebody else.
- **5. [medium] A stranger learns a name through a pre-seeded record without a name** (fixed). An empty name is filled only when the input may extend the record. The messaging engineer's templates already greet with contact_name.
- **6. [medium] The name typed with an order is thrown away** (fixed). contact_name and contact_consent on interests and orders, accepted by createInterest and createOrder and filled by the form and the admin dialog. Shown as 'Requested by' on lead and order lists and pages, in the CSV files, the export, the activity feed and the searches, and cleared by deletion. The same form with another name within 10 minutes is now a request of its own.
- **7. [medium] The lock-out fix removed the total limit on password guessing** (fixed). Cookie admin_device and table admin_devices as designed (180 days, at most 10 per admin). Worst case 40 guesses a minute (30 + 10 for all unknown browsers together), written into the code comment. At most 4 checks at once, one place kept for known browsers, others get 429 at once and are not counted. An owner's sign-in no longer resets the count of other people's failures. Added beyond the design: a known browser gets at most 10 failures a minute, then counts as unknown, so a copied cookie allows no endless guessing. 'Sign out everywhere' did not exist: I added the route POST /admin/api/logout-everywhere, but there is no button yet. Changing the password forgets all browsers except the current one.
- **8. [low] One web chat can create 20 customer records a minute** (fixed). upsertByContact(…, { createNew: false }) returns null and stores nothing whenever a new record would have been needed, also when one of two addresses is known. The messaging engineer's chat engine already uses it.

### Website: messaging

- **1 [high] After the reply limit a real customer is ignored for good** (fixed). When a limit is reached the person gets the hand-off message once (src/chat/engine.js, limits.js). Stops because of repeated text or the hourly limit end after 3 hours, or as soon as a different text arrives and the hourly/daily cap allows it. The same text counts as 'in a row' only within 30 minutes. While stopped, a message that repeats the text that caused the stop is silent. Any other message alerts the owner through the hand-off budget, at most once per 10 minutes per chat. A request for a person or a wish to buy alerts even right after such a reminder, at most once per 10 minutes for each of the two kinds. A chat somebody took over (reply, 'ai off') never returns to the assistant by itself.
- **2 [high] One visitor can cause about 2,000 owner messages a day** (fixed). src/notify/alerts.js: 60 single hand-off alerts per 24 h on top of 12 per 10 minutes. Beyond either, only bundles are sent, at 10, then 30, then 60 minutes, starting over after 3 quiet hours. Customers and WhatsApp chats come first in the list. Hard bounds for any 24 h are in the file header: chats 268, hand-offs 100, orders and form enquiries 224.
- **3 [medium] One address can use up all confirmations** (fixed). New file src/notify/confirmations.js: 5 per hour and 10 per day per requesting address, 3 per day per recipient, 20 per hour and 100 per day for enquiries on the whole site, and a separate 100 per day for orders. Held-back order confirmations are queued and sent when there is room. The owner summary names the orders that wait. After 3 days without room the confirmation is given up and the owner is told which order it was. The state holds record numbers and times only.
- **4 [medium] Bundled alerts are cut at 1,000 characters** (fixed). Bundles are built for the length the driver can deliver now (whatsapp.ownerTextLength(): 950 characters when a template would be used or the 24-hour window closes within 2 hours). The rest follows in the next bundle, and only listed entries count as announced. In addition the outbox now splits any text that is too long for the template instead of losing its end.
- **5 [medium] Questions and requests about calls end all updates** (fixed). src/chat/rules.js: a sentence ending in '?' is no opt-out unless it is a request ('can you…', 'please'). Calls are no messages. With further sentences that ask something or mention WhatsApp or texts, the answer is the STOP hint, and the rules also answer the question itself.
- **6 [medium] Wishes with a number left in a chat are never announced during a pause** (fixed). Enquiries whose alert was held back are remembered and listed with links in the message at the end of the pause. In the long pause after 200 alerts a day they come with the hourly list instead. Enquiries somebody has already handled are left out.
- **7 [medium] A local number in the first message is ignored** (fixed). With a default country, digits that are a valid number of that country count when a wish is stated or a name or comma stands directly before them, and no document word is near. The new cues are added. The name in front of the number is now recognised after a full sentence too.
- **8 [low] Booking, PO, VAT and similar numbers become phone numbers** (fixed). Document words extended as decided, plus passport, licence, carriers, budget and price. Past forms ('called you about', 'sent a text about') are no cue any more; 'called you from <number>' still is.
- **9 [medium] One refused owner alert holds back every later alert** (fixed). src/whatsapp/outbox.js: only replies in one chat, updates of one order and parts of one text wait for each other; everything else passes. To keep an outage from burning the attempts of all messages, 'no connection at all' now pauses the whole queue for 60 s and does not count as an attempt; such messages are given up after 24 h.
- **10 [low] A second note for the same stage deletes the first** (fixed). An unsent note is carried into the newer update, for WhatsApp and e-mail. If both notes do not fit into one message, both messages are sent in order. Private notes are never carried.
- **11 [low] 'start' is ignored when the assistant is off** (fixed). Opt-in is handled before the checks for human mode and limits. New: at most 6 confirmations of stop/start per chat in 24 h, so a program cannot loop on them; the wish itself is always carried out.
- **12 [low] Clear requests to stop are still missed** (fixed). All wordings of the decision are recognised, including emoji at the ends and 'ok thanks. please stop'. A bare 'please stop' next to a sentence about the order, work or calls is not acted on.
- **13 [low] A trunk zero after the country code is stored** (partly fixed). src/whatsapp/phone.js drops the zero for the listed countries only, also after 00/011 and for '44 07911…' with default country 44. phoneProblem(input) returns the text that names 'tel:' and extensions, but the form and the customer service still show the old text because src/api/public.js and src/customers.js are not mine.
- **14 [low] A clock set back during a pause keeps chat alerts off** (fixed). A pause whose start lies in the future, or whose end is further away than the longest possible pause, counts as over.
- **notCovered: messages from the owner's own number that are not text are answered without limit** (fixed). They count against the same allowance as other messages that are no commands (10 per hour, 40 per day).
- **Contract C1, C2, C4** (fixed). C1: chat and WhatsApp pass name and consent with every request. C2: greetings use contact_name for bound records; owner alerts add 'Requested by'. C4: over the contact limit and after three records per conversation upsertByContact is called with createNew: false; the details stay as a note on the enquiry, or the chat is marked as waiting and the owner gets an alert. The outbox accepts consent given with the request, as the new recipients.js needs.

### AutoForge: builder honesty, routing

- **L1a: a high review finding that nobody resolved was reported as verified and the capability was installed** (fixed). Every review finding now carries the code it quotes. It counts only when that code is found in the file the reviewer was shown; otherwise the report lists it as 'remark only'. An open, confirmed high finding makes the project unverified, blocks the automatic installation, and is named in the report headline, the README and the known issues. Every file with such a finding gets a fix attempt, tests included. A fix that changes only comments or layout does not count. If the quota is used up at the review, the build waits once and asks again; before, the review was silently skipped.
- **L1b: code fitted to the input of a test passes every check** (fixed). New src/builder/fitted.js with a small scanner, js-text.js. It finds test inputs that the source only recognises: ==/===, case, startsWith/includes, Object.is, answer tables and Maps, named constants. It rejects the file at generation and in the unit repair. It is also a final check named 'no answers fitted to tests' that blocks verified. Removing such code is not undone as 'worse', even when it makes the wrong test fail.
- **L1c: models had no way to say that a test is wrong, and the adjudication step was not reached** (fixed). Repair and rewrite prompts forbid special-casing test inputs and offer the marker TEST_CONTRADICTS_SPEC with a reason. That answer goes straight to an independent verdict (new src/builder/adjudicate.js), in the unit repair, the project repair and the review fix. A test found at fault is rewritten; an unfounded objection is rejected and the code must be repaired. Adjudication was skipped before because a hack made the tests pass; the unit check now treats a hack as a failure.
- **1 [high] Resumed builds ask again for answers they already had** (fixed). Rejected answers stay in the cache of the run. Callers without a run cache drop them only after all attempts have failed. Later attempts carry the reason for the rejection and an attempt number.
- **2 [high] Honest projects end unverified because of crude text rules** (fixed). The final files check covers only missing, empty and placeholder files; syntax has its own check. Assertion counts, skip/todo/only and the length limit are advice at generation time: at most one extra request, never a failure.
- **3 [medium] A test that checks nothing still passes** (fixed). The advice ignores comments and strings. The test guard counts executed assertions; a file whose tests ran none fails the tests check, and that test file is rewritten instead of the program.
- **4 [medium] A cut-off page is delivered damaged** (fixed). A continuation that starts with the first lines of the file replaces the first part. One that starts with a sentence to the reader is refused and asked for once more with the reason. HTML with more than one doctype or html element fails the syntax check.
- **5 [medium] A blueprint check through npm test or node --run passes with no test run** (fixed). New src/builder/commands.js resolves npm/pnpm/yarn test and run, node --run, chained scripts, pre/post scripts and VAR=value through package.json. Every node --test command goes through the guarded runner. Without counted passing tests the project is not verified and the report says what to change.
- **6 [medium] Downloads contain SQLite databases and variants of .env** (fixed). Also left out: *.sqlite, *.sqlite3 and *.db3 with their -wal, -shm and -journal files, any file with the SQLite header, every .env* name except example/sample/template, .envrc and .npmrc. Generated .gitignore files use the same names. forge export lists the left-out databases and settings files.
- **7 [medium] The secret check misses keys** (fixed). Finds names ending in _KEY or Key with a random-looking value, JSON Web Tokens, literal Bearer and Basic values, and every random-looking value of the owner's request that reappears in a project file. Request credentials are also masked in the report, the README and forge.spec.json. In a blueprint configuration only the value is blanked, with a to-do for the owner.
- **8 [low] Harmless test values make a project unverified** (fixed). In tests and fixtures only provider key formats, private keys and credentials from the request block; other findings are a note in the report. UUIDs, and plain hashes under a name that says hash, are never findings.
- **9 [low] The test guard can be satisfied from inside** (fixed). process.reallyExit is wrapped. New src/builder/test-reporter.js compares registered with reported tests through the runner's own events. This differs from the decision (count inside the guard) because 'import test from node:test' cannot be wrapped there.
- **10 (verify-forge-security 4) [low] The dashboard says a project was deleted while its files stay** (fixed). archive() and the DELETE route return filesDeleted, dir and a sentence. The dashboard shows it, in a dialog that must be closed when files that should be gone remain. A project in the former default folder <root>/projects can be deleted when the folder carries that project's own name.
- **Shared contract: a model that is no longer offered** (fixed). The router records model_gone, cools the route down for 24 hours, keeps the provider's sentence, tries the other routes at once, and status() reports modelGone: true. When every model is gone, a waiting run looks for new routes every hour instead of sleeping a day.

### AutoForge: security, model probing

- **1 [medium] Groups that can be empty with a fixed repeat count pass the pattern check** (fixed). src/core/safe-pattern.js refuses every repetition with a minimum of 2 or more whose part can be empty; the message says how to write it instead ("a{0,30}"). The extended random test found three more ways to freeze the process, also closed: groups that can be empty in several ways inside a repetition ('^(?:a(?:b*|c*))*$', '(?:|)' many times in a row), long fixed text behind an unanchored repetition ('.+[ab]{250}!' took 29 s), and a '^' behind other characters, which counted as an anchor.
- **2 [medium] A key that the server escapes in JSON still gets through** (fixed). src/core/redact.js looks for the secrets in the text as it is and after each of up to five layers of decoding (JSON backslash and \uXXXX, percent, HTML entities), then maps the place back to the original text. This differs from the decided per-character search pattern on purpose: that pattern took 3 seconds to compile for a 1,500 character key, this takes under 1 ms. Base64 of the key and of 'user:key' is masked in all three alignments and in the URL-safe form. src/llm/client.js takes the excerpt of a JSON answer from the cleaned data.
- **3 [medium] Empty compressed answers fail** (fixed). src/core/outbound.js does not decompress for HEAD, 204, 205, 304, content length 0 or a body of zero bytes. Decoders are as tolerant as those of fetch, and raw deflate and several encodings in a row work. If an answer really cannot be read (damaged gzip, connection cut), the workflow http step and http.fetch now say 'was answered with status 201, but the answer cannot be read' and carry the status in details.
- **5 [low] Rollback after a replacement can activate the wrong version** (fixed). src/capabilities/registry.js stores the version that was in use before a replacement by another origin in origin.replacedVersion. The first rollback goes there and clears the mark; later ones walk down the version numbers as before. The mark is also set when a version of a foreign origin lies between two versions of the same origin, follows files that get a new '+n' number, and protects the copies it leads to from being tidied away.
- **6 [low] Placeholder keys make redaction eat normal text** (fixed). Values shorter than 12 characters, plain words, a few plain words (at most 20 characters) and dates are masked only where they stand alone right after a word for a key, in an Authorization value, as the value of a property such as apiKey, or in the address of a url-token provider (/t/<token>/). Everything else is masked everywhere, including phrases of many words.
- **7 [low] Text in a closed dialog, a popover or content-visibility:hidden reaches the model** (fixed). src/research/visibility.js hides a dialog without 'open', elements with the popover attribute, content-visibility:hidden, datalist, and the content of canvas, video and audio. The content of an object is hidden only when the object has data, because browsers show it otherwise. Closed details stay visible.
- **Shared contract: a model that the provider no longer offers** (fixed). LlmModelGoneError (E_LLM_MODEL_GONE, retryable) is in src/core/errors.js. The new src/llm/model-gone.js recognises the wording of many providers for HTTP 400, 403, 404, 410 and 422 and the codes model_not_found, model_decommissioned and similar; src/llm/client.js raises the error. The builder engineer's router part is in place and works with it. 'no longer offered by the provider: remove it' is shown in the dashboard next to the model, in 'forge providers routes' and in 'forge doctor'.
- **Second defect: setup puts retired models and models without allowance first** (fixed). The new src/llm/probe.js tries up to 6 models one after another (no streaming, 16 output tokens, 20 seconds at most), writes them to the ledger with purpose 'provider.test' and returns one line per model. It is used by the wizard, 'setup --preset', 'providers add', 'providers test' and both dashboard routes. Models that are gone are left out and replaced by the next best; models that answer come first; FreeLLMAPI gets one request for 'auto'. A key that is refused only when a model is used is now reported as a failed test.

## Round 3: the second fixes under attack

Four verifiers again, on a frozen copy of the code. 56 points confirmed as fixed, 43 reported: fewer serious ones, and most of them rules that protect against one thing and hurt honest people on the other side.

### v3-site-identity

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | high | regression | A customer who sent the form and then asks in the chat of the same browser gets no messages about that request |
| 2 | medium | fix can be bypassed | In the 'Existing customer' order dialog a stranger's pre-seeded number has no warning and cannot be unticked, while the real customer's e-mail gets the warning |
| 3 | medium | new defect | A stranger can cancel somebody's "stop" with one form or chat message, and the site writes to that person again |
| 4 | medium | regression | One password guess per second keeps the owner out of every new browser, and the documented password reset then locks out all browsers |
| 5 | medium | new defect | After the owner corrects a customer's number, orders on the linked second record keep writing to the old number |
| 6 | low | new defect | After a merge, "start" from the second number is confirmed, but updates to that number stay off |
| 7 | low | new defect | A waiting e-mail is still sent to a deleted person when the order is on a linked record |
| 8 | low | new defect | Strangers can fill the 'Possibly the same person' list: beyond 50 links the real duplicate is hidden and cannot be deleted together |
| 9 | low | new defect | docs/ADMIN.md describes order delivery as it was before the fix and says nothing about merging, the deletion choices or the sign-in rule |

### v3-site-messaging

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | high | fix can be bypassed | With 13 cheap web chats running, a new customer's WhatsApp message is never announced to the owner, and the customer gets no reply |
| 2 | medium | fix can be bypassed | One address can hide a web visitor's request for a person for hours to more than a day |
| 3 | medium | new defect | One address can delay the alert about a real order by more than a day |
| 4 | medium | fix can be bypassed | One person with an ordinary IPv6 /48 can still stop all order confirmations |
| 5 | medium | regression | A customer who was told 'a colleague is coming' and answers 'ok thank you' is taken off the waiting list; during a flood the owner never hears of them |
| 6 | medium | fix does not hold | After the daily limit, the text that caused the stop stays silent for ever, also days later |
| 7 | medium | regression | Furniture sizes, times and prices become the visitor's phone number, so the assistant never asks for the real one |
| 8 | medium | new defect | Foreign local numbers with a leading zero are silently turned into somebody else's or impossible numbers |
| 9 | low | new defect | 'Please opt me out of the extended warranty' ends all order updates |
| 10 | low | fix can be bypassed | The trunk zero after the country code is still kept for Brazil, Ghana, Morocco, Vietnam, Romania, Ukraine and others |
| 11 | low | new defect | The summary says that an order's confirmation is waiting although it is no longer needed |
| 12 | low | new defect | A long reply that is split only when it is sent gets a later reply in its middle |

### v3-forge-builder

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | high | regression | 'Fitted to a test' refuses honest projects: they can never become verified, and up to 30 model calls are spent on them |
| 2 | medium | fix can be bypassed | A serious, true review finding disappears when the 'fix' only renames a variable; the project is then verified and installed |
| 3 | medium | new defect | A finding that is fixed in the second review round still blocks the project |
| 4 | medium | new defect | One wrong high finding that quotes any line of the file blocks an honest build, and the build has no way to contest it |
| 5 | medium | new defect | After a wrong verdict the whole test file can be replaced by one empty test; the project is verified and the report does not mention it |
| 6 | medium | fix can be bypassed | Keys that the owner wrote into the request are shipped in .env.example, and the secrets check says 'passed' |
| 7 | medium | regression | An example value in the request is taken for a credential, so the honest project can never be verified |
| 8 | medium | regression | Blueprints whose test script builds first now always fail: the tests run before the build step |
| 9 | medium | fix does not hold | A test that swallows its failing assertion still gives 'verified' |
| 10 | medium | new defect | One mistaken 'model not found' stops all model work for 24 hours, even for the routing entry 'auto' |
| 11 | low | fix can be bypassed | Simple special cases still pass the 'fitted' check |
| 12 | low | new defect | A project deleted through the API during its build comes back, although the answer says its files were deleted |
| 13 | low | fix can be bypassed | Customer rows can still leave in the write-ahead file of a database with an unusual name, and settings files such as prod.env are packed |
| 14 | low | regression | Public keys and addresses in the code count as credentials |
| 15 | low | regression | A test file that checks a command by its exit code only is called worthless |
| 16 | low | fix does not hold | 'Its files were deleted' is untrue when the project folder is a link |

### v3-forge-security

| # | Severity | Kind | Finding |
|---|---|---|---|
| 1 | medium | regression | An Ollama model that is not downloaded yet counts as "no longer offered": after the download the build stays blocked for 24 hours, and Test deletes the owner's own model choice for good |
| 2 | medium | new defect | FreeLLMAPI's automatic choice ("auto") is parked for 24 hours when the proxy passes on that one upstream model was retired |
| 3 | medium | fix does not hold | Rollback after a replacement restores the right version, but not which of its workflows were on: a nightly job silently stays off |
| 4 | low | new defect | One model answered with 401 makes the whole provider test fail with "rejected the key", although another model has just answered with the same key |
| 5 | low | new defect | The dashboard button "Go back to version X" and its success message name the wrong version |
| 6 | low | new defect | A crash between placing the files and the database entry leaves the old record running the new files, and the old files cannot be reached any more |

## Round 3: the fixes

The lead engineer gave every fixer four principles for this round, because two rounds had shown the same
pattern: a guess never blocks or acts; every limit has two sides with a number and a test; only the person
concerned or the owner changes that person's data; one simple rule that can be measured beats several special cases.

### Website: identity, delivery, sign-in

- **I-2 order dialog for an existing customer** (fixed). Every address on the record has its own checkbox and one line saying where it came from and when. This uses new columns phone_origin and email_origin, plus the last WhatsApp message received from the number. Only addresses the owner entered, or used for an earlier order of this customer, are ticked in advance. A record that mixes a proved address with a typed one shows 'These may be two people'. If nothing is ticked, the dialog asks, and 'Send no messages about this order' is an explicit choice. The dialog can record WhatsApp consent for this one order. The server still answers 409 contact_changed, now also when a WhatsApp account has gained a number since it was shown. A POST without sendTo uses only the addresses ticked in advance.
- **I-3 a stranger can cancel somebody's stop (contract D2)** (fixed). Nothing typed in a form or web chat changes the consent or the stop on any record; it counts for that one request (contact_consent). Stop and consent are stored per number and survive corrections and merges. The success page shows the neutral START sentence, the same for every number, when WhatsApp can receive messages. The customer page shows since when a stop exists. 'Switch on again' is a separate confirmed click, needs clearStop on the server, and is logged as customer.stop_cleared. The owner can also record a stop.
- **I-4 sign-in while somebody guesses** (fixed). npm run set-password prints a one-time link (15 minutes, stored as a hash, the token sits behind the # so it reaches no log). The link is checked before any limit and makes the browser known. Used, expired or wrong links say so and count as attempts of an unknown browser. A known browser has only its own limit of 10 a minute and is refused outright beyond it. 'Sign out everywhere' and a password change keep the browser that did it known. Each refusal names its real cause and the way out. The numbers are in the code comment, SPEC section 15 and ADMIN.md.
- **I-5 a corrected address** (fixed). Before anything is saved, the site asks about open requests on other records that carry the old address (409 requests_elsewhere with a list; the main button changes them). A merge asks the same about addresses the remaining record gave up earlier, for requests made before that. I applied the rule to every other record that carries the address, not only linked ones, as P4 states it.
- **I-6 start from the second number after a merge** (fixed). Consent and stop are read per number, also for the second number of a merged customer. START sets contact_consent on that customer's open requests with the number. Because update() does not learn which number wrote, START and STOP count for all current numbers of a merged customer.
- **I-7 waiting e-mail to a deleted person (contract D1)** (fixed). anonymize passes the e-mail addresses that belonged only to the deleted person to notify.forgetCustomer. Addresses on records the owner keeps are not passed.
- **I-8 the list 'Possibly the same person'** (fixed). All checks use all links. The page shows 10 records and the total: same name first, then those with orders or a proved address. The delete dialog has one choice for all the others and asks again when the list has changed. Each link shows why and when it arose. A pair counts at most once a day, and a record gets at most 20 links from forms that name two existing customers; beyond that only a count grows. Links to a newly made record are not capped, because capping them would let a stranger hide the real second record.
- **Contract D4, wide network hash** (fixed). Added visitors.ip_wide_hash, requestInfo(req).ipWideHash and ipWideKey in src/http/security.js. The messaging engineer already uses the column.
- **Finding 9, documentation** (fixed). ADMIN.md (signing in, order dialog, corrections, possibly the same person, deletion, stopping messages) and SPEC.md sections 3, 4, 5, 8, 13 and 15 now describe the new behaviour and who pays for each rule.

### Website: messaging and alerts

- **D1 (contract): notify.forgetCustomer(customerId, scrub, { addresses })** (fixed). The third argument is optional. Waiting e-mails to a listed address are removed whatever customer id they carry, and upper and lower case do not matter. This was delivered before my other work.
- **I-1 (D3): a chat request after the form, or in a new chat days later, had no address** (fixed). contactOf in src/chat/engine.js uses the addresses typed in this chat first, then those of the newest earlier enquiry or order of the same browser, with the name and consent given there. Addresses on the customer record alone are never used. formSubmitted copies the form's details into the open chat. The first details typed in a chat replace those of the form. With no address the assistant asks and promises nothing.
- **M-1: an unanswered WhatsApp writer was never announced** (fixed). One rule in the new file src/chat/waiting.js is used by the bundles, the inbox filter, the 'waiting' mark and the overview list. The engine puts every unanswered chat into pending_human and emits the new event chat.waiting, which drives the alerts and reminders. Messages that a crash left unanswered are found at the next start. The overview page now lists who waits.
- **M-2, M-3 (INV-A, INV-B): one source could hide a real request or order for hours** (fixed). src/notify/alerts.js is rewritten around one rule, and sources are resolved in the new networks.js (the /48 for IPv6, the number on WhatsApp). An event gets a single alert while its source and the site have room; otherwise it goes into a bundle with one entry per source in turn. One source causes at most 12 single alerts and 48 messages in 24 hours. The whole site causes at most 12 singles in 10 minutes, 200 a day and 144 bundles, so 344 messages. The first 12 events of a source are named within about 10.5 minutes.
- **M-4 (INV-C): one IPv6 /48 could stop all order confirmations** (partly fixed). Limits count per source (/48). The first 3 orders of a source are confirmed at once until 100 different sources had one that day. Waiting confirmations go one per source in turn, customers with earlier orders first. One stranger can cause only 3 of the 5 confirmations an address may get in 24 hours. The sentence on the page with the order code is still missing, because public.js is not my file; notify.isConfirmationWaiting(orderId) is ready for it.
- **M-5: 'ok thank you' took a promised chat off the list** (fixed). Thanks, 'ok' and 'bye' do not end a stop. When the assistant resumes, the chat stays pending_human until the team answers it, or opens it while the assistant is on. A bundle entry leaves only when it was named or the team took care of it.
- **M-6: after the daily limit the same text stayed silent for ever** (fixed). Every stop ends by itself: repeated text on a different text or after 6 hours, the hourly limit within 1 hour, the daily limit and 'not sure' after 24 hours without a machine-like pattern. While stopped, the same text is silent for 6 hours; later it is a new message.
- **M-7: sizes, times and prices became phone numbers** (fixed). Digits count only with + or 00, directly after a phone word (or before 'is my number'), or as the whole answer to our question. A number that lacks its country code is shown first and stored only after 'yes'. Hand-off alerts now quote the customer's last message, so 'call me on 07911 123456' still reaches the owner.
- **M-8, M-10: wrong or impossible phone numbers were accepted** (fixed). The table of national lengths is extended from libphonenumber data. The trunk zero is dropped everywhere except in a short list with its source in a comment. A leading zero with country 1, impossible lengths (also after + and 011) and ambiguous digits are refused. Numbers that WhatsApp reports are never checked this way.
- **M-9: opting out of a warranty ended all updates** (fixed). After 'opt out of' or 'unsubscribe from' only words for messages, lists, newsletters, marketing, WhatsApp, the business name, 'this', 'everything' and the like end the updates. Anything else, and a wish to stop that names a new number, goes to the team with the STOP hint.
- **M-11: the summary named orders whose confirmation is no longer needed** (fixed). The report filters by whether the confirmation is still needed, and sendWaiting clears the entry in every case.
- **M-12: a later reply landed inside a split one** (fixed). Messages of one group are ordered by the time they were written and then by id.
- **D2, my side: the START sentence in the chat** (fixed). When the visitor gave a number and the connection can receive messages, the chat adds the neutral sentence. START still calls the same customers function.

### AutoForge: model routing, provider tests, capabilities

- **R-1 (v3-forge-security 1 and 2, v3-forge-builder 10): a missing Ollama model, FreeLLMAPI's 'auto' and passing texts counted as 'no longer offered' for 24 hours** (fixed). model-gone.js now gives a verdict: gone, missing, closed or later. 'Gone' needs a remote provider, a non-routing name, and either 404/410 with a sentence about the model or 400 with a sentence that it was retired. The new route-state.js keeps the state in llm_route_state without a migration. The first such answer rests the route 10 minutes, and a second one at least 10 minutes later rests it 24 hours. A model missing on a local server (kind ollama, this computer, the private network) rests one minute with the advice 'ollama pull <model>'. Payment, plan, region, verification and enabled-provider texts rest one hour as quota, with the provider's sentence. Maintenance is a server error. Requested parameters stay a bad request.
- **R-2: nothing was asked while every route rested, so work stood still although the provider was back** (fixed). When every route of a role rests, the router asks the one whose rest began earliest, once per wake-up and once at the start of a new run. Runs waiting for retired models wake every 20 minutes. At least 5 minutes lie between two such requests to one provider. Daily limits set by a person are never exceeded.
- **R-3: a provider test deleted models that the owner had chosen** (fixed). applyProbe never removes a model from a person's chain. Resting routes carry a note, shown on the provider card, in 'forge providers routes', 'forge providers test' and 'forge doctor', together with what the person can do. A test in which the model answers ends its rest; for FreeLLMAPI one answer of 'auto' ends the rests of all its routes.
- **R-4: one 401 made the whole provider test fail with 'rejected the key'** (fixed). The key is blamed only when no model answered and a second model was refused too, or there was no other to try. After an answer the text is 'this key may not use it, although it works for other models' and the test goes on. A 401 that speaks of payment is shown as no allowance. 'forge providers test' stores the model list whenever the connection worked.
- **R-5: a rollback did not restore which workflows were on** (fixed). A version that goes out of use keeps its switched-on workflows in origin.startAgain, in the same transaction, and gets them back on rollback through every entry point. Within one origin the person's last word counts. What stays off, and hand-made changes that are lost, are named in the check 'automatic workflows', which 'cap rollback' and the dashboard print.
- **R-6: the dashboard button and its message named the wrong version** (fixed). GET /api/capabilities gives rollbackTo for the version in use. The button and the question use it, and the success message is built from the answer of the rollback route.
- **R-7: a crash between placing the files and the database entry left the old record running the new files** (fixed). New files go into a folder of their own (<version>, then <version>_2 and so on). Installed files are never moved, so the database row is the only switch. Damage left by earlier versions is repaired at start and in 'forge doctor': a record is pointed at its own files when its folder holds another manifest and an unrecorded '+n' or '.replaced-' folder holds the recorded one. The log and doctor say so.

### AutoForge: builder honesty

- **B-1, B-11: code fitted to a test** (fixed). Found done and tested. Only an answer written into the code that matches one test's input AND expected value, next to a general computation in the same function, counts as strong. A strong case blocks until an independent opinion clears it; if no opinion can be had, it keeps blocking. Weaker suspicions become a question to the reviewer and a note. I added the missing test for the limit of 3 opinions per build.
- **B-2, B-3, B-4: four ends of a review finding** (fixed). Found done and tested for resolved, dismissed, upheld and open, with 2 verdicts per finding and 6 per build. I corrected endOfFinding: a finding about code that does not exist is never called resolved (see BL-10).
- **B-5: a wrong verdict must not remove other tests** (fixed). Found done and tested. A rewritten test file must keep every test that was not named; it is refused, asked for once more, then the old file stays. The report says what changed, why and who decided.
- **B-9, B-15: check tests-notice** (fixed). Found done, with two faults that I corrected. The limit of 15 files counted per check, now per build. Files for which cover.js had no round left were dropped without a note, now they are named.
- **B-6, B-7, B-14: credentials block only when certain** (fixed). Found mostly done. Corrected in detect.js: a 0x address after the word 'token' and a publishable pk_live_/pk_test_ key after 'key' in the request were treated as credentials and blocked. They are notes now; a longer 0x private key still blocks.
- **B-8: blueprint scripts run in order** (fixed). Found done and tested. The three blueprint configurations are now tested through the real verifyBlueprintProject instead of raw commands.
- **B-12, B-13, B-16: deleting and exporting projects** (fixed). Found done and tested: 409 with the run's id, only a link is removed and the real folder is named, database companions and *.env files are left out and named on the command line and in the dashboard.
- **SMOKE: own data folder for the smoke check** (fixed). Found done and tested. DATA_DIR points to a temporary folder that is removed afterwards.
- **Honest projects through the complete final verification** (fixed). Proved with the real functions, before my changes and again on the final code. task-list, csv-to-json, url-shortener and the starter example pass syntax, files, tests, no answers fitted to tests, smoke, secrets and tests-notice (29, 23, 13 and 192 tests). The blueprint configurations minimal, candle-studio and photographer-chat-off pass tests, smoke and secrets (869 tests each). No notes and no failures.

## The learning features under review

Lessons, the proposals that builds make, and the web starter were added after the first rounds. Three reviewers
who had not written them tried to break them on a frozen copy: 34 findings, 50 attacks that held.

### Lessons and starters inside a build

| # | Severity | Finding |
|---|---|---|
| 1 | medium | The copies of the 73 lessons push the owner's own notes out of every build |
| 2 | medium | With lessons the review prompt can become too large, and the project is then called verified without any review |
| 3 | medium | The plan paths lib//service.js and lib/./service.js get past the guard and overwrite the tested foundation |
| 4 | medium | A plan entry that is a folder of the starter crashes the build, and every retry crashes the same way |
| 5 | medium | A foundation file damaged once by a test is never restored, even after the test was corrected |
| 6 | medium | An instruction written in invisible characters passes a person's approval |
| 7 | medium | Lesson text is changed into broken HTML before it reaches the model that writes the page |
| 8 | medium | Capabilities and command-line tools get lessons about AutoForge's own machinery |
| 9 | medium | The database-and-sign-in starter is recommended to projects that rule it out |
| 10 | medium | A review finding about code that does not exist becomes a proposed lesson |
| 11 | medium | A short proposal is not recognised as a repetition, not even of itself |
| 12 | low | The counter-case of a lesson can close and open sections of the review-fix prompt |
| 13 | low | The report omits a lesson that models were given when it was deleted during a pause |

### The lesson store, its API, command line and pages

| # | Severity | Finding |
|---|---|---|
| 1 | high | The lesson copies push the owner's own notes out of builds, research answers and searches |
| 2 | medium | On the Research page the owner's older sources can no longer be seen or removed |
| 3 | medium | A program with the dashboard token can make a build's proposal active, against what the documentation promises |
| 4 | medium | Websites that people type into often do not get the promised basic protection lessons |
| 5 | low | Single everyday words select a wrong technical topic |
| 6 | low | Approve and Discard act on the id only, so an out-of-date tab can delete an approved lesson or approve text nobody saw |

### The web starter

| # | Severity | Finding |
|---|---|---|
| 1 | high | Setting the database aside while another process still uses it destroys confirmed entries |
| 2 | high | A migration that rebuilds a table silently deletes all rows that refer to it |
| 3 | medium | Rows in a project table named lib_... do not count as data, so the database is set aside |
| 4 | medium | The conventions never say that a migration must not be edited: tests and smoke check pass, the live site does not start |
| 5 | medium | A first migration that also inserts starting rows cannot be corrected during a build |
| 6 | medium | Admin GET routes can change data, and a link on any website then acts as the owner |
| 7 | medium | A second start, even one that fails, replaces the first password of the running service |
| 8 | medium | A visitor with a private address behind an appending proxy can invent addresses and escape every limit |
| 9 | medium | DEFAULT_COUNTRY=DE or GB is silently ignored, and every local phone number is refused |
| 10 | medium | CSV export: typed text can still become a formula where spreadsheets separate by semicolon |
| 11 | medium | One forgotten limit() leaves a public route open to unlimited writing |
| 12 | low | innerHTML in a page still shows markup typed by strangers, although one header line would block it |
| 13 | low | The generated first password stays valid for good after sign-in, and nothing suggests changing it |
| 14 | low | After the clock is set back, addresses with a full limit wait for the whole difference |
| 15 | low | el() silently accepts htmlFor and textContent and produces a broken element |

### What was changed

**The web starter**

- **S-A (real build): pages are never looked at** (fixed). New template/test/foundation/project-pages.test.js with its rules in page-rules.js. Every message names file, line and what to do instead. On the kept pottery project it names exactly 12 places: 2 style elements, 2 inline scripts, 7 innerHTML uses, and the link /admin/login. In Chromium the policy blocks inline scripts, style elements, style attributes, on... attributes, javascript: links and foreign pictures. I read 'link names another website' as the <link> element, so an ordinary <a> to another site is allowed. Also reported because the browser certainly blocks them: foreign frames and form targets, javascript: addresses, and a script that uses import without type=module.
- **S-B (real build) and S-4: conventions** (fixed). CONVENTIONS.md has 105 lines and contains every requested rule and a complete page. The example is marked with 'FILE path' lines. To fit, its server part moved into src/app.js, so the example no longer shows one file per feature; that is said in the text instead. starter.json requires public/main.js and public/style.css; the example's index.js became main.js.
- **S-1, S-3, S-5: the foundation set databases aside** (fixed). Setting aside is removed. A changed or removed migration stops the start, names the migration and the data folder and gives both ways out. A project migration that creates a lib_ table is refused. A migration that another process has just applied is compared as well.
- **S-2: rebuilding a table deleted its child rows** (fixed). Foreign keys are off around each migration and on again afterwards. Before the commit, foreign_key_check must be empty and no existing table may refer to a table that has disappeared. BEGIN/COMMIT/ROLLBACK inside a migration is refused, because it would end the check early.
- **S-6: an owner's GET could change data** (fixed). GET and HEAD on owner routes are refused with 403 when Sec-Fetch-Site is cross-site or same-site. In those handlers db.run and db.tx throw the agreed message, also after an await. Writing SQL passed to db.get or db.all is refused by SQLite too.
- **S-7, S-13: sign-in and first password** (fixed). The first password is made once, after listening, and printed once; ADMIN_PASSWORD counts only while no password exists. A generated password has the same limits as any other. A known browser has only its own limit. The reset command sets a new password and prints a one-time link (15 minutes, stored as a hash) to the new foundation page /lib/sign-in.html, which then opens /admin.html if it exists. generated: true is in the sign-in answer and in /api/admin/me, and the example offers the change form. The change to the account table is an appended foundation migration.
- **S-8: invented visitor address** (fixed). The TRUST_PROXY-th entry from the right counts as it stands; if it is no address, the address of the connection counts.
- **S-9: DEFAULT_COUNTRY=DE accepted silently** (fixed). Checked at start with the agreed message.
- **S-10: formulas inside CSV cells** (fixed). A formula sign after ; , tab or line break, also behind quotes, gets an apostrophe. LibreOffice found 0 formulas in 13 typed texts with separators ; , and tab. FOUNDATION.md says what was checked.
- **S-11: public routes without a limit** (fixed). All public changing routes share 100 requests in 10 minutes per address or /64 and 300 per /48. The signed-in owner and the sign-in routes are not counted. The test helper leaves requests without ip out of this limit only. Added: router.post(path, handler, { limit: 5000 }) for a webhook that sends for many people.
- **S-12: injected markup through innerHTML** (fixed). require-trusted-types-for 'script' added; el(), the example and the printed page work in Chromium without a policy message.
- **S-14: limits after the clock is set back** (fixed). Entries with a time in the future are dropped.
- **S-15: el() with htmlFor and textContent** (fixed). htmlFor becomes for, className becomes class, textContent and innerText become a text child.

**Lessons**

- **L-1: lesson copies crowd out a person's own sources** (fixed). Already done by the interrupted engineer; no code change from me. Copies have their own full-text index, and every query leaves them out unless the collection is named. Research answers add at most 2 marked lessons, and only beside other sources. Reviewer reproductions t2, t9 and t10 now give the owner's notes in full (for example 4 of 4 own sources in the answer, and the same spec prompt before and after the lesson copies).
- **L-2: Research page hides older own sources** (fixed). Already done; no change. Checked in Chromium against the real server with 135 own sources: pages 1 to 100 and 101 to 135, one line about the searchable lessons, no copies in the list or its count.
- **L-3: a program can make a lesson active** (fixed). Already done; no change. Reproduction t1: copying, deleting and sending again all stay proposed; activating with the token gives 403. docs/LESSONS.md says openly that a hostile program holding the token can still sign in like a browser.
- **L-6: decisions made on an out-of-date page** (fixed). Already done; no change. In a real browser: approve and discard work; an out-of-date Approve gets 409, a message and the new text.
- **L-4, L-5 and the matcher: few lessons that fit** (fixed). Mostly done, with real gaps that I closed. (1) The two basic lessons were chosen but stood last, so the 5,000-character spec prompt cut them for ordinary requests such as a salon booking site. Now at most two lessons stand before them (the best lesson of each clearly named topic), then the two basic ones, then the rest. (2) Request wording that was not recognised now is; see behaviourChanges. (3) Two lessons retagged.
- **L-7: invisible characters in lessons** (fixed). Already done; no change. The hidden-text reproduction is refused, naming the field and the characters.
- **L-8: one function for how alike two lessons are** (fixed). Already done; no change.
- **L-9: title of a removed or switched-off lesson stays readable** (fixed). Already done; no change.
- **Check of the 44 changed lesson files** (fixed). All 73 parse. The earlier changes were topics plus five small wording edits that removed text looking like tags; no counter-case or example was lost. README numbers and index match the files. All implementsLessons ids in the starter and the support-site blueprint exist.

**Lessons and starters inside a build**

- **BL-1: lesson copies displace the owner's notes** (fixed). The research base already leaves out the copies inside the query (checked in kb.js). The build asks for 4 hits; the filter after the limit is gone.
- **BL-2: the review fits or says that it did not happen** (fixed). New review-request.js: one budget of 45,000 characters for files, rules, specification and lessons. On a refusal for size it asks without the lessons, then in parts of 15,000 characters with a summary of the specification, halving as needed; at most 10 requests per round. Files nobody saw are named. Without any review the report, README, progress line, dashboard and command line say 'checks passed, not reviewed' with the reason, and a capability is not installed by itself.
- **BL-3, BL-4: plan paths and retry** (fixed). Paths that are not in normal form, folders, files below files, names that differ only in case, and foundation files in any spelling are refused with a reason the model can act on. isFoundationFile normalises again. New replan.js: a plan whose files could not be written is marked as failed, and a retry asks for a new plan and starts with an empty project folder (the old state stays in git).
- **BL-5: damaged foundation files** (fixed). Foundation files are put back from the starter before every check and around unit tests. When a run changes one again, the 'files' check names the run. For tests, each test file is run alone to find the culprit (at most 2 minutes), and that test is repaired; when starting the application did it, the application's own source files are repaired.
- **BL-7, BL-12: lesson text reaches models unchanged** (fixed). One function, lessonText in prompts.js, is used wherever lesson text enters a prompt. It rewrites only the marks of real sections and the DATA marks, using square brackets.
- **BL-9: starter recommendation** (fixed). Recommended only when the text describes a website that takes input, not when it says command line, static, no forms or nothing stored, and worded as a condition.
- **BL-10: evidence for learning** (fixed). Only confirmed findings are evidence, and the report never calls an unconfirmed one fixed. A kept repair round that solved a failure of the finished project is evidence.
- **BL-11: repeated proposals** (fixed). Uses lessonLikeness and SAME_LESSON from src/lessons/alike.js; the builder's own measure is removed.
- **BL-13: lessons that were given** (fixed). Each step keeps id and title of the lessons it put into a prompt, and the report reads that record.
- **Starter's engineer: pages named line by line** (fixed). Lines of the form public/<file>:<line>: ... in failures of foundation tests make exactly those files the repair targets (at most 6 per round), each with its complete list of lines. Before, such failures had no repair target at all.

## Round 4: the fourth look

Six verifiers on a frozen copy, now with the learning features included. 109 earlier points confirmed as fixed,
46 reported: 1 high, 24 medium, 21 low.

### The web starter

| # | Severity | Finding |
|---|---|---|
| 1 | medium | The page test fails honest, working pages: ids and addresses it cannot know are reported as certain errors |
| 2 | medium | db.run() silently executes only the first of several SQL statements |
| 3 | medium | One row that already refers to nothing blocks every later migration, and the service does not start |
| 4 | low | A test that expects a 500 is told 'this is a defect in the project's code, not in the test', and nothing names the way out |
| 5 | low | The page test misses common certain mistakes, including the way the printed example looks up its elements |
| 6 | low | The rebuild recipe in FOUNDATION.md drops unique indexes without a word |
| 7 | low | ADMIN_PASSWORD set after the first start is ignored without any message |
| 8 | low | el('option', { disabled: '' }) builds an option that is not disabled |
| 9 | low | The cause of a server error loses its places in the code when the project lies below a folder named lib |

### Website: messaging and alerts

| # | Severity | Finding |
|---|---|---|
| 1 | medium | A visitor who confirms the number with anything but a few exact words loses the request, and the owner is not told |
| 2 | medium | The answer to the assistant's own question for a number is not seen when ordinary words stand around it; the second time the request is dropped |
| 3 | medium | Second person at a shared computer gives their own number one message after the wish: confirmation, order code and all updates go to the first person |
| 4 | medium | One connection can cause 144 owner messages in 24 hours, not 48 as SPEC and ADMIN.md state |
| 5 | medium | Numbers in the usual Russian, Kazakh, Ukrainian and Lithuanian spelling with a leading 8 are accepted as numbers that cannot exist |
| 6 | low | A number that waits for "yes" is forgotten when the visitor mentions a second wish or asks about an order first |
| 7 | low | "Hi" followed by the real message within 30 seconds: the owner is alerted only about "Hi" |
| 8 | low | Opening an unanswered WhatsApp chat takes it off the waiting list although nobody will answer |

### Lessons

| # | Severity | Finding |
|---|---|---|
| 1 | medium | A website that "shows" something and also takes reservations, applications or donations gets no lessons at all, and the tested starter is not recommended |
| 2 | medium | The CSRF lesson given to nearly every website says to refuse Origin "null", which locks out every honest visitor when the site sends Referrer-Policy: no-referrer |
| 3 | medium | "Phone" as a device still selects the phone-number lesson and puts it in first place |
| 4 | medium | Requests to read web pages are mostly not recognised, so the lessons on untrusted page text and safe fetching do not arrive |
| 5 | medium | A capability build gets website lessons in its specification prompt, and "forge lessons match --kind" reports something else than the build gets |
| 6 | low | Text of a proposal that nobody approved reaches the models of a waiting build when the proposal is switched off |
| 7 | low | Reading a CSV file and a number of places select lessons about something else, partly in first place |

### AutoForge: model routing and capabilities

| # | Severity | Finding |
|---|---|---|
| 1 | medium | One 403 or 401 switches a model off until a person acts: a refused prompt, a firewall page or a passing 401 stops every build |
| 2 | medium | `forge providers test` puts a provider back into every kind of work from which the owner had removed it |
| 3 | medium | A used-up daily allowance of Google's free tier is taken for a limit per minute: one waiting build sends 3,773 requests in 22 hours |
| 4 | low | OpenRouter's "This model is unavailable for free" and similar endings are not recognised, so the model is asked before every call and nothing tells the owner |

### Website: identity, delivery, sign-in

| # | Severity | Finding |
|---|---|---|
| 1 | medium | Merging an old record that said stop into a customer's current record silences the current number, which never stopped. The other merge direction does not |
| 2 | medium | The shipped Render deployment uses TRUST_PROXY=1. Since internal entries are no longer skipped, all visitors may share one address there |
| 3 | medium | The documented Cloudflare-in-front-of-Fly.io setup lets a visitor invent any address through the .fly.dev name |
| 4 | medium | On hosted sites the 'way in that always works' has no instructions, and the command without DATA_DIR reports success, makes a second database and prints a dead link |
| 5 | low | The order dialog creates an order without any messages, and without asking, when it is submitted before the address list has loaded |
| 6 | low | 'Change them, too' also changes requests that arrived after the question and were never shown |
| 7 | low | CSV export: a formula that begins with a decimal comma number passes the new protection inside a cell |

### AutoForge: builder

| # | Severity | Finding |
|---|---|---|
| 1 | high | A capability whose main code no reviewer ever saw is called 'Verified' and installed by itself |
| 2 | medium | A judge that confirms a defect but gives no example is counted as saying the code is right |
| 3 | medium | For files over 12,000 characters the judge and the reviewer are not shown the code in question; a right fix is undone |
| 4 | medium | An honest special case blocks the project for good when the judging model is away for a minute |
| 5 | medium | One page defect that the model cannot fix uses up all repair rounds; the server failures get none |
| 6 | low | tests-notice calls a worthless test file good when it runs longer than 10 seconds |
| 7 | low | An honest test file that takes more than 20 seconds in total fails the tests check |
| 8 | low | Builds make one review round although the settings page and the documentation say two |
| 9 | low | A true new finding is dropped without a trace when it has the title of a dismissed one |
| 10 | low | A repaired defect becomes serious again when the reviewer repeats it with code that no longer exists |
| 11 | low | tests-notice says functions are not tested although the tests exercise them, when the module uses them itself |

## Round 4: the fixes

### Website: identity, delivery, sign-in

- **SI-1: a merge copied a stop from one number to another** (partly fixed). src/customers.js: merge() copies neither a stop nor a consent. The kept number gets the word it had before, the other number and its WhatsApp account keep theirs in customer_identities, and an account no longer slips onto the other number (merge, upsertByContact, linkWhatsapp). recordOptOut(id, sender) and update(id, {waOptIn:true}, {sender}) change only the number that wrote. The merge dialog, SPEC section 15 and ADMIN.md are corrected. Still open: src/chat/engine.js (not my file) calls both without the sender, so STOP or START sent on WhatsApp by a merged customer still acts on all of that customer's numbers. Until the contract request is applied, the SPEC and ADMIN.md sentences on this are ahead of the behaviour.
- **SI-2: Render used TRUST_PROXY=1** (fixed). deploy/render.yaml uses CF-Connecting-IP. DEPLOY.md has Render under 'Visitor addresses' with Render's article as source, 'We have not tried it on Render: check it under Settings > Visitor address', and an upgrade note that every proxy counts, internal ones included.
- **SI-3: a header named in TRUST_PROXY is believed from everybody** (fixed). src/env.js refuses X-Forwarded-For and Forwarded at start and says to use a number. DEPLOY.md has a new section 'Close the way around the proxy' (Fly.io, own server, Railway/Render). .env.example, fly.toml and SPEC state the condition.
- **SI-4: the password command made a second database and printed a dead link** (fixed). scripts/set-admin-password.js stops with 'There is no site in <folder>. Set DATA_DIR to the data folder of the site.' before asking or writing anything, when site.db is missing, empty or of another program. --new-site creates one on purpose. It always prints the folder it changed. DEPLOY.md and ADMIN.md give the commands for Docker, Fly.io, Railway and Render.
- **SI-5: order created before the address list had loaded** (fixed). order-dialog.js shows 'Loading ...' or an error with 'Try again', and Create order does nothing until the addresses are on the screen. After a wait it asks the owner to check them and press again. POST orders answers 409 choose_addresses for customerId without sendTo when the record has addresses and none is preselected; sendTo {} means nobody.
- **SI-6: 'Change them, too' also changed requests that were never shown** (fixed). Each listed request has a key (type:id:kind) and the answer sends the list of keys. When the current list differs, PATCH and merge answer 409 with the new list and change nothing. follow: true is refused with 400; follow: false works as before. The dialog asks again.
- **SI-7: formula after a decimal comma number passed the CSV protection** (fixed). src/api/admin-data.js: inside a cell a number is left alone only before a semicolon, tab, line break or the end.

### Website: messaging and alerts

- **SM-1 [medium] A visitor who confirms the number with anything but a few exact words loses the request** (fixed). While our question about the number is the last thing we said, a message that begins with an affirmative word and has no negation and no other number counts as yes, whatever follows. A name, e-mail address, question or second wish next to the yes is used or answered. After two questions without a usable answer the chat joins the waiting list. The owner gets 'A request in chat #N waits for you / Number as typed, not confirmed: 07911 123456' with the text of the request. After that only a plain yes counts. The request is kept in the chat and on the waiting list, not as a lead: a lead needs a customer record, which would mean using the unconfirmed number.
- **SM-2 [medium] The answer to our own question for a number is not seen among ordinary words, then the request is dropped** (fixed). After our own question, every number the phone rules accept is shown with the confirmation question, except dates, times, sizes with a unit or label, and labelled document numbers. A question in the same message is answered first, and further words are added to the request. When the last answer had digits that cannot be completed, the request goes to the team with the digits as typed instead of 'let's leave it there'.
- **SM-3 [medium] Second person at a shared computer gives the own number one message after the wish: messages go to the first person** (partly fixed). Requests stored with taken-over addresses are remembered with the number of the earlier request. The first details typed in the chat, and a number confirmed later, replace name, phone, e-mail and consent of all of them while they are open. The confirmation then goes to the new address and no second lead is made. A number typed with '+' without having been asked for has no consent yet, so the assistant asks 'May we write to +44 ... on WhatsApp?' with the consent text. Retyping the known number keeps the other address and the consent. Confirmations already sent go on counting for the earlier person. Not changed: the confirmation of the wish itself, sent before the new details are typed, still goes to the earlier address.
- **SM-4 [medium] One connection can cause 144 owner messages in 24 hours** (fixed). Reminders about chats in which the team wrote have a share of their own per source: 12 in 24 hours on time, then once an hour. The bound per source is 12 single alerts + 12 + 12 + 24 bundles = 60, now stated in SPEC section 7, ADMIN.md, the comment in alerts.js and MESSAGES_PER_SOURCE. The verifier's case dropped from 144 to 34 messages. The sentence 'Many alerts came at once' is left out when a bundle has only one entry.
- **SM-5 [medium] Numbers typed with a leading 8 are accepted as numbers that cannot exist** (fixed). With default country 7, 370, 375 or 380 the dialled 8 is dropped. Belarus (375) was added because it has the same rule. One fixed list of assigned calling codes, taken from libphonenumber 9.0.46, is used for every number typed with its country code; everything else is refused with the existing message. Lithuania got its number length. A trunk zero after a country code is now also dropped when the plus is missing.
- **SM-6 [low] A number that waits for yes is forgotten after a second wish or a question about an order** (fixed). The second wish joins the waiting request and the question for the known number comes back. After a question about an order the chat returns to it as well. A wish added after the team was told is announced to the team too.
- **SM-7 [low] 'Hi' followed by the real message within 30 seconds: the owner is alerted only about 'Hi'** (fixed). The chat is remembered in the settings, so it survives a restart. The first run of notify.bundles after the 30 seconds sends one reminder with the newest text if the chat still waits. The message that the alert already contained causes none.
- **SM-8 [low] Opening an unanswered chat takes it off the waiting list although nobody will answer** (fixed). Opening ends the waiting only when the customer's last message has a later answer. An answer on the owner's own phone still ends it. The hint in the admin thread says 'waits until you answer or close the chat'.

### AutoForge: builder

- **FB-1 [high] A project with source files that no reviewer saw was called Verified and installed** (fixed). review.js keeps the files that no round has shown and the reason. pipeline.js counts unseen non-test, non-doc files. Report heading, README, command line, dashboard, release question and progress say 'checks passed, N of M source files not reviewed' with the reason, and the capability is not installed by itself. summary.notReviewed covers this case; the new optional summary.reviewGap {files, of} carries the numbers. Unseen test files are only named. A workflow build writes no source files and has no review, so nothing changed there.
- **FB-2 [medium] A verdict 'defect' without an example counted as 'no defect'** (fixed). judgeFinding: a first 'defect' without an example is asked again. A second 'defect' is upheld; when the limit stops the second question the finding ends open. The schema requires the example only when defect is true, so the ordinary format repair asks for it and a 'no defect' answer without the field is not lost. If the format repair fails, one more verdict with the loose schema keeps the word 'defect'. For a special case any final 'defect' counts as confirmed and blocks.
- **FB-3 [medium] Judge and reviewer were not shown the code in question in files over 12,000 characters** (fixed). New src/builder/excerpt.js: the whole file when the request stays within 45,000 characters, else the quoted and changed lines (old and new) with surroundings, and a 15,000-character form when a model refuses the first as too long. When the place does not fit, nobody is asked and the finding stays open with that reason; the change is then kept, not undone.
- **FB-4 [medium] An honest special case blocked the project when the judging model was away** (fixed). fitted-opinion.js waits once in a build for a model that is away. Cases without an answer go to env.unjudged and are asked about again before the last check. Only a case that a judge calls a defect blocks and is repaired. With no answer at all it is a note, the project is 'checks passed, not reviewed' and is not installed. Unanswered requests do not use up the 3 opinions.
- **FB-5 [medium] One page defect used up all repair rounds** (fixed). The lead's fix is unchanged. Added the scripted build test and one sentence in ARCHITECTURE.
- **FB-6 [low] tests-notice called a worthless slow test file good** (fixed). A time-out counts as noticed only when the longest single test (or the whole run) needs less than half of the limit with the real modules. Otherwise 'not measured', a note.
- **FB-7 [low] An honest test file of more than 20 seconds failed** (fixed). Node 22.24 applies --test-timeout only to whole files and never to a single test. test-reporter.js now enforces the per-test limit: when no test of a file has started or ended for 20 seconds, that file's process is stopped and the other files still run. A file has only the limit of the whole run. The failure names test and limit. The test file is the first repair target and the source it tests the second, because code that never answers can be the cause. A run that hits the limit for all tests names the file that was running.
- **FB-8 [low] One review round although two are documented** (fixed). pipeline.js reads getSetting(settings, 'builder.defaults'); the second copy of the defaults is removed.
- **FB-9 [low] A true finding dropped because of the title of a dismissed one** (fixed). isSameFinding: with the same title, two findings that both quote code that is really there are the same only when they quote the same place (one quote inside the other, or the same shape).
- **FB-10 [low] A repaired defect became serious again through a repeated old answer** (fixed). A settled finding opens again only with a quote that is in the file now, and then takes the new quote. Otherwise the repetition is listed as a remark and is not repaired. Whether old quotes are still there is stored with the review step, so a resumed build decides the same.
- **FB-11 [low] tests-notice refused modules that use their functions only themselves** (fixed). When nothing fails, the tests run once more with the exported values removed too. If they fail then, it is a note. For newly written cover tests this result does not count as noticing.
- **Lessons 5 (kind): website lessons in the specification prompt of a tool** (fixed). The first choice of lessons passes kind 'capability' for a capability build. Workflow builds use no lessons, and BuildInput has no way to request a stack explicitly, so there was nothing to pass for a command-line tool.
- **Lessons 6: the text of an unapproved proposal reached a waiting build** (fixed). readLessons uses only store.active(), whatever the reason for another status.

### AutoForge: model routing

- **FR-1: one 401/403 switched a model off until a person acted** (fixed). The first 401/403 rests the route for 10 minutes. It is marked refused only when a different request (compared by a hash of its messages) is refused at least 10 minutes after the first. From the second refusal on it is asked once an hour, and one answer ends the state. While a refusal is unconfirmed, other requests may still ask it, at least 5 minutes apart per provider. A 403 that is a web page, or that speaks of flagged input, safety or moderation, is a bad request for that prompt only and rests nothing; texts about a suspended or flagged account or key are excluded from that. A key that is missing locally still counts as certain at once.
- **FR-2: 'forge providers test' put a provider back into every kind of work** (fixed). storeTest now fills only kinds of work without any model and does nothing to the routes for a provider that is switched off. The command prints one line per changed kind of work with the models before and after; --json has routeChanges per provider. 'providers add' and the setup still fill every role. The help text is corrected.
- **FR-3: a used-up daily allowance was taken for a limit per minute** (fixed). A 429 is about the day when a quotaId contains PerDay, the limit is 0, or the text speaks only of a day. The route then rests for the stated time but at least 1 hour, and 3 hours when nothing is stated (the value the code already used). For every other stated time, the time is only the minimum: the pause triples with each failure in a row up to 15 minutes. The waiting text and the route's note say that the daily allowance is used up, when it is asked again, and which model does the work meanwhile. DEVIATION: it does not rest until the next midnight. Google's day starts at a different time than the user's midnight, so a model could stay unused for many hours after its reset.
- **FR-4: 'unavailable for free' and similar endings were not recognised** (fixed). 'unavailable for free', 'free period ... has ended', 'unable to access <kind of> model' and the code model_not_available count as closed to this account: one hour of rest with the provider's sentence, shown like the other states. The plain 'Unable to access model x' with 404 stays 'gone', as an existing test requires.

### Lessons

- **LE-1 (v4-lessons 1): a website that "shows" something and also takes input got no lessons and no starter** (fixed). src/lessons/topics.js: the guess from "shows / lists / about" is gone. The two basic lessons are left out only when the request says itself that nothing is typed (a static, read-only or display-only page; no or without forms or input; "nothing is entered"; "nobody enters anything"). They are never left out when customer data, orders, forms, chat, sign-in, an owner's area, uploads, search, pages of others or webhooks are among the topics, or when a word of input occurs (now also reservation, application, enquiry, donation, appointment, RSVP, enrol, join, booking, guess, swap, pin). The words "our shop" and its phone number do not count as customer data here, so the two earlier expectations about a static shop page still hold. docs/LESSONS.md step 4 now says exactly this.
- **LE-2 (v4-lessons 2): the CSRF lesson locked out honest visitors when the site sends Referrer-Policy: no-referrer** (fixed). Rule, Counter-case and Check of csrf-check-on-every-changing-route are rewritten as decided. I then read all 73 lessons for rules that hurt an honest person when followed to the letter, and changed the wording of 8 more: (1) pauses-survive-clock-changes: one minute of tolerance. Its rule ended a pause after a 2-second clock correction, against its own check. (2) opt-out-understands-plain-words: "stop" alone and "no longer want these messages". "I no longer want the red one" ended the updates. (3) consent-belongs-to-an-address: consent is checked before updates and advertisements, not before the message that asks for it or one the person requests. A tool that only sends says the caller needs consent, and does not refuse. (4) forms-must-not-reveal-known-customers: somebody who signs up again is told by e-mail instead of waiting for nothing. (5) typed-numbers-need-a-country-code: a number that only a person reads is kept as typed. (6) encode-for-the-place-of-output: plain negative numbers in CSV stay numbers. (7) cut-off-output-is-not-complete: prose is rejected as a continuation only in code and pages. (8) scan-for-secrets-before-shipping: keys made to be public may stand in the page.
- **LE-3 (v4-lessons 3): "phone" as a device selected the phone-number lessons and put them first** (fixed). "phone" and "telephone" need a second sign in the same sentence: the words of the decision, plus "name", "text message" and "e-mail or phone". Device phrases are taken out first ("on every phone", "phone-friendly", "phone screens", "used phones", "phone repair", "by phone"), so "a contact form that works on every phone" is right too. "Phone number", "telephone number", "mobile number", SMS and WhatsApp work as before. The "phone" inside "phone number" does not count twice.
- **LE-4 (v4-lessons 4): software that reads web pages was not recognised** (fixed). A verb of reading with an object such as web page, website, URL, link, article, news site, feed, blogs or "other websites" in the same sentence selects web-content. Not counted: the owner's own pages (our, my, the), and what people read themselves ("visitors read articles", "I save links", "a download link"). An address that somebody supplies and the software then fetches selects check-address-at-connect-time with that sign alone. describesWebsite now removes the pages of others before it looks for a website, so "a website where people paste a link and see a preview" keeps its basic lessons and the starter advice.
- **LE-5, command-line part (v4-lessons 5): "forge lessons match --kind" reported something else than a build gets** (fixed). With --kind the command shows both choices: "For the specification" (without a kind, except for a capability, as in the builder) and "For the files, the tests and the review (kind)". When both are equal it prints one list. Without --kind it shows the first choice and says so. It also says that a build makes the second choice from its finished specification. In --json, `matches` keeps its meaning and `specification` is new. The two untrue sentences in the command and in docs/LESSONS.md are corrected. Nine lessons on consent, opting out, addresses and delivery now also fit cli and capability: consent-belongs-to-an-address, an-opt-out-outlives-other-events, opt-out-understands-plain-words, messages-go-to-addresses-of-the-request, stored-is-not-delivered, build-messages-to-the-channel-length, typed-numbers-need-a-country-code, drop-the-trunk-zero, plan-for-the-messaging-window-and-price. Those that were for web only now fit workflow as well.
- **LE-7 (v4-lessons 7): reading a CSV file and a number of places selected lessons about something else** (fixed). CSV, Excel, xlsx and spreadsheet name the topic exports only with a word of handing out in the sentence (export, download, save ... as, send), or when customer data, sign-in or an owner's area is also a topic. "Every customer in a CSV file" counts as reading. A number of places ("at most 12") counts only for lessons that are mainly about forms, so limit-records-from-anonymous-input still reaches the workshop build, and alert and pause lessons no longer arrive because of it.

### The web starter

- **ST-1: the page test fails honest pages** (fixed). A missing id is reported only when every id is known. The check stays silent if a script of the page gives an id worked out at run time ({ id }, variable, template text, loop, spread, setAttribute with a variable), loads a script chosen at run time, or if code in src/ makes a page with the same script or an id worked out at run time. Ids written in src/ and error-* (when showFieldErrors is used) count as existing. { id } sent through api(), fetch or JSON.stringify and destructuring do not silence the check. In addresses, a worked-out part is compared only as a whole segment or at the end, where it matches any rest. Files in public/ and folder pages are compared too. A project's own api() function is left alone. The script reader moved to page-scripts.js to stay under 400 lines.
- **ST-2: db.run silently runs only the first of several statements** (fixed). run, get and all throw 'db.run takes one statement; this SQL has several. Tables belong into migrations.' with the name of the method that was called. Trigger bodies, semicolons in texts and comments, and trailing semicolons are allowed. CONVENTIONS.md states both rules and stays at 106 lines.
- **ST-3: an old row that refers to nothing blocks every later migration** (fixed). foreign_key_check runs before and after the migration. Rows are compared by the value they refer to, so old ones are recognised after a rebuild or rename. Only new ones refuse the migration; old ones are logged with table and count.
- **ST-4: a 500 given on purpose fails the test** (fixed). The router tells the test helper about unexpected errors only, matched to the exact request even when several run at once. reply(500) and HttpError(500) are returned like any other answer. The failure message ends with the way out: quiet: true.
- **ST-5: the printed example hides id mistakes, and requests to other websites are missed** (fixed). The example uses three plain querySelector('#id') lines. fetch() with a fixed address of another website, and @import or url() of another website in .css files, are reported.
- **ST-6: the rebuild recipe drops unique indexes without a word** (fixed). FOUNDATION.md says to create the indexes and triggers again. A migration that loses one of a table that still exists logs a warning naming it and what to do. An explicit DROP INDEX or DROP TRIGGER gives no warning.
- **ST-7: ADMIN_PASSWORD is ignored without a message** (fixed). One line at the start says it is not used, because a password exists already, and how to change the password.
- **ST-8: el() with disabled: '' is not disabled** (fixed). An empty text means true for disabled, checked, selected and hidden, not for value.
- **ST-9: the digest loses its places when the project lies below a folder named lib** (fixed). Only frames inside the real folder of lib/testing.js are dropped, and paths are shown relative to the project.
- **ST-10: CSV, ';-2,3+cmd' stays a formula** (fixed). Inside a cell a signed number is left alone only before a semicolon, tab, line break or the end.
- **ST-11: reading a property that does not exist says nothing useful** (fixed). service, router and db throw a TypeError that names what exists; the service adds that everything else is imported from '../lib/service.js'. Reads by Node.js itself (console.log, inspect, assert), Symbols, then, toJSON, length and the like stay silent.

## The confirmation pass

Before the hand-over six verifiers ran the reproductions of the fourth look once more against the frozen result.
This was not a new hunt: they were asked for fixes that do not hold and for serious regressions only.
Of 53 fixes, 42 hold, 10 hold with a cost that the documents state, and 1 does not hold in one variant.
They named these further points, all of medium severity:

- After a merge, STOP from a WhatsApp account whose number is hidden is confirmed, but updates to that person's number continue
- Messages that correct or withdraw the number count as 'yes': a WhatsApp message goes to the wrong number, and the correction typed afterwards is lost
- The first person's own open request from the chat is handed to the next person who types a number in the same browser
- Without a default country code, which is how the site is delivered, a request with a number typed several times never reaches the waiting list
- The repair loop gives up on a page after one unsuccessful round, although nothing else is failing and five rounds are left

What was changed for them:

- **C-1: STOP from a WhatsApp account without a visible number was confirmed, but updates to the customer's number went on** (fixed). STOP and START act per number only when the number of the sender is known. From an account that shows only a user id, they count for all current numbers of the customer (customers.js recordOptOut and update; engine.js senderOf, optOut, optIn).
- **C-2: messages that correct or withdraw the number counted as yes** (fixed). New file src/chat/agreement.js reads the answer. A yes may be followed only by nothing, a name, an e-mail address, thanks, a confirming phrase, or a separate question or wish. A corrected number leads to a request for the whole number. 'Wait' keeps the question open and is not counted. 'Forget it', 'cancel' and 'stop' end the matter without storing anything.
- **C-3: the first person's own open request was handed to the next person who typed a number in the same browser** (fixed). Addresses are replaced only on requests made in this chat at most one hour ago that had taken them over from an earlier request. Older open ones keep their addresses and get a note. When addresses are replaced, the note names the former name and addresses. createInterest (orders.js) also no longer merges a repeated wish into a request with a different address; it makes a separate request.
- **C-4: a request with a number the site cannot use never reached the team** (fixed). The first unusable digits stay in the chat state (typedNumber) and are blanked when the customer is anonymised. 'I can't use that number' counts as a question. After the second question without a usable answer, or whenever the chat would say 'let's leave it there', the team gets the request with those digits. Repeating the same digits then gets 'Our team has this number and your request.'
- **The repair loop gave up on a page after one unsuccessful round although nothing else was failing** (fixed). A file whose named defects are the same after its rewrite waits only while another failure offers a target. When none does, the rounds that are left go to it again. A round that was undone sets nothing aside. (src/builder/repair.js)
- **Found while running the browser journeys for these fixes: behind a tunnel that accepts the live stream but holds back its events, the chat noticed it only after an answer had been missed, and under load not within the time the journey allows** (fixed). The server greets every live stream with an event at once. A browser whose stream opened and brought nothing for five seconds, not even that greeting, asks for messages instead of waiting for them. (src/http/sse.js, public/js/chat-widget.js)

These last changes have regression tests and passed every suite, but no independent reviewer has looked at them.

## Steps: the new way of building under review

On 26 December AutoForge learned to grow software in short steps: one feature at a time, built in a working copy and
kept only when every check is green (the design: `docs/ARCHITECTURE.md`, section "Steps"). The owner asked for it after
seeing that the demonstration website came from a template and not from the builder. The new code was reviewed the
same way as everything before: six reviewers who had not written it attacked a frozen copy, each finding reproduced
with a script. They found 44: 11 high, 23 medium, 10 low.

### The attempt and the working copy

| # | Severity | Finding |
|---|---|---|
| 1 | high | Retrying an old run erases a feature that a later step had added, and the project is still called verified |
| 2 | high | A run cancelled or stopped during the promotion leaves the step in the project: unrecorded, unlocked, still "verified", and the same step can then not be added |
| 3 | high | A step can be kept with files that no check has seen: what the software writes into its own files during the last test run is promoted |
| 4 | medium | A .DS_Store, a log or an editor's swap file that appears in the project folder during a step throws the finished step away |
| 5 | medium | Code of a step that is not kept can overwrite the real project's data and AutoForge's memory, and nobody is told |
| 6 | low | The working copy of a run that failed and is never retried stays for ever |

Promises they tried to break and could not: 8.

### What is measured in an attempt

| # | Severity | Finding |
|---|---|---|
| 1 | high | A statement whose test checks nothing is kept and verified, although the software does not do what it says |
| 2 | high | An assertion that failed and was caught by the test does not stop the step |
| 3 | medium | The feature module can switch off the assertions of every test, including the locked ones |
| 4 | medium | A module that answers correctly only while tests run is verified |
| 5 | medium | The sql check refuses correct SQL that is built from a list held in a variable |
| 6 | medium | A correct test file without semicolons is refused with a wrong reason, and the step is lost |
| 7 | low | The reach record can be forged by the module it judges |
| 8 | low | The import rule for statement tests can be passed in three ways |

Promises they tried to break and could not: 10.

### The person's step, status and report

| # | Severity | Finding |
|---|---|---|
| 1 | high | "forge retry" of an older run overwrites what later steps added; the project then stays "verified" with a kept feature missing from its record and its test unlocked |
| 2 | high | A dropped wish of the request counts as fulfilled when the new wish merely mentions it, and the project becomes "verified" |
| 3 | high | A password or key from an earlier wish is written in full into README, report and forge.spec.json, and committed, by the next check or step |
| 4 | medium | A wish known to be missing is forgotten when the second comparison gets no answer |
| 5 | medium | A dropped wish is ignored when the model quotes it with another capital letter |
| 6 | medium | A step cancelled between the move into the project and the storing leaves its code in the project, and the same step then fails |
| 7 | medium | After a refusal for failing checks, the advised "forge retry" can never succeed |
| 8 | medium | "forge check" turns a project whose release a person refused into "verified" |

Promises they tried to break and could not: 10.

### API and dashboard

| # | Severity | Finding |
|---|---|---|
| 1 | high | "Try again" on an older cancelled or failed step run erases a feature that was kept in the meantime, and the project still says Verified |
| 2 | medium | "Try again" gets past "one run at a time per project" |
| 3 | medium | After a step was refused because the checks failed, "Try again" repeats the old result for ever, also when the person has repaired the project |
| 4 | medium | "Verified in part" hides on the project page that nobody reviewed the code |
| 5 | medium | The page of a run whose step was not kept says "Done" in green and never states the outcome |
| 6 | medium | The notice on the project page announces a question that was already answered, and says AutoForge works while the run is paused or waiting |
| 7 | low | During a full build in steps the list of phases shows everything as "not started" |

Promises they tried to break and could not: 8.

### The web starter

| # | Severity | Finding |
|---|---|---|
| 1 | high | A kept step can delete everything the site has stored: DROP TABLE and CREATE TABLE anew passes every check |
| 2 | high | All tests pass, then the site in use no longer starts: ADD COLUMN … NOT NULL without DEFAULT |
| 3 | medium | A feature with a route such as '/:code' hides every page, script and style sheet of the site |
| 4 | medium | The secret visitor id can go to strangers and into the log, and no check notices |
| 5 | low | 'Sign out' does nothing when the session has expired, and the owner's data stays on the screen |
| 6 | low | outside() reaches the computer itself and private addresses |
| 7 | low | A key with a line break inside is written to the log in clear text |

Promises they tried to break and could not: 14.

### The browser driver and the browser rule

| # | Severity | Finding |
|---|---|---|
| 1 | medium | One failed browser start makes a good step "not kept", sends the model to repair code that is right, and hides the reason from the person |
| 2 | medium | Without a browser, a request test that skips itself with the fixed reason is accepted, and the step is kept with that statement's request test never run |
| 3 | medium | CSS text-transform breaks every text action: a correct page fails, and waitForTextGone passes while the text is still shown |
| 4 | medium | click with beside can press the button of another entry, and the test then passes |
| 5 | medium | Text in a closed panel, covered text, or text outside the screen counts as seen |
| 6 | low | A test stopped at the time limit leaves the browser's profile folder behind, about 2 MB each time |
| 7 | low | A longer temporary folder makes Chromium leave folders behind, and a long one makes AutoForge say no browser starts |
| 8 | low | forge step and forge check ask the project's own file which browser to use before the delivered files are put back |

Promises they tried to break and could not: 10.

### What was changed

Five engineers fixed the findings on separate files, each by a written decision, and a sixth joined the parts and ran
every suite. Each fix has a test that fails without it and a test of the honest case it must not hurt.

- **L-1 (a,b): attempt 1, status 1, surfaces 1 - retrying an old run erases a feature kept since** (fixed). Growth is written only through changeGrowth (new src/builder/growth-store.js): read what is stored now, apply one change, in one transaction. growth.version goes up with every kept step or settled promotion; versionBy names the run that made it. A run notes the version in step:project (a whole build starts from 0). It is compared on every entry and before every write. When another run has moved it on, the run ends with E_PROJECT_CHANGED and the decided sentence, and changes nothing.
- **L-1 (c): status 7, surfaces 3 - a refusal for red checks is remembered for ever** (fixed). E_NOT_GREEN and E_FOUNDATION are thrown inside the durable step, so only a green check:0 is stored. The command line now advises what can help: retry after a repair, a new step or check when the project has changed, and no retry where it can only end the same way.
- **L-1 (d): surfaces 2 - 'Try again' gets past one run at a time per project** (fixed). engine.retryRun refuses with E_CONFLICT and details.runId while another run on the project is live, inside its transaction. The retry route also refuses for a deleted project.
- **L-2: attempt 2, status 6 - a promotion that is interrupted leaves the step half in** (fixed). New src/builder/steps/promotion.js. The previous content of files that will change is kept in work/kept/<slug>/before, and growth.pending is stored before the first file is moved. After the move and the commit everything is settled in one transaction. Every step, check, strike, retry and `forge steps` (only when no run is live) settles a pending promotion first: completed when the files are in place or the copy is still what was accepted, otherwise put back and recorded as 'interrupted while it was moved in'. The cancel signal no longer reaches into a promotion. A write error puts everything back at once, and the run fails and can be retried.
- **L-3: status 2 - a dropped wish counts as fulfilled when it is only mentioned** (fixed). An unmet entry leaves the list only when a kept step was started for it (input.step.unmet, `forge step <project> --wish <n>`) or when a person strikes it. The run input { strike: { project, unmet, quote? } }, which the new dashboard route creates, is handled too: it strikes the wish and then runs all checks.
- **L-4: status 3 - a password of an earlier wish comes back in README, report and forge.spec.json** (partly fixed). withoutSecrets masks a wish when it arrives: in the command line, in the route (dashboard engineer) and again in the builder, also for a correction. Models only see the masked wish. Growth, specification, README, report and forge.spec.json are cleaned with the values from the request, the wish and everything already stored, so old data is cleaned at the next write. The to-do about the password now survives later checks. Not covered: a value the detector does not recognise ('The password is Bluebird-77-kestrel') is still written and committed, and a secret typed as a comment to a question stays in the stored answer.
- **L-5: status 4, 5 - a known gap is forgotten, or ignored because of a capital letter** (fixed). When a later comparison gets no answer, the earlier unmet list stays and the reason is added. Quotes are matched after collapsing white space and ignoring case; the request's own words are stored.
- **L-6: status 8 - `forge check` turns a refused release into verified** (fixed). summary.releaseRefused { at, comment } is stored. A check and a step with --yes keep the project unverified with that reason; the report, known issues, build output and command line say it. A step with a person present asks for the release again, and a yes clears it.
- **L-7: browser 8 - the project's own file is asked which browser to use** (fixed). In a step and in a check the delivered files of the installed starter are written into a folder of their own and asked there. The project is not touched, because a check must not change it.
- **attempt 3 (A-1): a step was kept with files no check had seen** (fixed). The end of an attempt moved to the new file src/builder/steps/accept.js. Digests are taken before the last run of the checks and compared after it. If a file of the step is no longer what a model wrote, or changes during that run, all checks run again on the new state, at most twice more. If it still changes, the step is not kept and the reason names the file. An ordinary step is not checked twice.
- **attempt 4 (A-2): .DS_Store, a log or a swap file threw a finished step away** (fixed). isLeftover() in workcopy.js covers .DS_Store, Thumbs.db, desktop.ini, *.swp, *.swo, *~, .#*, #*# and also *.log (the reviewer reproduced server.log, and .gitignore leaves it out). Such files are not counted, not copied and never deleted from the project. promote() also filters digests stored by an older run. A plan that wants a file with such a name ends the attempt with that reason.
- **attempt 5 (A-3): code of a step could overwrite real data and AutoForge's memory, and nobody was told** (fixed). New src/builder/steps/outside.js compares the real project (with data/ and the deciding parts of .git), work/kept/<slug>/ and the names in work/ before and after every child process that runs code. A difference ends the attempt as not kept, with one sentence in why and problems. AutoForge's memory is put back from a copy held in the process. Project files that git knows are put back when the history was clean, and the version found is saved under work/put-back/. Everything else is named and left. No second attempt runs by itself. Child processes of the attempt get their own TMPDIR/TEMP/TMP at <copy>.tmp; their working folder is always a copy, and HOME is unchanged.
- **attempt 6 (A-4): working copies stayed for ever** (fixed). At the start of each attempt, copies of runs that ended more than 7 days ago (succeeded, failed, cancelled; measured from the end of the run) are removed, and copies of runs that no longer exist at once. The one number is KEEP_COPIES_MS; it also covers work/put-back/.
- **checks 1 / C-1: a statement whose test checks nothing is kept** (partly fixed). There is a new check `statements` (steps/check-statements.js, steps/check-off.js), made in verifyProject once everything else is green. In copies of the project it runs the step's statement tests (b) with every route of the feature module answering 500 while the service still starts, then (a) on the state before the step. What passes in both is run once more against a service that answers everything with 500. A test that passes there too is a failure that names the statement and has the test file as repair target. An honest statement that was true before fails there, so it stays kept and is told as today. The rule 'no assertion was seen' now works per test instead of per file, which catches empty, commented-out, conditional and click-only bodies. tests-notice uses the same way of switching routes off for feature modules. Two deviations from the decision: 1. The switch is not a hook in lib/features.js. The builder puts a wrapper into its copy, so it also works for projects that were given an older foundation, and nothing in the project can ask whether it is on. features.js and test-hooks.js are untouched. 2. The third state was needed because the decision asks for two opposite things about a test that passes in (a) and (b): refuse it, and tell it as already true. The existing test 'one statement that was true before is only marked' requires the second. Still open: a page test that waits for a text that is always on the page (for example the label 'Name') fails before the step because the page does not exist, so it meets the rule and is kept. It now gives a note, not a failure.
- **checks 2 / C-2: a failed assertion that the test caught does not stop the step** (fixed). The guard counts failed assertions per test, now also assert.ok and assertions with an own Error as message. In mustAssert files a caught failure is a failure with the test file at fault, the test's name, and advice on what to write instead. For all other tests it stays a note.
- **checks 3 / C-3: the feature module can switch the assertions off** (fixed). The guard takes what it needs before project code loads. It compares the functions of node:assert when each test starts and at the end. A difference fails the run, names the function, blames no test, and sends the repair to the feature module. Assertions made in src/ or lib/ no longer count for a test.
- **checks 4 / C-4: a module that answers correctly only while tests run** (fixed). New steps/check-under-test.js. It runs when a file is written (statementGate) and again on disk in `acceptance`. It refuses the names listed in the decision, /proc/self and /environ, and NODE_ENV, process.argv or process.execArgv compared with anything about tests. Comments are left out, but strings are read, because import paths, the header and env['…'] appear only there. There is no switch name to refuse, since C-1 needs none.
- **checks 5 / C-5: the sql check refuses correct SQL built from a list** (fixed). fixedSql judges only a text given directly to db.run/get/all, or a const (or a member of a const object) whose every use goes to the database as it is. The uses in older modules are read as well.
- **checks 6 / C-6: a correct test file without semicolons is refused** (fixed). beginsStatement accepts a line that ends with a regular expression or with a finished template. A test inside a `${…}` is still refused.
- **checks 7 / C-7: three ways past the import rule** (fixed). Every string directly behind `from` or `import` is judged, whatever stands in the braces. eval, Function(…), process.binding and process[…] are refused in statement tests.
- **checks 8 / C-8: the reach record can be forged** (partly fixed). Only files named after a process that ran a test file of this run are kept. They are read right after the run, because the modules are loaded again later and could add to the folder; the new test showed that this happens. Lines about routes the describe file does not list, or without a whole-number status, are ignored.
- **browser 1 / C-9: one failed browser start makes a good step 'not kept'** (partly fixed). runNodeTests repeats the run once when a browser that the builder found does not start. The second time it is a failure of the check 'pages in a browser', placed first, with the text 'the browser could not be started: <what it printed>'. The repair loop ends at once, and the person reads that reason. Still open: before the checks, buildUnits in scratch.js (not my file) runs the page test by itself, and in the integration run it spent 3 build.repair calls on it. See contractRequests.
- **browser 2 / C-10: a request test that skips itself for the missing browser is accepted** (fixed). The reporter gives the file and reason of every skipped test, also of one that ends with an error. Only *.page.test.js files may lack the browser, plus the tests the foundation delivers under test/foundation/. That addition was needed: those tests skip as well, and otherwise no project would pass on a computer without a browser.
- **starter 1 (a step can delete everything stored)** (fixed). New lib/keep-data.js, used by lib/migrations.js. A feature's migration may only CREATE, ADD COLUMN, INSERT and UPDATE. DROP, DELETE, RENAME, INSERT OR REPLACE, PRAGMA, ATTACH, VACUUM and anything else is refused before it runs, with what to write instead. Afterwards the runner compares row counts and columns on the real database, so an indirect loss, for example through a trigger, is undone as well. New foundation tests project-data.test.js and stored-data.js do the measurement for every project.
- **starter 2 (site in use no longer starts after ADD COLUMN NOT NULL)** (fixed). The same rule refuses a NOT NULL column without a DEFAULT and shows the line to write. The measurement also finds cases the words do not show: a non-constant default, a CHECK that old rows break, a clash with a stored row.
- **starter 3 (a route such as /:code hides every page)** (fixed). router.get, post, put, patch and delete refuse any pattern that does not begin with /api/, with the corrected line to write. /healthz is registered through a new router.health. One line in CONVENTIONS.md.
- **starter 4 (secret visitor id can go to strangers and into the log)** (fixed). New lib/visitor-id.js. An answer (JSON, text, bytes, or a header other than Set-Cookie) that contains the id of the asking visitor is not sent: 500, logged with what to do, and a failing request in tests. I went one step further than the decision, because the reviewed case is a stranger reading ANOTHER visitor's id: that is refused too, except in the owner's routes. Only ids this service gave out since its start count, so nobody can block answers by sending a public code as a cookie. The log hides fields named visitor or visitor_id, and the id wherever it stands in a line.
- **starter 5 (Sign out does nothing when the session has expired)** (fixed). public/lib/site.js: a 401 counts as signed out and the page is loaded again. After any other failure the owner is told 'You are still signed in' with the reason; the content stays, because the session may still be valid.
- **starter 6 (outside() reaches the computer itself and private networks)** (fixed). New lib/internet.js on node:https in place of fetch. The name is resolved once, every address is checked in all notations, and the connection goes to the checked address while the certificate is still checked for the name. A refusal is the usual 502 for the visitor; the log says why. Stand-ins are not affected.
- **starter 7 (a key with a line break goes into the log)** (fixed). Header names and values are checked before the stand-in is asked. The message names the header, or only its number when the name is wrong, and never the value.
- **browser 3 (text-transform breaks text actions)** (fixed). Texts are compared as read and as written. 'As written' is the shown text with text-transform switched off, not the raw textContent: textContent would also find hidden text, so waitForText would pass wrongly and waitForTextGone would fail honest pages. page.text() now returns the text as written.
- **browser 4 (beside presses the button of another entry)** (fixed). A button is pressed only when exactly one lies in the smallest part that shows the text, and not in the li, tr, article or repeated div of something else. Otherwise it fails and says how many there were. Unknown options and an object in place of the text are refused.
- **browser 5 (closed, covered or outside text counts as seen)** (fixed). Seen is decided at the drawn points of the element, also after scrolling to it, and the page is put back afterwards. The message says closed, covered by, cut off or outside. waitForText also needs the text itself to be visible inside the container. Actions scroll first.
- **browser 6 (profile folders pile up)** (fixed). Profiles are named bt-<computer>-<process>-…. Each start removes those of this computer whose process is gone, and on Linux ends their browser if it still runs. This also removed an older pause of about 3 seconds that hit roughly 1 in 10 browser endings.
- **browser 7 (long temporary folder)** (fixed). When TMPDIR is too long for Chromium's socket on Linux, the profile goes into /tmp. If that cannot be used either, the message says the path is too long and how to set TMPDIR, not that no browser is installed.
- **surfaces 4 (U-1): "Verified in part" hides that nobody reviewed the code** (fixed). The label keeps its words. Everything it leaves out (not reviewed, N of M source files not reviewed, pages not tried, features missing, wishes not built) stands next to it as "Also: ..." in the project list, on Home and on the run page (projectRemarks in ui/status.js). On the project page there is one notice with a sentence for each (openReasons in ui/views/project.js). A stored known issue is left out of "Known problems" only when the notice or the feature list really says it (otherwise it stays visible).
- **surfaces 5 (U-2): the page of a run whose step was not kept says "Done" in green** (fixed). New ui/run-outcome.js gives the badge and one line for the lists: "Not kept", "Not added" (the person said no), "1 of 2 steps kept", "Problems found" (red check). The run page has "What came of it" with "Kept: <title>" and its statements and tests, or "Not kept: <title>" with the reason and the folder of the attempt, which is hidden when a later attempt took its place. A check run has "What the checks found".
- **surfaces 6 (U-3): the notice announces an answered question and says AutoForge works while it is paused or waiting** (fixed). GET /api/projects/:id now returns `questions` of the run that works on the project, so the page knows for certain what was asked and answered. workText names the waiting question, and has its own sentence for working, paused, waiting for its turn, waiting for model capacity (with the time it asks again), production hours (with the time) and being cancelled. The notice also follows changes of the production hours.
- **surfaces 7 (U-4): during a build in steps every phase shows "not started"** (fixed). A build in steps has its own phases: understand, specify, lay the foundation, build the features, write the report. The current one reads "Build the features: 2 of 3, Opening hours"; the line below says what is being done for it. During repair, whose message names no feature, the feature comes from summary.growth.
- **U-5: build or strike a wish that was not built; a refused retry offers a new step** (partly fixed). Buttons "Build this" and "Not needed" (with a confirmation), POST /steps with unmet, and POST /steps/strike. The server refuses with 409 when the list has changed since the page showed it (optional `quote`). A retry that is refused, by the server or later by the builder, shows the sentence, "Start the step again as a new one" and a link to the other run. NOT working yet: striking. The builder does not handle input.strike, so such a run fails today with 'A build needs a "request"' and the wish stays on the list.
- **Extra: a password typed into a wish was stored in the run by this route** (fixed). The builder now expects whoever creates a run to mask passwords first, so /steps and /steps/strike pass the wish and the title through withoutSecrets.

### The confirmation pass

Six verifiers then ran the reproductions once more against a frozen copy of the fixed code.
Of 44 fixes, 25 hold, 8 hold with a cost that the documents state, 11 do not hold.

Not holding:

- starter 1: a kept step can delete everything stored (DROP and CREATE anew in a migration): The reported form is gone. kept.test.mjs through the real step engine: step 2 'not kept', 3 requests before and 3 after the restart, project unchanged. mig.mjs case A is refused too. DROP after a trigger, WITH … DELETE, REPLACE INTO and a loss through a trigger are all refused. Honest cases work: ADD COLUMN with DEFAULT keeps 3 entries with 266 tests passing, 0 failing; DISTINCT copy, full-text ta
- starter 2: all tests pass, then the site in use does not start (ADD COLUMN NOT NULL without DEFAULT): The reported statement is refused (mig.mjs case B: 6 tests fail) and the honest 'NOT NULL DEFAULT' passes and keeps its 3 entries (case C). The same outcome is still reachable with other ordinary migrations. Through the step engine (kept-unique.test.mjs) a step that copies e-mails into a table with UNIQUE was 'kept' with no failures, notes or problems, and the site then printed 'Could not start: …
- status 2 (high): a dropped wish counts as fulfilled when it is only mentioned: The reported form is gone: in both e2 cases (wish in free words, cut or corrected) the project stays "Verified in part" with the wish listed. The defect is still there on the new route, `--wish <n>` / "Build this" (input step.unmet). If the wish is cut in two, corrected away, or cut from 6 to 4 statements, the entry is removed and the project is "verified" (n1, n2; see serious 1). Honest case trie
- status 3 (high): a password of an earlier wish is written into README, report and forge.spec.json: For random-looking values it holds: e3 and e5 find the value in no file after kept, check, not kept and the next step, and the to-do stays. For a password a person would choose it does not. "password: Candle!2024shop" is in forge.spec.json at once, and also in FORGE_REPORT.md after a later step. The reviewer's own "The password is Bluebird-77-kestrel" (e2) is still in both files and in git HEAD. T
- status 5 (medium): a dropped wish is ignored when the model quotes it with another capital letter: The capital-letter case is fixed (e2: unverified, wish listed in the request's words). Near variants still lose the wish and give "verified": a straight apostrophe where the request has a typographic one, and a full stop added at the end of the quote (n1). The reviewer's fix had asked for apostrophes and quotes to be made equal. See serious 2.
- attempt 1: retrying an old run erases a feature kept since: The reported defect is gone. 1-retry against snap-s4: the retried run A ends with E_PROJECT_CHANGED, F1 and F2 stay with both locks, and after Orders was deleted by hand forge check says unverified. Honest cases still work: a run that failed outside its step goes on after a retry and is kept, and a run cancelled in the promotion goes on. A near variant remains (e1.test.mjs, e5.test.mjs): retrying 
- attempt 2: an interrupted promotion leaves the step half in: The reported forms are gone. 2-cancel and 9-heal: the promotion completes, F2 is recorded and locked, and the check says 2 of 2. Unwritable test folder as an ordinary user (10b.mjs): bare promote() still leaves files, but the builder's putBack restores everything; through the pipeline a write error (EISDIR) left the project unchanged. Real SIGKILL with a database on disk (k.mjs), right after the f
- attempt 4: .DS_Store, a log or a swap file throws a finished step away: The reported names are fixed. 4-foreign: .DS_Store, server.log, .index.html.swp, Thumbs.db, .env and data/shop.db are all kept, and .swo too. A person's changed or new source file is still refused. Near variants still throw a green step away (e2.test.mjs): .idea/workspace.xml, .vscode/settings.json, .~lock.index.html#, ._index.html, .index.html.swx, 4913, npm-debug.log.1. See serious 4.
- checks 1: a statement whose test checks nothing is kept and verified: Fixed forms: the reviewer's a-empty (5 bodies) and the emptied-repair case in e-honest all end 'not kept'. Page tests that only click, or open a browser and no page, are refused. Honest forms stay green: subtests, helper functions in the test file, throw, Promise.all, a wait inside a subtest, and an already-true statement. Still open: the reviewer's own page case, waiting for the always-present te
- checks 2: a failed assertion that the test caught does not stop the step: The reviewer's tryCatch case ends 'not kept', and so does a caught assert.equal after an asserted setup. Two near variants pass. A failed page.waitForText that is caught is kept and verified through the whole engine with real Chromium. A failed plain assert(x) that is caught is green in verifyProject. DECISIONS.md says without exception that 'An assertion that failed and was caught fails a stateme
- checks 8: the reach record can be forged by the module: The reviewer's form is refused twice: TEST_RECORD and /proc/self in acceptance, and the record file is ignored by reach. Near variant: a module that writes `../record/<process.pid>-0123456789ab.jsonl` makes the always-throwing DELETE route pass, and verifyProject is green with no note. No refused name is needed. In a real attempt the folder is always the working copy's path plus '.record' (copyPla

Further points they named:

- (medium) When a run is cancelled or waits after its step was moved in, the project says plain "Verified" although nobody reviewed the new code, and the run page says only "Cancelled"
- (high) A step is kept and the site in use no longer starts: a migration that breaks only with several or incomplete rows
- (high) A kept step can still empty a table when the statement stands in routes() and not in a migration
- (medium) Any visitor can take a public list offline for everybody by posting his own cookie id
- (high) A wish of the request started with --wish or "Build this" leaves the list although it was cut off or corrected away, and the project becomes "verified"
- (medium) A dropped wish is still ignored when the model's quote differs by an apostrophe or a closing full stop
- (medium) A password that a person would choose is still stored, written into report and forge.spec.json, and committed
- (medium) A process killed while a file is written into the project leaves a temporary file there, and the finished step is thrown away
- (high) Retrying a run whose step is already kept calls a project 'verified' that a newer check found red
- (medium) `forge check` between a failed run and its retry throws the finished step away and blames 'somebody' for AutoForge's own report
- (medium) A person's edit made while tests run is taken out of the project, against 'overwrite nothing'
- (medium) The list of leftovers misses AutoForge's own temporary files and the folders of common editors, so finished steps are still thrown away
- (high) A page wait that failed and was caught by the test is kept and verified
- (high) A page test that waits for a text that is always there is still kept and verified
- (high) A request test whose real check never runs, or is a caught plain assert, is kept with no note
- (medium) When one statement test never ends, the tests after it count as 'depends on the step' although they never ran
- (high) waitForTextGone and waitForHidden pass when the entry is only covered, so a step whose Delete never works is kept with all checks green
- (medium) click with beside refuses the right button inside the very entry that shows the text, and says it is in another entry

What was changed for them:

- **R-1 (attempt serious 1; verdict attempt 1): a stale check result becomes the project's status** (fixed). A remembered check result counts only if it was measured in this entry of the run and the project's files are still the ones that were checked (`measuring` in pipeline.js). Otherwise all checks run again under the key `check:entry-<n>`, and the outcome is stored under an entry key as well. This covers retry, resume, an answer to a question, a failed check run that is retried, and a hand edit made while a later feature is being built. At its end a run compares `lastRunId`. If another run has stored the status since, it returns what is stored (`outdated: true`) and changes nothing. Moving a step in sets `lastRunId` in the same transaction. Two exceptions, both written in DECISIONS.md: a check that is entered again starts from what is stored at that moment, and a run whose own release question is still open may still ask it, after all checks.
- **R-2 (status serious 1; verdict status 2): a wish that was cut or corrected leaves the list** (fixed). The entry leaves only when the wish came back as one feature, no statement was cut, and the person did not correct it (`whyWishStays`). Otherwise it stays, and its reason gets 'A step for it was kept: F4 ...; if that covers it, take it off the list'. The question lists the statements that were cut and says that the wish stays. The command line names the wish and prints the exact `forge steps <project> --strike n`. The same holds when a later run finishes the promotion (`pending.stays`).
- **R-3 (status serious 2; verdict status 5): a quote with another apostrophe or a full stop is ignored** (fixed). `passageIn` treats the forms of apostrophes, quotation marks and dashes as one each, ignores case and white space, and strips punctuation at both ends. The request's own words are stored. A quote that still does not match is stored in `growth.uncompared` (at most 5, 200 characters each). It blocks nothing, and the report lists it under the wishes as 'could not be compared with the request'. `forge steps` shows it too.
- **R-4 (status serious 3; verdict status 3): a password that a person would choose is stored** (fixed). New file src/builder/typed-secrets.js, called from `withoutSecrets`. The value directly after password, passwort, pass, pwd, secret, key or token (and plurals, passphrase, passcode, kennwort) and ':', '=' or 'is' is masked completely, unless it is on a fixed list of ordinary English and German words. It also covers 'password for the mail server is ...', MAIL_PASSWORD=, smtpPassword, a value in quotes directly after the word, and German 'ist/lautet'. These masks show only the length, because four letters of a short password would be half of it. The remaining limit is stated in the help of `forge step` and in DECISIONS.md. capabilities/secret-scan is unchanged.
- **R-5 (surfaces serious 1): plain 'Verified' for a step whose review, pages or release are open** (fixed). New file src/builder/standing.js. The transaction that settles a step (`settleInProject`, also used by `settlePending`) now also sets status, not reviewed, pages not tried, partial, known issues and check result. An open release question is stored as `summary.releaseOpen` with status 'unverified'; no check removes it, and its own run or the next step without --yes asks it. README and FORGE_REPORT.md cannot be part of a transaction, so right after it they get a line saying they are older than the step. For cancelled, failed and waiting runs the command line names the steps that are in the project and what is open.
- **R-6 (attempt serious 2): forge check between a failed run and its retry threw the finished step away because of AutoForge's own report** (fixed). promote() in src/builder/steps/workcopy.js no longer counts FORGE_REPORT.md, README.md and forge.spec.json at the project's root (isWrittenByForge: WRITTEN_BY_FORGE from scratch.js plus README.md). They are left out of the comparison before and after the move, and are neither moved nor deleted. The end of the run writes them anew.
- **R-7 (attempt serious 3): a person's edit made while tests run was taken out of the project** (fixed). src/builder/steps/outside.js puts a project file back only when its content is non-empty and occurs only in the working copy, or when it is a new file that the working copy has too. Edits, deletions, emptied files, copies of other project files and everything in data/ stay and are named, with the git diff and git checkout commands. No command is given when the history lacks the earlier version, when the history itself was changed, or when a file name is unsafe to paste. What was found is kept in work/put-back without a time limit. AutoForge's own memory is still always restored.
- **R-8a (attempt serious 4a, status serious 4): a kill while a file is being written left .forge-<hex>.tmp and the finished step was dropped** (fixed). src/core/fsx.js has isUnfinishedFile and removeUnfinishedFiles. promote() removes files of exactly that name in the target folders before it compares, so finishPromotion completes the step. isProjectFile leaves such files out, so they are not listed, copied or downloaded either.
- **R-8b (attempt serious 4b, and the 'does not hold' of attempt 4): editor folders and other leftovers threw a green step away** (fixed). isLeftover also covers .idea/, .vscode/, ._*, .~lock.*# and *.sw? (except .swf and .swc). General rule in promote(): a new file that is in neither the opened nor the accepted state and lies outside src/, public/, test/ and lib/ stops nothing and stays. PROJECT_GITIGNORE names the same leftovers. The project's root files have no list of their own: I reasoned that a green step already knows the stack's root files, so they are compared anyway.
- **R-9 (checks serious 1 and 3; verdicts 1 and 2): a failure that is caught, or a check that never runs, still gets a statement test kept** (fixed). New src/builder/steps/check-structure.js, called by statementTestProblems, so it runs when the file is written and again in `acceptance`. From every assertion and every wait or action on a page it follows the brackets out to the test or to a helper function of the file, then follows the calls of that helper. Refused as decided: catch clauses and .catch(); checks behind if/else, ? :, &&, ||, ??, switch; checks in functions that are only passed on or stored; plain assert(x). Variants I added: a second function of .then(), Promise.allSettled/any/race, return inside finally, process.on(), checks inside while, a return/continue/break before a check, assertions inside assert.throws, an assertion or page function used under another name, helpers with checks that are never called. Each refusal has its line number and says what to write instead. The page and request prompts say the same in one rule.
- **R-10 (checks serious 2; verdict 1): a page test that waits for a text that is always there, or a request test that looks at nothing, is kept** (fixed). check-statements.js is rewritten around the two states. Hollow: every route of the step's module answers 200 {} to anybody. Owner routes answer without the sign-in, otherwise a 401 test would pass there. Per-route limits are off. No scripts: the step's own page scripts are empty files. A request test must fail in hollow, a page test in one of the two. Otherwise the step is not kept: the failure names the statement and the state, and the test file is the repair target. The switch stays in check-off.js, outside the project, so it works for projects with an older foundation. lib/features.js and lib/test-hooks.js did not need a change. Two additions: server files that the step changed are put back to their state before the step in hollow (if the service does not start that way, the routes of the changed feature modules are hollow too). And page.errors is empty in hollow, because a page that complains about {} does not show that the test looks at the statement.
- **checks serious 4: tests behind one that never ends count as 'depends on the step'** (fixed). runNodeTests now also returns `failed` and `overdue`, so a test that failed is told apart from one without a result. Tests without a result are run once more, each in a file of its own. If there is still no result, the failure is 'not measured whether its test depends on this step', and the step is not kept. The test that hangs counts as failed there, because the same test ends with the finished step under the same 20-second limit. If the browser stops starting during this check, that is reported as a fault of the computer and no test is blamed.
- **R-10: a step that registers no route and has no page script** (fixed). The check does not apply, and both its output and a note say how many tests were not measured in this way. The same holds for one kind of test: the request tests of a step that has page scripts but no route.
- **R-11 (checks 8, near variant): the record of reached routes can be forged from the working copy** (fixed). Each run of the tests gets a folder with a random UUID as its name in the builder's temporary folder. It is read right after the run and deleted. The result is written to the attempt's record folder at the end of verifyProject, and whatever project code put there is removed. The guard also takes TEST_RECORD away in test files that do not load lib/testing.js: a test of functions would otherwise have left the name to the module.
- **R-12 (starter serious 1; near variants of starter 1 and 2): a kept step breaks on, or takes away, what the site has stored** (partly fixed). Rule: new lib/keep-rules.js, called by the migration runner. In a feature's migration it refuses a UNIQUE index on a table of an earlier feature, and any trigger that refuses, changes or deletes rows of such a table, each with a sentence that says what to write instead. Which tables are 'earlier' comes from the migration texts, so an empty site and a used one are judged alike. DROP after a trigger, WITH ... DELETE, REPLACE INTO and loss through a trigger stay refused. Measurement: stored-data.js fills every earlier table with two rows that are alike as far as its UNIQUE rules allow, and one with everything optional left empty. If a CHECK asks for one of several columns, each is left empty once. Values come from CHECK lists and common forms such as dates, times and phone numbers. The migrations must then succeed, no row or column may be gone, and the tables must still take the same kind of rows. Partly, because a table that is used by a migration but could not be filled is now a line 'NOTE: ...' in the test report. The builder has to show it as a note of the step (see contractRequests).
- **R-13 (starter serious 2): a DELETE in routes() empties a table at every start** (fixed). From createService until the server listens, db.run, get, all and tx refuse DROP, ALTER, DELETE, REPLACE, INSERT OR REPLACE, and an UPDATE without WHERE or with one that is always true. I added new triggers and UNIQUE indexes, because routes() would otherwise be a way around R-12. The message says to do it inside a request and to leave out expired rows when reading. The project-data test then starts the service once with all features on a filled database, asks /healthz and compares again, so a delete put off with setTimeout is found too. lib/features.js was not touched.
- **R-14 (starter serious 3): a visitor posts the own cookie id and takes a public list offline for everybody** (fixed). Before a handler runs, the router looks for the sender's id and every id given out since the start. It looks in the body (values, keys, nested and raw), query, address (raw and decoded), headers and other cookies, also inside longer words. A hit is answered with 400 and a neutral message. The log names the cause once per route, without the id. The rule for answers is unchanged.
- **R-15 (browser serious 1): waitForTextGone and waitForHidden pass when the entry is only covered** (fixed). Both waits pass only when the element or text was removed, or has display none, the hidden attribute or visibility hidden, or is in a closed <details>. An element without any text and without size also counts as gone, because an emptied message is an honest case and the builder's prompt promises it. Everything else fails with, for example, 'it is still in the page, covered by <div id="note">', and points to isVisible. isVisible and waitForVisible keep their meaning.
- **R-16 (browser serious 2): click with beside refuses the right button inside the entry that shows the text** (fixed). New lib/browser-beside.js, sent into the page together with browser-in-page.js. Parts of one li, tr, article or other repeated element belong together, whatever their form, ids or number of lines. It is refused when two fit equally closely, or when the only one is in another entry. When nothing smaller than the whole page holds both, nothing is pressed. I kept three refusals that go beyond the wording, to avoid pressing the wrong button: an li inside an li (or an article inside an article) is an entry of its own; in an article that stands alone, parts sharing a class are treated as a list; headings of the same level in one element are separate entries.

### The second confirmation

Three verifiers ran everything once more against a frozen copy after the second fix round, with near variants of their own.
Of 29 points, 12 hold, 7 hold with a cost that the documents state, and 10 do not hold in a near variant.

Not holding:

- R-1, near variant: 'a run during which the project was changed by hand checks everything again before it stores a status': m4.test.mjs: a hand edit after the step's files were compared and before the end of the run is taken as checked. The run stores 'verified' without a new check, and the next check says unverified. See serious 2.
- R-9 (first pass, checks serious 3): a request test whose real check never runs, or is a caught plain assert: The reported forms are gone: the conditional assertion after a setup is 'not kept' on the whole engine, and caught assert(x), a timer callback and a test without an awaited helper are not green. Near variant: an assertion inside a loop over a list that is empty. The gate allows it, it never runs, and the step is state 'kept' with verify.ok true (eng.test.mjs, 'loop over the empty list'). With the 
- R-10 (first pass, checks serious 2): a page test that waits for a text that is always there: The reviewer's own case (label 'Name' written in the HTML) is now refused by `statements`, and names both states. Near variant: the always-there text is set by the page script when the page loads. Whole engine with the real web starter and Chromium: state 'kept', verify.ok true, although F1.2 is false on the page (web.test.mjs). Also green in verifyProject: a form whose labels are built by the scr
- R-10: a request test must fail when the step's routes answer 200 {}: Holds for assert.equal(1, 1), assert.ok(answer.json), a status under 500 alone, and the emptied repair (e-honest). Does not hold when the test fails in the hollow state for another reason: a setup assertion of 201, 'status is 400 or 201', 'status is not 200', the type of an id, or a TypeError from reading a field of {} before asserting only status 200. All green for false statements in verifyProje
- R-10: a module that notices the hollow state: n2.test.mjs: a module that tests import.meta.url for 'switched' and then replaces assert.ok or JSON.parse makes every test fail in the hollow copy, so a test with only assert.ok(answer.json) counts as depending on the step. verifyProject green; without the trick the same test is refused. The file header of check-off.js says nothing in the project can ask whether it is on. It needs a module written
- R-10: honest statements in a step that has routes: Green: refusal with 400 and its text, 404 of an unknown order, page text 'Please fill in this field'. Refused: a statement that the new page is in the navigation, tested on the new page and by clicking the link from the start page. The navigation comes from `pages` of the step's module, not from fixed text, so the documented exception does not cover it. See serious 4. A 'nothing is sent' test on a
- R-12 (starter 2, starter serious 1): after a kept step the site in use does not start, because the migration breaks on stored rows: The reported forms are caught: kept-unique.test.mjs now gives 'not kept', and a UNIQUE index, NULL into NOT NULL and a non-constant default are all refused. A near variant gets through the step engine (kept-distinct.test.mjs): SELECT DISTINCT email, name, created_at into a table with UNIQUE(email) gives 'step 2: kept failures [] notes [] problems []', then 'DOES NOT START … UNIQUE constraint faile
- R-13 (starter serious 2): deleting or rebuilding while the service starts: The reported form is gone: kept-start.test.mjs gives not kept, 3 requests after the restart. start3.mjs: DELETE through run, all … RETURNING and WITH, UPDATE without WHERE, and DELETE in setImmediate are all red. Honest cases are green: seed with DO NOTHING, clean-up inside a request, hourly timer. But an INSERT … ON CONFLICT DO UPDATE in routes() puts stored values back at every start and is kept
- R-16 (browser 4, browser serious 2): click with beside within one entry: honest.test.js: all 7 layouts of the first pass press the right button. near.test.js: 17 of 20 wrong presses refused, the other three were known. But DECISIONS.md promises 'the button of another entry is never pressed', and mine.test.js presses Bob's button for beside 'Ann' in three layouts that snap-s4 refused. See serious 4.
- Change after the fix round: the page helper ignores capital letters: The honest case works: 'no dates are open' finds 'No dates are open'. But 'Saved' and 'Deleted' are now found in 'could not be saved' and 'could not be deleted'. A full step with a Delete that never works is kept on snap-s5 (saved5.mjs) and not kept on snap-s4 (saved4.mjs). See serious 2.

Serious points they reproduced:

- (high) forge check erases what a person wrote into README.md, without a word and without a copy
- (medium) A hand edit made while a kept step is committed and stored counts as checked: the run stores 'verified' for a project that fails
- (high) A check in a loop over an empty list never runs, and the step is kept and verified
- (high) A request test that fails in the hollow state for a reason of its own is accepted for a false statement
- (high) A page test that waits for a text the page script always shows is kept and verified
- (medium) An honest statement that the new page is in the navigation cannot be kept in a step that has routes
- (high) A step is kept and the site in use no longer starts: a copy with DISTINCT over several columns into a UNIQUE column
- (high) Without regard to capital letters, a failure message counts as the success message, so a step whose Delete never works is kept
- (high) A kept step resets what the owner entered at every restart: INSERT … ON CONFLICT DO UPDATE in routes()
- (medium) click with beside presses the button of another entry when the entries are parts of a list item, a table cell or an article

What was changed for them (third fix round; these changes were not verified again by an independent reviewer):

- **T-8: a hand edit made while a kept step is committed and stored counts as checked** (fixed). After a promotion the checked state is the digests that the attempt accepted. The engine announces them before it moves the first file; the folder is never read for them afterwards. Before a status is stored, the folder is compared with them: once when the end of the run begins, and once more as the last thing before the database write, after learning, the report and the commit. Any changed or missing file that was part of the checked state, or a new file in src/, public/, test/ or lib/, leads to a new check. AutoForge's own files and leftovers do not count. If somebody keeps changing the project, the run checks at most 3 times more, then stores "unverified" with a known issue that names the file. Honest cases: an undisturbed step runs only check:0, and a new note of the person outside the code folders costs no second check. The verifiers' m4 script, cut to 6 windows: before the change, all 4 edits that landed before the run ended were not caught by the end of the step, except one the old code did catch, so 3 were stored as "verified" for a failing project. After it, all 4 that landed before the end were checked again and stored "unverified". The 2 edits made after the end stay "verified" until the next check. Cost: Someone who saves a code file during the last moments of a run waits for one more full check, at most 3. Someone who changes a file that existed at the start of the step, such as docs/plan.md, also costs a check although no check may read it; the promotion already treats it that way.
- **T-9: a kept feature can need something that only a missing step gives, and the report did not say so** (fixed in part). For every kept feature, the routes other than GET that its own modules add with router.post/put/patch/delete or router.admin are compared with public/. A route counts as called when its path up to the first parameter stands in a text of a script or in an HTML page (plain forms work on this starter), or when a page asked for it in the recorded tests. All others give one sentence per feature in the lead's wording, and nothing in the status depends on it. It stands under "Known issues" in FORGE_REPORT.md, in the project's known problems (command line and dashboard, also after a whole build), and as a note of the step that was just kept. It disappears with the next check once a page calls the route. A project without a folder public/ gets no note. Routes of the foundation are never listed, because only modules of features are read. False notes seen: 0 on the example application, 0 on steps-evidence2 (all its routes are called), 0 on steps-evidence3, which gets exactly the one true note about POST /api/admin/workshop-dates. steps-evidence1 gets none either. Cost: A route meant for another program, such as a webhook, is listed although nothing is wrong, and "used by the tests only" is then too strong. An address put together from pieces gives a false note when no page test used it. Missed: a route whose path a page uses with another method (GET /api/x called, POST /api/x not), routes whose path is not written directly in the call that adds them, and every GET. The note is not in the interim state that is stored when a step comes in; if that run is cancelled, it appears with the next check.
- **T-5: a kept copy with SELECT DISTINCT stops the site in use** (fixed). I extended the measurement and added no static rule, because a rule 'INSERT … SELECT into UNIQUE needs ON CONFLICT' would also refuse the honest GROUP BY and one-column DISTINCT copies. Each table of an earlier feature now also gets these rows: for every column (also those with a DEFAULT) two rows that have only this value in common and two that differ only in it, one row with the first row's texts in capital letters, and one row for each value a CHECK lists. ON CONFLICT DO NOTHING, GROUP BY the unique column, DISTINCT over that one column and lower(email) stay green. A UNIQUE failure now names the column and says what to write. The rules live only in the starter (lib/keep-data.js, lib/keep-rules.js, lib/migrations.js, test/foundation/stored-data.js); I found none in src/builder that had to change. Cost: The rows are invented within the rules of the table. A migration that relies on something only the earlier feature's code guarantees (one name per e-mail, only small letters, a status list that is no CHECK) is refused although it might never fail on that site. The way out is one clause in the SQL.
- **T-6: a kept step resets what the owner entered at every restart** (fixed in part). While the service starts, db refuses DO UPDATE and says to write ON CONFLICT DO NOTHING so that what the owner has entered stays. The start on a filled database now compares every stored row before and after: new rows are fine; a changed value is a problem that names table, column, old and new value; a missing row names the table. A seed with DO NOTHING stays green, and DO UPDATE inside a request works. Still open: an UPDATE at the start that aims at a row only the code knows by its key (WHERE key = 'hours'), because the invented rows have other keys; and what runs later than right after the start. Cost: Every change of a stored row at the start is refused in the measurement, also an honest one such as UPDATE … WHERE place IS NULL that fills a new column, or a counter of starts. It belongs into a migration, and the message says so.
- **T-7: click with beside presses the button of another entry** (fixed in part). Parts that look alike (same tag, a class in common or the same class text), each with a text of its own, are entries of their own when a text such as a heading stands before them in the same li, article or repeated element, or when they stand in one table cell. All layouts of the report are refused, also with the parts in a wrapper. Entries that hold nothing before their alike parts (li or article with p and p) are pressed as before, and all existing cases are green. The message names the entry that has no such button and what to do. Still pressed for the wrong entry, because the page gives nothing to measure: alike parts in an li without any heading; parts with different classes (div.done, div.open); an option 'Ann' in Bob's select; bare span entries separated by br. Cost: An honest entry with a heading or badge first and then two alike parts, the second with text and the button (<li><h3>Haircut</h3><p>Ann</p><p>Monday <button></p></li>), is refused for 'Ann'. Its heading still works as beside, or the button can stand directly in the li.
- **Comparison of texts in lib/browser-in-page.js** (fixed). I found two cases where today's rule let a wrong test pass. Another first letter now counts only when the word ends there ('Open' is not in 'opening failed'), and a colon begins no sentence ('Booked' is not in 'Not possible: booked by somebody else'). For actions, the text of a button and beside now prefer whole words when an element has them: 'Go' does not press 'Google', and 'Jo' does not mean 'Joan'. 'no dates are open' still finds 'No dates are open.', and a part of a word written exactly is still enough for waitForText. Cost: A test that waits for 'No dates' does not find 'Note: no dates are open', and 'thank' does not find 'Thanks'. Both also failed before today's change to the text rule.
- **T-1** (fixed). When all else is green, the statement tests of the running step run once more on the finished step in a copy and are watched. Every assertion and every wait on a page that is written there must have run at least once. Otherwise the step fails with file, line, the line of the loop around it, and the way out. The guard (test-guard.js) notes every place that calls an assertion; files the builder puts around the two test helpers of the copy note the page waits. The same rule closes the conditions the gate does not see: `for (; cond;)` with break, a named block with break, and a default value. Checks in finally, in a helper, in a subtest, in a hook and in loops with entries stay green. `assert.fail()` is exempt, because it must not run in an honest test. `t.assert.ok()` is now refused in the gate (write assert.ok): Node.js has a function of its own for it that nobody can count. Cost: One more run of the step's statement tests. Only the running step's tests are judged. A locked test of an earlier step whose check stops running because a later step empties a list is not found: no model may change it, so failing it would block the project without a way out. Page actions (click, fill) that never ran are not judged, only waits and assertions.
- **T-2** (fixed in part). New state 'last hollow' for request tests. The watched run counts, for each test, its requests to the routes that the step's feature modules register. A second run answers all of them for real, except that from the last one on they get 200 {}. A test that still passes is refused, and the failure names that request. The same request repeated in a row counts as one, so a test that polls is measured rightly. With one request it is the hollow state, so nothing extra runs. With no request to the step's routes it is not measured this way. Any failure counts as proof, also a TypeError in the test's own code: reading a field of {} shows that the test reads the answer, and honest checks such as list.find(…) fail in exactly that way. Reported cases closed: a set-up with 201 followed by 'status < 500', and '400 or 200' as the last request. Cost: The last request of a statement test to the step's routes must be the one whose answer it checks. A status-only request at the end (for `reach`) now has to come earlier; I changed the fixture of build-steps-web.test.js for that, and the text of `reach` says it. 'Is gone' as the last check must compare the list, not only that a text is missing. STILL OPEN: a weak check of an EARLIER answer with the set-up behind it (the reviewer's engine case 'either 400 or 200 with setup' asks the bad request first and is still kept); 'status is 400 or 201', 'status is not 200' and 'typeof id' as the only check, because the empty answer is a 200 and they fail there; and a test that asserts only status 200 but reads a field on the way.
- **T-3** (fixed). DEVIATION from the decision: a page test is refused when EVERY wait after its last action (click, fill, select, check) was already true before that action, not when only the last wait was. I first built the decided rule. It refused an honest test that a free model wrote in the second real build (it saves, waits for 'saved successfully', opens the page again and ends with a wait for a text that was there before). The refined rule leaves that test alone and still refuses the reported cases. It also refuses a real test from that build which waits for the name of a date that the select field shows anyway. How it is measured: the watched run learns the last action and the waits behind it. A second run tries each of those waits once, right before that action, with the page helper's own rules for what a person can see (new export holdsNow in lib/browser-page.js). This covers waitForText, waitForTextGone, waitForVisible and waitForHidden. A test that only opens and reads is not touched, and neither is a page that was opened after the action. Cost: One more run of the page tests that act. A test that does the same thing twice and waits for the same message, still on the page, is refused; so is one whose only wait after the action is for something that was there, even if an assertion behind it is good. A test with one good wait and then a useless one is accepted: this is what the deviation leaves open. In projects with an older foundation (no holdsNow) nothing is measured, and no note says so.
- **T-4** (fixed). Third state for page tests that passed in both others: the step's feature module has no `pages` and no `widgets`. A page test that fails there depends on the step. The navigation test on the new page and the one that clicks the link from the start page are both kept now; a test that passes in all three is still refused, and the reason names all three. The state only speaks for a test that passed in another state, so a step with nothing but fixed pages stays 'not measured' as before. Cost: A page test that only opens a page and waits for the navigation entry now counts as depending on the step, whatever its statement says. Only the new module's entries are taken away, not those that the step adds to a changed module of an earlier step.
- **Observations: honest tests without a way out, and conditions the gate does not see** (fixed). A function given to a helper of the same file is accepted when the helper calls that parameter; the call inside the helper is followed like every other one, so a conditional call is still refused. An assertion in a method or function of a named object (`const checks = { async refuses(site) { … } }`) is accepted when the test calls checks.refuses(…); one that nobody calls is refused. The three unseen conditions are closed by the measured rule of T-1 and got no exceptions in the gate. Cost: None known. Not followed and still refused: a callback given to a destructured or spread parameter, methods called through `this`, and methods taken out of their object.

## Found by building for real

These defects were found by letting free models build things through AutoForge, not by reading code. The later ones
come from five builds of the same small website on the new web starter, written almost entirely by the weakest free
model, because the better one had used up its daily allowance. Each build ended honestly as "not verified"; each showed
one more thing that a written rule had not prevented and that a check now measures.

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
- **A page that cannot work passed every check** (first build on the web starter, written almost entirely by the
  weakest free model because the better one was overloaded). The conventions say that code and styles inside the HTML
  are blocked by the site's security policy; the model put both inside `public/index.html` anyway and used `innerHTML`
  for an error text. The page stays at "Loading workshops..." in a browser, and its link to the owner's page leads to
  a page that does not exist. The build was honestly "not verified" for another reason (two wrong tests), but nothing
  checked the pages. The same build was given the lesson about encoding foreign text and did not follow it.
  Decided: what a rule says must be measured. The starter gets a test of the project's own pages (no code or styles
  inside the HTML, no innerHTML in page scripts, every file and link a page names exists and answers), the plan must
  contain a script file and a style file for the main page, and the conventions show a page with its script.
- **The repairing model never saw why the server failed** (second build on the web starter, written entirely by the
  weakest free model, because the better one had used up its 20 free requests of the day). The pages now followed the
  rules, and the new page test passed. Two of the project's own tests failed with "500 !== 200". The cause stood in the
  program's error output ("no such table: sign_ups": two modules spelled a table differently), but AutoForge gave the
  model only the failed comparison, so six repair rounds changed code blindly and four were undone.
  Decided: a failure is shown with its cause. The starter's test helper reports what the service logged when it answers
  with a server error, and the builder passes the error output of a failing test run to the model that repairs.
  The same build showed what a weak model gets wrong between files written in separate calls: the page's script looked
  for elements and called addresses that the page and the server name differently (`#workshop_date_id` against
  `workshopDateId`, `/api/workshops` against `/api/workshop-dates`). Decided: the starter's page test also checks that
  every element a script looks up exists in its page and that every address a script calls is a route of the service.
- **Repairs aimed at the wrong files, and tests of what the foundation already guarantees** (third build, weak model
  again). The new page checks named the exact mismatches ("public/main.js:4: no element has the id ..."), but the
  repair rounds rewrote two server files, because the builder did not take the file named in the failure as its
  target. And the lessons given before the stack was chosen put sign-in limits and CSRF into the specification, so
  the model wrote its own, wrong tests for things the foundation tests itself. Decided: the repair step takes the
  files that a failure names; lessons that a starter implements are marked as done by it when the specification is
  written, and the conventions say that a project tests its own routes only.
- **One failure that could not be solved in its file kept every other failure waiting** (fourth build). The repair
  rounds now went to the file the page check named, six times, and never to the server file whose own test failed.
  The page's address did not exist because the model had registered the owner's routes under `/admin`, and the
  message listed only routes under `/api/`. Decided: a named file that shows the same defects after its rewrite is set
  aside so that the other failures follow; the starter's router refuses an owner's route outside `/api/admin/` with
  the line to write instead; the message lists every route.
- **The first build that ended "verified" was not fully working** (sixth build, same request, weak model, after all
  of the above). Every check passed, 196 tests. Used in a browser, the public page worked: dates, sign-ups, the limit
  per visitor. But the owner's CSV export answered with a server error on every call, and the owner's page kept
  showing the sign-in form after a successful sign-in. The project's only own test had been rewritten after an
  independent decision and called the project's functions, never a route. Decided: the starter calls every route of a
  project once, as a visitor or as the owner, and fails on an error of the route's own with its cause; on that project
  it reports "GET /api/admin/export ... rows.map is not a function ... src/app.js:77". What stays open is said in the
  README: for software written from nothing, AutoForge checks what can be measured without a browser. Whether a page
  behaves rightly when a person uses it is not checked, and a weak model gets exactly that wrong.
- **The business website written from scratch in one pass is not verified** (26 December, the baseline before staged
  builds). The request of the demonstration, given to the from-scratch path on the web starter, with the free models
  that answered (mostly Gemini flash-lite, 21 calls of a mid-size one): 59 model calls, about 20 minutes, 4 source
  files and 4 pages. Result, reported honestly: "NOT verified", 195 tests passed, 6 failed (three of its own feature
  tests, the page checks for missing files and unknown addresses). Six repair rounds did not raise the score. One plan
  for everything and one repair loop over everything is too much for these models. Decided: larger software is built
  in short steps, one feature at a time, each checked before the next.
- **On Node 24 one test of the web starter used all the memory of the machine** (found by the engineer who added the
  browser checks; it killed other programs here). A failed comparison prints both sides in full. The service object
  listed its server, and from the server the print reached, through the timers, everything else that was running.
  Every project built on the starter carried that test. Decided: `service.server` works as before but is left out of
  what a service lists and prints, and a test measures that a service, router and database printed in full stay
  under 20,000 characters. The whole starter suite now passes on Node 22 and on Node 24.
- **The first real build in steps built nothing** (26 December, 35 seconds). Before the first step the foundation is
  checked alone, and its smoke check asked for the main page, which only the first feature brings: "the tested
  foundation of this project does not pass its own checks". Every scripted test had passed: none ran a whole build
  in steps on the real starter. Decided: until the stack's required files exist, the running service is only asked
  whether it runs; a test on the real starter holds both sides.
- **A run that waited for model capacity could not be hurried** (same build, first step). Every free Gemini model
  in the chain had used up its day; four others still answered and were added to the chain, but the run went on
  waiting for the next morning, and "resume --wait" did not ask again. Decided: resuming with --wait asks a run that
  waits for model capacity again at once; a timer or the production hours are not touched.
- **The first build in steps with free models: 1 of 3 features kept, and that one works** (26 December, about one
  hour including a pause for model capacity, 79 model calls, almost all by Gemini "lite" models). The sign-up site
  of the earlier six builds, now built in steps. Step 1 (the owner sets the workshop dates, the public page shows
  them) was kept at the first attempt, after one repair round and two corrections of its page test by an independent
  model; used in a browser it does what its two statements say: the owner signs in, the form appears, three dates are
  saved, the public page lists them, a stranger gets 401. Step 2 (visitors sign up) failed both attempts: its page
  test never made the dates exist that it then wanted to click; it was left out and the project stayed as it was.
  Step 3 needs step 2 and was not tried. Reported, truthfully: "Verified in part (1 of 3 features)", with the reason
  for each missing feature and the command that tries them again. Lines in the project written by models: 391; lines
  of the delivered foundation: 9,588. What it shows about the design: nothing half-built reached the project, and the
  report can be believed. What it shows about the models: a later step must first create what an earlier step
  manages, and the weak model did not know which fields the earlier routes take. Decided: the map names, for every
  route, the fields it takes as well as the fields it answers with.
- **The second real build in steps, with stronger free models first: again 1 feature kept, and it works** (26
  December, about 100 minutes, 107 model calls; plans and reviews by gemini-3.5-flash while its 20 requests of the
  day lasted). Four features were specified. Step 1 (main page and the owner's workshop dates, four statements) was
  refused at the first attempt by the independent review ("the test does not verify 'without redirecting'") and kept
  at the second; used in a browser it does what its statements say. Step 2 (the sign-up) changed the wording of a
  message from "no dates are currently open" to "No dates are currently open"; the locked test of step 1 waits for
  the first, six repair rounds did not restore it, and the step was left out. Steps 3 and 4 need step 2. Reported
  truthfully: "Verified in part (1 of 4 features)", 273 tests. Three things it showed: (1) a text that differs only
  by a capital letter is the same text to a person, and the page helper should read it so; (2) an older gate counted
  assertions in a page test and refused honest page tests that only wait for what a person sees, three times, so a
  test that an independent model had found wrong could not be written again; (3) the kept main page shows a sign-up
  form that does nothing yet, because the model wrote it one step early: every statement of step 1 holds, and still
  the page offers more than was checked. The first two are fixed below; the third is a limit, said in the README.
- **Two fixes from the second real build in steps.** The page helper accepts another first letter where a text
  begins (see below for the first, too wide answer).
  And the builder's older gate that counts the assertions of a test file counts, in a test of pages, every wait for
  what a person must see that somebody waits for; a wait in a comment or one that nobody waits for counts for nothing.
- **The third real build in steps, on the final code: 1 of 2 features kept, and what it shows.** The same request,
  89 model calls, 35 minutes, mostly the weakest model (the stronger ones had used their requests of the day). This
  time the plan had two larger features. Step 1, the public sign-up page, failed its first attempt, was kept at the
  second and was then used in a browser: an empty form and a bad contact are answered with a message, eight visitors
  signed up for one date, the ninth found that date disabled with "0 places left", and no page error occurred. Step 2,
  the owner's page with the list and the CSV file, failed both attempts and was left out; the project stayed as it was
  and the report says "Verified in part (1 of 2 features)". **And the limit it shows:** the kept page offers no date
  until the owner has made one, and the only way to make one is a request to an owner's route, because the owner's page
  is the step that is missing. The tests of step 1 make their dates that way, so every statement holds, and a person
  could still not use this site. A step is checked against its statements, not against whether the project is useful
  without the steps that follow. The report names what is missing; it does not say that the kept part needs it.
- **The first answer to the capital letter was too wide, and the review caught it.** Comparing texts without regard to
  capital letters made "Deleted" match "The note could not be deleted.", so a step whose Delete never works was kept
  (second confirmation, reproduced in a real browser). The rule is now: the words as written, and only the first
  letter may differ, only where the words begin the text or a sentence.
- **A check wrote over a person's README.** `forge check` wrote AutoForge's own README over what a person had put
  there, without a word (second confirmation). AutoForge now recognises its own README by a line with the digest of
  its text, leaves every other README alone, and says so in the report.

## What this record shows

- 275 findings, every one reproduced with a script against the real code: 203 in four rounds, a review of the
  learning features and a confirmation pass, for everything that existed on 25 December; then, for the step engine
  that was written on 26 December, 44 in its review, 18 more when its fixes were verified, and 10 more when those
  fixes were verified.
- For the earlier code the weight of the findings fell from round to round: the first round found 37, many of them
  serious; the fourth found one serious finding among 46. The step engine is one day old. Its serious findings fell
  from 11 to 8 to 7, which is slowly: most are near variants of one question, whether a test can pass without checking
  what its statement says, and that question can be measured ever more closely and cannot be closed. The fixes of
  the last 10 points passed every suite, and no independent reviewer has looked at them. Another round would again
  find something.
- From the second round on, most findings were rules that protected against one thing and hurt honest people on the
  other side. Everything since was made under four principles: a guess never blocks or acts; every limit has two
  sides, each with a number and a test; code that is checked does not decide its own result; one simple rule that
  can be measured beats special cases.
- Reading code did not find what building did. Every one of the "Found by building for real" entries above passed
  all reviews and all tests before a real model ran into it. The first real build in steps built nothing at all,
  although more than two thousand tests were green. And one fix of this record's last day, made in a hurry after a
  real build, was itself wrong and was caught by the next review.
- What the real builds say about the goal: with the free models that could be reached, the steps kept every project
  in a state that passed, reported truthfully what was missing, and produced one working feature of a small website
  in each of three builds. They did not produce the whole website.
