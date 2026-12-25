---
id: stored-is-not-delivered
title: Report only what really happened, because stored, accepted and delivered are different things
applies: [notifications, messaging, whatsapp, email, chat]
kinds: [web, workflow, cli, capability]
severity: high
source: review 2026-12-25, site-messaging 8, 10
---
## Mistake
An owner answered a customer with a command, and the program replied "Your reply was added" as soon as the text was stored. The message could not be delivered, because the customer had last written the day before and no template was set up. Elsewhere the admin page promised "it will be tried again" for failures that nothing retried, so the owner did nothing.

## Rule
- Keep separate states: stored, accepted by the service, delivered, failed. Show the real one in words.
- Before confirming, check whether the message can arrive now: connection, time window, template, consent. If not, answer "NOT sent" with the reason.
- Tell the sender later if an accepted message fails after all, once per message.
- Say "it will be tried again" only when a retry is really scheduled. Otherwise say what the person can do now.
- If the reply cannot be sent, leave the assistant on, so that the customer is not left alone.

## Counter-case
Do not refuse what may still work: a message that waits for a short retry, or one that can go out as a template, is not a failure. Say which case it is. A long text in several parts that fails must cause one notice, not one for each part.

## Check
- Given a customer who last wrote two days ago and no template, when the owner replies by command, then the answer says that it was not sent and why.
- Given an accepted message, when the service later reports a failure, then the owner is told once and no retry is promised.
- Given an open conversation, when the owner replies, then the message is sent and confirmed.
