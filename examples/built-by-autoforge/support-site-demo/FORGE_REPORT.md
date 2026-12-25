# Build report: Willow & Wick

**Verified** — every check listed below ran and passed.

- Built: 2026-12-25 23:02 UTC
- Mode: customised from the tested blueprint `support-site@1.0.0`
- Model calls: 1 successful, 3 failed and retried elsewhere, about 5,238 tokens
- Models that wrote this project: gemini/gemini-flash-lite-latest (1)

## Request

> A website for "Willow & Wick", a small studio that makes scented candles and gift boxes. Every visitor is greeted by a customer-support chat that answers questions and can hand over to a person. The owner gets a WhatsApp notification for every new visitor, chat, enquiry and order, and customers get replies and progress updates on WhatsApp. Customers can follow the progress of their order on the website, and a customer database keeps every visitor, conversation, enquiry and order.

## Checks

| Check | Result | Time |
|---|---|---|
| tests | passed | 35.8 s |
| smoke | passed | 0.9 s |
| secrets | passed | 0.1 s |

Tests: 920 passed, 0 failed.

## What you still need to do

- [ ] Fill in `business.email` in `site.config.json` if it applies (it was not in the request, so it is empty).
- [ ] Fill in `business.phone` in `site.config.json` if it applies (it was not in the request, so it is empty).
- [ ] Fill in `business.address` in `site.config.json` if it applies (it was not in the request, so it is empty).
- [ ] Fill in `business.whatsappNumber` in `site.config.json` if it applies (it was not in the request, so it is empty).
- [ ] Fill in `business.hours` in `site.config.json` if it applies (it was not in the request, so it is empty).
- [ ] Fill in `legal.privacyContact` in `site.config.json` if it applies (it was not in the request, so it is empty).
- [ ] Read `README.md`.
- [ ] Read `docs/WHATSAPP.md`.
- [ ] Read `docs/DEPLOY.md`.
- [ ] Read `docs/ADMIN.md`.

## How to run

```bash
cd "<projects>/candle-demo"
node server.js
```

Then open http://localhost:8080 (set `PORT` to change the port).

## Lessons from earlier projects

The template "Small-business website with support chat, WhatsApp and order tracking" was built with these lessons:

- `chat-stays-with-its-owner` — Naming another person in a chat must not move the chat to that person
- `consent-belongs-to-an-address` — Consent belongs to the address it was given for, not to the customer
- `contact-details-are-claims` — Contact details typed by a visitor are claims, not proof of who they are
- `deletion-covers-former-details` — Deleting a person must also find their earlier and additional details
- `deletion-must-not-blank-ordinary-words` — A name typed by a stranger is free text, so do not erase it blindly in other records
- `exports-without-session-values` — Exports must not contain values that open a session or a chat
- `limit-records-from-anonymous-input` — Limit how many records anonymous input can create, not only how many messages it sends
- `login-limits-need-both-sides` — A login limit must neither lock out the owner nor allow unlimited guessing
- `messages-go-to-addresses-of-the-request` — Send messages about a request only to the addresses that came with that request
- `names-belong-to-the-request` — Keep the typed name with the request; never answer with the name on file
- `privacy-requests-cover-duplicates` — Export and deletion must point out other records of the same person
- `recheck-password-before-session` — Check again that the password is still valid at the moment the session is created
- `records-prepared-by-strangers` — A stranger may have created the customer record before the real customer arrives
- `separate-records-need-a-merge` — If unproved details create separate records, give the owner a way to merge them
- `tracking-code-proves-one-order` — Knowing a tracking code gives access to that one order, not to the customer
- `a-chat-user-may-have-no-phone-number` — The sender of a chat message may have no visible phone number, so use the user id as identity
- `a-stopped-assistant-hands-over` — When a limit stops the assistant, a person must take over and the stop must end
- `alert-limits-bundle-never-drop` — A limit on alerts must bundle what it holds back, never drop it
- `an-opt-out-outlives-other-events` — An opt-out ends only by the person's own word, never as a side effect
- `automatic-replies-need-a-ceiling` — An automatic reply needs a ceiling per person and must notice that it is talking to a machine
- `build-messages-to-the-channel-length` — Ask the channel how much text it carries now, before building the message
- `digits-are-not-always-a-phone-number` — Digits in a sentence need context before they count as a phone number
- `drop-the-trunk-zero` — A zero kept after the country code makes a number that cannot exist
- `every-path-shares-the-limit` — A limit belongs to the action, not to the form, so every other path to the action must count too
- `no-stranger-text-in-business-messages` — Text typed by a stranger must not travel in messages sent in the business's name
- `opt-out-understands-plain-words` — A request to stop comes in many wordings, and some sentences with "stop" are not one
- `pauses-survive-clock-changes` — A stored pause must end even when the clock of the computer is changed
- `queue-order-only-within-one-topic` — Keep queued messages in order within one topic, and let independent messages pass
- `replaced-messages-keep-their-note` — A queued message may be replaced only if nothing in it is lost
- `separate-budgets-by-importance` — Give important events their own allowance so that cheap events cannot use it up
- `shared-ceilings-can-be-used-up` — A ceiling that one stranger can use up denies the service to everybody else
- `stored-is-not-delivered` — Report only what really happened, because stored, accepted and delivered are different things
- `typed-numbers-need-a-country-code` — A phone number typed without a country code must be completed or refused, never guessed
