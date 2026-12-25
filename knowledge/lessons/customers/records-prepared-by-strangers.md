---
id: records-prepared-by-strangers
title: A stranger may have created the customer record before the real customer arrives
applies: [customer-data, admin, notifications, messaging, privacy]
kinds: [web]
severity: high
source: review 2026-12-25, fix notes site-identity; verification site-identity 3
---
## Mistake
A stranger sent a form with somebody's e-mail and his own phone before that person was a customer. When the real person later ordered by telephone, the owner chose "new customer" and typed only the e-mail. The software silently matched the prepared record and sent the order code and delivery notes to the stranger's phone at once.

## Rule
- Mark addresses that were only typed by somebody without proof, and show that mark wherever the owner sees them.
- When the owner types contact details for an order, send only to exactly those addresses.
- If typed details match an existing record, say so before saving: which customer it is and which other addresses the record holds.
- Show the recipients before the first message leaves, not only on the order page afterwards.

## Counter-case
Most matches are honest regulars. The owner must still be able to pick an existing customer and use all their addresses with one deliberate confirmation. Do not block the order or force re-entry. A mark that can never be removed also hurts genuine customers with two devices, so the owner can clear it.

## Check
- Given a prepared record with a stranger's phone, when the owner enters an order with only the e-mail, then nothing goes to that phone.
- Given typed details that match a record, when the owner saves, then the match and its other addresses are shown first.
- Given a regular customer, when the owner confirms the addresses, then all of them get updates.
