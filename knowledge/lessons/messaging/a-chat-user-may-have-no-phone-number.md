---
id: a-chat-user-may-have-no-phone-number
title: The sender of a chat message may have no visible phone number, so use the user id as identity
applies: [whatsapp, messaging, chat, webhooks]
kinds: [web]
severity: medium
source: WhatsApp Cloud API facts, December 2026; review 2026-12-25, site-messaging, notes
---
## Mistake
Programs often identify a chat customer by phone number. On WhatsApp, people with a user name can write without showing their number: the field is then absent and only a user id arrives. In a shop website, a person who wrote with a user name first and showed the number later kept an empty phone field, so a later web form created a second customer.

## Rule
- Store the user id of the service as the identity of a chat contact, and the phone number as an optional detail.
- Accept incoming messages in which the number is missing. Answer to the user id.
- When a later message carries both user id and number, fill in the empty number on the same customer.
- Handle the notice that a person changed the number: the service then issues a new user id and names the old one.
- Show the owner a readable name when there is no number.

## Counter-case
Most customers still arrive with a number, and existing records keyed by number must be found. Add the user id to such a record when the service reports both together. Do not force people to give a number before they get an answer; ask only when it is needed, for example for a call.

## Check
- Given a message without a phone number, when it arrives, then it is stored and answered through the user id.
- Given a contact known only by user id, when a later message shows the number, then the same customer gets the number.
- Given a customer stored by number, when the first message with user id and number arrives, then no second customer is created.
