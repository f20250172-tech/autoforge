---
id: contact-details-are-claims
title: Contact details typed by a visitor are claims, not proof of who they are
applies: [customer-data, forms, chat, notifications, messaging, privacy]
kinds: [web]
severity: high
source: review 2026-12-25, site-security 1; fix site-identity 1
---
## Mistake
A shop website looked up the customer by the typed e-mail or phone and filled the empty fields of that record with whatever else the form contained. A stranger who knew a customer's e-mail sent the form once with that e-mail and his own phone number. From then on he received her order updates, and the owner saw nothing unusual.

## Rule
- Never write a new phone, e-mail or consent into an existing record because of input from an anonymous form or chat.
- Extend a record only from proof: a message received from that very address, a confirmed link, or an entry by the owner.
- If a known address arrives with a new one, keep the new one on the request, or in a separate record, with a note for the owner.
- Do not treat a browser or chat as proved because a known address was typed in it earlier: that is the same attack in two steps.

## Counter-case
Honest customers do add a second address, often from a new device. Their request must be accepted without an error, they must get their messages, and the owner must be able to join the details later. Entries by the owner may still complete a record.

## Check
- Given a customer with only an e-mail, when a stranger sends the form with it and his own phone, then the record is unchanged and he gets nothing about her orders.
- Given a chat where a known e-mail was typed, when a new phone follows, then the known record does not get that phone.
- Given the same customer, when the owner adds a phone in the admin area, then the record holds it.
