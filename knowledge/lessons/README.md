# Lessons

A lesson is a short note about a mistake that was really made, or nearly made, in earlier software. AutoForge gives the
lessons that fit a build to the models that write its specification, write its files and review it, so that the same
mistake is not made again. The lessons here are the built-in ones: 75 files in 4 folders.

A lesson says four things: what went wrong, the rule that prevents it, who is hurt when the rule is applied too
strictly, and how to test both. The third part matters as much as the second: in the review these lessons come from, many first
fixes hurt somebody honest.

## Format

One Markdown file per lesson: `<area>/<id>.md`. The file name is the id. The folder is only for readers; the id must be
unique in the whole collection. A file that breaks a rule is skipped at start with a warning that names the problem.

```markdown
---
id: recheck-password-before-session
title: Check again that the password is still valid at the moment the session is created
applies: [auth, sessions]
kinds: [web]
severity: medium
source: review 2026-12-25, site-security 6; fix site-identity 6
---
## Mistake
A website read the password hash, ran the slow check and then created the session. When the owner changed the password during that check, the change signed out all other sessions first, and the login with the old password opened a new one afterwards. Somebody who knew the old password kept full access for up to 12 hours. Two overlapping password changes had the same flaw.

## Rule
- After a slow check, read the stored state again in the same transaction that writes the result. Refuse if it has changed.
- Apply this to login, password change, reset links and every other step where time passes between check and action.
- Change the password and end the other sessions in one transaction.
- Test the overlap with parallel calls, not only one after the other.

## Counter-case
The owner who changes the password stays signed in on the device used for the change. A login refused for this reason gets the ordinary "sign in again" answer and works at once with the new password.

## Check
- Given a login with the old password in progress, when the password changes before it ends, then no session is created.
- Given two overlapping password changes, when both finish, then only one has succeeded.
- Given a normal password change, when it ends, then the own session works and all others are closed.
```

| Part | Rule |
| --- | --- |
| `id` | Lower-case words joined by hyphens, at most 60 characters |
| `title` | The insight, not the incident, at most 120 characters |
| `applies` | One to six tags from the list below |
| `kinds` | One or more of `web`, `cli`, `capability`, `workflow`, `any`. `any` fits every kind of software |
| `severity` | `high`, `medium` or `low`: how bad it is for the people using the software when the lesson is ignored |
| `source` | Where it was learned, in a few words |
| `## Mistake` | Two to four sentences with one concrete example, no project names |
| `## Rule` | One to six bullets, at most 240 characters each: what to do |
| `## Counter-case` | At most 500 characters: which honest person an over-strict rule hurts, and what must keep working |
| `## Check` | One to six bullets, at most 240 characters each: "Given ..., when ..., then ...". Include the attack or fault and the honest case |

A whole file has at most 1,900 characters. Characters that nobody can see (zero-width characters, direction marks,
hidden Unicode tags, control characters) are refused in every part, and the message names the part. Write a tag such as
"script tag" in words: in prompts, text that looks like a tag is changed.

## Tags

Tags decide which builds see a lesson. Ask "to which build would I hand this?" and choose the topics that a request for
such software would name, not every topic the lesson touches. A lesson about what an export must leave out does not
belong to every tool that touches files.

- **The first tag is the main one.** A build gets the lesson when its request is about this topic. Without it, the
  request has to share at least three words with the lesson, two of them with its title.
- **Broad topics need a second sign.** `customer-data`, `orders`, `forms`, `chat`, `privacy`, `messaging`,
  `rate-limits`, `admin`, `http`, `ui`, `files` and `web-content` are part of almost any software. With one of them in
  the first place, the request must also name another tag of the lesson by another word, name three of its tags or all
  of them, or share two further words with it. Any other main topic is enough by itself.
- **Topics of tools** (`testing`, `verification`, `model-routing`, `capabilities`, `workflows`) are found only when the
  request is about such a tool: a test runner, a plug-in system, a job queue. A shop "with tests" is no test runner.

| Tag | What it covers | Lessons |
| --- | --- | --- |
| `customer-data` | Records about people: customers, orders, bookings, contact details | 16 |
| `orders` | Shops: orders, payment, delivery and codes to follow them | 3 |
| `forms` | Public forms and what strangers type into them | 13 |
| `chat` | Website chats, assistants and conversations in a messenger | 15 |
| `notifications` | Confirmations, status updates, reminders and alerts to the owner | 13 |
| `messaging` | Sending and receiving messages on any chat or text service, queues included | 14 |
| `whatsapp` | Lessons that apply to WhatsApp and services with similar rules | 14 |
| `email` | Sending e-mail | 9 |
| `phone-numbers` | Reading, completing, storing and comparing phone numbers | 3 |
| `auth` | Sign-in, passwords and proof of who is asking | 6 |
| `sessions` | Cookies, session ids and signing out | 5 |
| `rate-limits` | Limits, ceilings, allowances and what happens when they are reached | 8 |
| `privacy` | Consent, personal data and who may see it | 5 |
| `deletion` | Deleting people, projects or files, and reporting it honestly | 4 |
| `exports` | Data handed to a person as a file, such as CSV or JSON | 2 |
| `admin` | The owner's area and the decisions made there | 5 |
| `webhooks` | Incoming calls from other services | 2 |
| `http` | Web requests, in either direction, and live connections | 9 |
| `files` | Reading, changing, protecting and packing files | 4 |
| `secrets` | Keys, tokens, passwords and where they can leak | 8 |
| `uploads` | Files that visitors or users send in | 0 |
| `search` | Search functions inside the software | 0 |
| `ui` | Pages, page scripts and what the screen tells people | 3 |
| `testing` | How tests are written and run | 11 |
| `verification` | How it is decided that software is finished and correct | 12 |
| `model-output` | Text or code written by a model, and text given to a model | 12 |
| `model-routing` | Choosing between models, errors of providers, allowances | 4 |
| `scheduling` | Work at set times, pauses, retries and resuming | 6 |
| `capabilities` | Plug-ins and tools that are installed or called by an agent | 4 |
| `workflows` | Automatic sequences of steps | 4 |
| `web-content` | Text fetched from web pages | 3 |
| `dependencies` | Packages and parts from somebody else | 3 |
| `deployment` | Putting software into use: hosting, packaging, updates | 4 |
| `cli` | Command-line tools | 0 |

## How to add a lesson

1. Search the index below. If a lesson teaches the same thing, improve that one instead.
2. Make sure it is one insight. If the title needs "and" to join two ideas, write two lessons.
3. Write the general rule and keep one concrete example. Skip anything that only concerned one line of code.
4. Copy the tags of the lessons most like it, and name the source.
5. Name somebody honest in the counter-case. If nobody comes to mind, look at the first fix again: whom did it lock out?
6. Save the file and check that it is accepted. From the folder of AutoForge:

   ```sh
   node bin/forge.js lessons match "a booking site with SMS reminders" --kind web
   ```

   A built-in lesson (a file in this folder) is read at the next start; the command lists it when it matches and
   names the file and every problem when it does not parse. A lesson of your own that should not live in this folder
   is added with `node bin/forge.js lessons add <file.md>`; it is checked the same way and used at once.
7. Add its row to the index, and correct the numbers on this page.

## Index

### building

How software is built, tested and checked, by models and by tools (21 lessons).

| Id | Title | Tags | Severity |
| --- | --- | --- | --- |
| [a-promised-protection-must-run](building/a-promised-protection-must-run.md) | A protection exists only if the running program calls it, not because a document or a module promises it | verification, testing | high |
| [a-test-must-be-able-to-fail](building/a-test-must-be-able-to-fail.md) | A passing test counts only if it would fail when the feature is broken | testing, verification, model-output | high |
| [a-waiting-question-blocks-only-itself](building/a-waiting-question-blocks-only-itself.md) | One job that waits for a person must not hold up the rest of the queue | workflows, scheduling, notifications | medium |
| [checked-code-must-not-decide-its-result](building/checked-code-must-not-decide-its-result.md) | Code under test must not be able to write, shorten or end its own check | testing, verification | high |
| [checks-must-survive-other-content](building/checks-must-survive-other-content.md) | Tests of a template must check behaviour, not the sample content it came with | testing, verification | high |
| [cut-off-output-is-not-complete](building/cut-off-output-is-not-complete.md) | Generated text is complete only when it proves its end | model-output, verification | medium |
| [exit-code-zero-proves-nothing](building/exit-code-zero-proves-nothing.md) | An exit code of 0 does not show that any test ran, so count the tests | testing, verification | high |
| [hours-gate-every-step](building/hours-gate-every-step.md) | Working hours must stop running work too, not only the start of new work | workflows, scheduling | medium |
| [listed-models-may-be-gone](building/listed-models-may-be-gone.md) | A model in the provider's list may be retired, so test it and rest it when it says so | model-routing | medium |
| [live-view-needs-a-polling-fallback](building/live-view-needs-a-polling-fallback.md) | A live view must keep working where the network does not carry event streams | http, chat | medium |
| [never-fit-code-to-a-wrong-test](building/never-fit-code-to-a-wrong-test.md) | A model will bend the code to satisfy a wrong test, so a doubted test needs its own decision | testing, verification, model-output | high |
| [oversize-prompt-goes-to-the-next-model](building/oversize-prompt-goes-to-the-next-model.md) | A refusal for size is about this one prompt, so try the next model and do not fail the job | model-routing | medium |
| [page-scripts-share-one-scope](building/page-scripts-share-one-scope.md) | Classic page scripts share one scope, so two files with the same constant break each other | ui | medium |
| [plan-for-the-daily-allowance](building/plan-for-the-daily-allowance.md) | A free allowance runs out in the middle of the work, so count requests and read the stated wait | model-routing, scheduling | medium |
| [retry-must-ask-again-resume-must-not](building/retry-must-ask-again-resume-must-not.md) | A retry needs new answers and a resumed run needs its old ones, rejected ones included | model-routing, scheduling | high |
| [safe-point-before-every-change](building/safe-point-before-every-change.md) | Store the undo point in its own step before changing files that work | files | high |
| [test-a-part-when-its-imports-exist](building/test-a-part-when-its-imports-exist.md) | Test a part once the files it needs exist, and do not blame it for missing ones | testing, verification | low |
| [test-on-the-oldest-promised-version](building/test-on-the-oldest-promised-version.md) | A promised minimum version is only true when all tests were run on exactly that version | deployment, dependencies, testing | high |
| [tests-must-call-what-users-call](building/tests-must-call-what-users-call.md) | Test a service through the addresses its users call, not only through its functions | testing, verification, http, ui, model-output | high |
| [text-heuristics-are-hints](building/text-heuristics-are-hints.md) | Crude text rules may ask for another try but must not give the final verdict | verification, testing, model-output | high |
| [verified-allows-no-open-problem](building/verified-allows-no-open-problem.md) | A verified status must cover the whole plan and never stand beside an open serious finding | verification, testing, model-output | high |

### customers

Customer records, identity, privacy, sign-in (16 lessons).

| Id | Title | Tags | Severity |
| --- | --- | --- | --- |
| [chat-stays-with-its-owner](customers/chat-stays-with-its-owner.md) | Naming another person in a chat must not move the chat to that person | chat, customer-data, privacy | medium |
| [consent-belongs-to-an-address](customers/consent-belongs-to-an-address.md) | Consent belongs to the address it was given for, not to the customer | customer-data, forms, messaging, whatsapp, email, privacy | high |
| [contact-details-are-claims](customers/contact-details-are-claims.md) | Contact details typed by a visitor are claims, not proof of who they are | customer-data, forms, chat | high |
| [deletion-covers-former-details](customers/deletion-covers-former-details.md) | Deleting a person must also find their earlier and additional details | customer-data, deletion | medium |
| [deletion-must-not-blank-ordinary-words](customers/deletion-must-not-blank-ordinary-words.md) | A name typed by a stranger is free text, so do not erase it blindly in other records | customer-data, deletion | high |
| [exports-without-session-values](customers/exports-without-session-values.md) | Exports must not contain values that open a session or a chat | exports, sessions, secrets | high |
| [forms-must-not-reveal-known-customers](customers/forms-must-not-reveal-known-customers.md) | A public form must not show whether an address belongs to a known customer | forms, auth, customer-data | medium |
| [limit-records-from-anonymous-input](customers/limit-records-from-anonymous-input.md) | Limit how many records anonymous input can create, not only how many messages it sends | forms, customer-data, chat, rate-limits | medium |
| [login-limits-need-both-sides](customers/login-limits-need-both-sides.md) | A login limit must neither lock out the owner nor allow unlimited guessing | auth, rate-limits, admin, sessions | high |
| [messages-go-to-addresses-of-the-request](customers/messages-go-to-addresses-of-the-request.md) | Send messages about a request only to the addresses that came with that request | customer-data, notifications, messaging | high |
| [names-belong-to-the-request](customers/names-belong-to-the-request.md) | Keep the typed name with the request; never answer with the name on file | customer-data, forms | medium |
| [privacy-requests-cover-duplicates](customers/privacy-requests-cover-duplicates.md) | Export and deletion must point out other records of the same person | customer-data, deletion | medium |
| [recheck-password-before-session](customers/recheck-password-before-session.md) | Check again that the password is still valid at the moment the session is created | auth, sessions | medium |
| [records-prepared-by-strangers](customers/records-prepared-by-strangers.md) | A stranger may have created the customer record before the real customer arrives | customer-data, admin, orders | high |
| [separate-records-need-a-merge](customers/separate-records-need-a-merge.md) | If unproved details create separate records, give the owner a way to merge them | customer-data, admin | high |
| [tracking-code-proves-one-order](customers/tracking-code-proves-one-order.md) | Knowing a tracking code gives access to that one order, not to the customer | orders, customer-data, notifications, messaging, whatsapp | high |

### messaging

Chat, WhatsApp, e-mail, alerts and phone numbers (19 lessons).

| Id | Title | Tags | Severity |
| --- | --- | --- | --- |
| [a-chat-user-may-have-no-phone-number](messaging/a-chat-user-may-have-no-phone-number.md) | The sender of a chat message may have no visible phone number, so use the user id as identity | whatsapp, chat | medium |
| [a-stopped-assistant-hands-over](messaging/a-stopped-assistant-hands-over.md) | When a limit stops the assistant, a person must take over and the stop must end | chat, model-output, messaging, whatsapp | high |
| [alert-limits-bundle-never-drop](messaging/alert-limits-bundle-never-drop.md) | A limit on alerts must bundle what it holds back, never drop it | notifications, rate-limits | high |
| [an-opt-out-outlives-other-events](messaging/an-opt-out-outlives-other-events.md) | An opt-out ends only by the person's own word, never as a side effect | messaging, whatsapp, email, customer-data, privacy | high |
| [automatic-replies-need-a-ceiling](messaging/automatic-replies-need-a-ceiling.md) | An automatic reply needs a ceiling per person and must notice that it is talking to a machine | chat, model-output, messaging, whatsapp | high |
| [build-messages-to-the-channel-length](messaging/build-messages-to-the-channel-length.md) | Ask the channel how much text it carries now, before building the message | messaging, whatsapp, notifications, chat | medium |
| [digits-are-not-always-a-phone-number](messaging/digits-are-not-always-a-phone-number.md) | Digits in a sentence need context before they count as a phone number | chat, phone-numbers, customer-data | medium |
| [drop-the-trunk-zero](messaging/drop-the-trunk-zero.md) | A zero kept after the country code makes a number that cannot exist | phone-numbers, forms | medium |
| [every-path-shares-the-limit](messaging/every-path-shares-the-limit.md) | A limit belongs to the action, not to the form, so every other path to the action must count too | forms, chat, rate-limits | high |
| [no-stranger-text-in-business-messages](messaging/no-stranger-text-in-business-messages.md) | Text typed by a stranger must not travel in messages sent in the business's name | forms, email, whatsapp, messaging, notifications | high |
| [opt-out-understands-plain-words](messaging/opt-out-understands-plain-words.md) | A request to stop comes in many wordings, and some sentences with "stop" are not one | messaging, whatsapp, email, chat, privacy | high |
| [pauses-survive-clock-changes](messaging/pauses-survive-clock-changes.md) | A stored pause must end even when the clock of the computer is changed | rate-limits, scheduling, notifications | low |
| [plan-for-the-messaging-window-and-price](messaging/plan-for-the-messaging-window-and-price.md) | Whether a WhatsApp business message may be sent depends on time, permission and money: specify all three | whatsapp, messaging, notifications | high |
| [queue-order-only-within-one-topic](messaging/queue-order-only-within-one-topic.md) | Keep queued messages in order within one topic, and let independent messages pass | messaging, notifications, email, whatsapp | medium |
| [replaced-messages-keep-their-note](messaging/replaced-messages-keep-their-note.md) | A queued message may be replaced only if nothing in it is lost | orders, notifications, messaging, email | medium |
| [separate-budgets-by-importance](messaging/separate-budgets-by-importance.md) | Give important events their own allowance so that cheap events cannot use it up | forms, notifications, chat, rate-limits | high |
| [shared-ceilings-can-be-used-up](messaging/shared-ceilings-can-be-used-up.md) | A ceiling that one stranger can use up denies the service to everybody else | forms, email, messaging, whatsapp, notifications, rate-limits | high |
| [stored-is-not-delivered](messaging/stored-is-not-delivered.md) | Report only what really happened, because stored, accepted and delivered are different things | notifications, messaging, whatsapp, email, chat | high |
| [typed-numbers-need-a-country-code](messaging/typed-numbers-need-a-country-code.md) | A phone number typed without a country code must be completed or refused, never guessed | phone-numbers, forms, whatsapp, customer-data | high |

### security

Attacks, secrets, files, installation (19 lessons).

| Id | Title | Tags | Severity |
| --- | --- | --- | --- |
| [archives-leave-secrets-behind](security/archives-leave-secrets-behind.md) | One rule decides which files leave a project: no databases or secrets, but all the source | deployment, secrets, files | high |
| [check-address-at-connect-time](security/check-address-at-connect-time.md) | Checking an address and then connecting to it are two lookups | web-content, http | medium |
| [cookies-reach-every-port](security/cookies-reach-every-port.md) | A cookie goes to every port of a host, so a long-lived secret must never be the cookie | sessions, auth, secrets | medium |
| [csrf-check-on-every-changing-route](security/csrf-check-on-every-changing-route.md) | Check the request's origin and token centrally for every route that changes something | auth, sessions, admin, http, forms | high |
| [custom-header-values-are-keys](security/custom-header-values-are-keys.md) | A value in a "custom header" setting is a key until proven otherwise | secrets, http, admin | medium |
| [deletion-says-what-really-happened](security/deletion-says-what-really-happened.md) | A deletion reports what really happened to the files | files, deletion | medium |
| [encode-for-the-place-of-output](security/encode-for-the-place-of-output.md) | Encode foreign text for the exact place where it is written | ui, forms, chat, exports, email | high |
| [foreign-patterns-can-freeze](security/foreign-patterns-can-freeze.md) | One regular expression from a model can freeze a single-threaded program | capabilities, model-output | medium |
| [hidden-page-text-reaches-models](security/hidden-page-text-reaches-models.md) | A model reads page text that no visitor can see | web-content, model-output | medium |
| [limit-live-connections-per-address](security/limit-live-connections-per-address.md) | Count open connections per network address, because a cookie or conversation can be renewed at will | http, chat, rate-limits | low |
| [private-files-get-private-modes](security/private-files-get-private-modes.md) | Data folders, databases, logs and tokens need private file modes from the first write | secrets, files, deployment | medium |
| [rollback-returns-to-what-was-active](security/rollback-returns-to-what-was-active.md) | A rollback goes back to what was in use, not to the next lower version number | capabilities, deployment | low |
| [same-name-is-not-same-origin](security/same-name-is-not-same-origin.md) | Installing under an existing name must not replace something from another origin | capabilities, dependencies | high |
| [scan-for-secrets-before-shipping](security/scan-for-secrets-before-shipping.md) | Scan software for secrets before it is handed over, and test the scan on real keys and on look-alikes | verification, secrets, model-output | high |
| [self-starting-things-start-off](security/self-starting-things-start-off.md) | Things that start by themselves stay off until a person switches them on | workflows, scheduling, webhooks, capabilities | medium |
| [servers-echo-secrets](security/servers-echo-secrets.md) | Servers repeat what they were sent, so clean foreign text where it enters | secrets, http, privacy | high |
| [stricter-client-breaks-honest-answers](security/stricter-client-breaks-honest-answers.md) | Replacing the HTTP client means inheriting every odd answer the old one forgave | http, dependencies | medium |
| [web-text-is-data-even-from-store](security/web-text-is-data-even-from-store.md) | Text from the web stays untrusted data, also when it arrives later from your own store | web-content, model-output | high |
| [webhooks-need-a-proven-sender](security/webhooks-need-a-proven-sender.md) | A webhook is a public door: prove the sender of every event with a secret, checked on the raw body | webhooks, http, secrets, auth, workflows | high |
