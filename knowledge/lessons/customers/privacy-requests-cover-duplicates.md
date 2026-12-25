---
id: privacy-requests-cover-duplicates
title: Export and deletion must point out other records of the same person
applies: [customer-data, deletion, exports, admin, privacy]
kinds: [web]
severity: medium
source: review 2026-12-25, verification site-identity 4
---
## Mistake
A customer had ordered with her e-mail, and later with the e-mail and a new phone. The software kept two records, so when she asked for deletion, the owner searched for the e-mail, found one record and deleted it. Her name, phone and street address stayed in the other one, although its order even stored the e-mail.

## Rule
- Let the customer search also find addresses stored on enquiries, orders and notes.
- On the customer page and in the export and delete dialogs, list records that share an address.
- Offer to export or delete the listed records together, each one confirmed by the owner.
- When one of two linked records is deleted, keep a hint without personal data on the other until it is handled.

## Counter-case
A shared address does not prove that it is the same person: it may be a partner, a colleague or a stranger's entry. Do not add the other record to an export or a deletion automatically, because that hands out or destroys somebody else's data. The owner decides per record.

## Check
- Given two records linked by an e-mail, when the owner searches for it, then both are found.
- Given those records, when the owner deletes one, then the dialog names the other and offers to include it.
- Given a couple with one e-mail, when one asks for an export, then the other's orders are included only if the owner selects them.
