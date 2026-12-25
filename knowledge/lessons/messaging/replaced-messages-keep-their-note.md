---
id: replaced-messages-keep-their-note
title: A queued message may be replaced only if nothing in it is lost
applies: [orders, notifications, messaging, email]
kinds: [web]
severity: medium
source: verification 2026-12-25, site-messaging 10
---
## Mistake
To avoid outdated news, a shop's queue dropped an unsent order update as soon as a newer one existed. The owner set "shipped" with the note "Parcel number JD014600003", the first attempt failed for a moment, and the owner added "Somebody must be at home to sign". The customer got only the second note and never the parcel number.

## Rule
- Before replacing a queued message, ask what only the old one says: a note, a code, a link, an amount.
- Replace an unsent status only when the status has changed and the old message carries no text written by a person.
- Otherwise carry the unsent note over into the new message, or send both in order.
- Never replace the first confirmation of an order: it holds the code and the tracking link.
- Show the owner that a message was replaced and by which one. Do not list it as a failure.

## Counter-case
Never replacing anything hurts too: after an outage the customer would get a row of outdated statuses. A pure status change without a note may and should replace the older unsent one.

## Check
- Given an unsent "shipped" with a parcel number, when a second note for the same stage is saved, then the customer receives both notes.
- Given an unsent "in production" without a note, when "shipped" is queued, then only "shipped" is sent.
- Given an unsent order confirmation, when a status update is queued, then the confirmation is still sent.
