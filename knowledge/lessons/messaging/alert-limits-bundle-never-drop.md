---
id: alert-limits-bundle-never-drop
title: A limit on alerts must bundle what it holds back, never drop it
applies: [notifications, messaging, email, rate-limits]
kinds: [web]
severity: high
source: review 2026-12-25, site-messaging 3, 6; verification site-messaging 2, 6
---
## Mistake
A shop website paused alerts to its owner above a limit and threw away what came during the pause. A customer who asked for a person was told that a colleague was coming, but nobody had been told. The fix bundled only bursts: a script that asked for a person every 48 seconds stayed below the burst limit and caused about 2,000 owner messages in a day.

## Rule
- Test every alert limit against both failures: flooding the owner, and hiding real news from the owner.
- Above the limit, remember the record numbers of held-back events and send one message that lists them with links.
- Set a ceiling per burst, per hour and per day. When single alerts are used up, send only bundles, and make the interval longer while the flood lasts (10, 30, 60 minutes).
- Store the held-back list so that it survives a restart. Do not replace it with a bare count such as "New enquiries: 1".

## Counter-case
On a busy but honest day the owner must still learn about each order and each waiting customer, by name or code and with a link. On a quiet day a single event must arrive at once, not wait for the next bundle. Bundling is for the excess only.

## Check
- Given 1,800 requests for a person spread over 24 hours, when the day ends, then the owner got a bounded number of messages and every chat was listed in one.
- Given a pause in alerts, when a real enquiry with contact details arrives, then the message at the end of the pause names it with a link.
- Given a quiet day, when one customer asks for a person, then the owner is alerted at once.
