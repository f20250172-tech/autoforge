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

## What this record shows

- 203 findings in four rounds, a review of the learning features and a confirmation pass, every one reproduced with a
  script against the real code. The first round found 37, many of them serious; the fourth found one serious finding
  among 46; the confirmation pass found five of medium severity.
- The number of findings did not fall from round to round, but their weight did. From the second round on, most
  findings were rules that protected against one thing and hurt honest people on the other side. The third round was
  therefore made under four principles, which the later rounds were checked against: a guess never blocks or acts;
  every limit has two sides, each with a number and a test; only the person concerned or the owner changes that
  person's data; one simple rule that can be measured beats special cases.
- Reading code did not find what building did. Every one of the "Found by building for real" entries above passed
  all reviews and all tests before a real model ran into it.
- The software is not free of defects, and this record is the evidence for saying so plainly. A further round would
  again find something. What it would find, judging by the trend, are edges of medium and low weight in the chat's
  understanding of free text, in limits under attack and in how weak models are guided.
