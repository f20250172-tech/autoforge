---
id: deletion-covers-former-details
title: Deleting a person must also find their earlier and additional details
applies: [customer-data, deletion, admin, privacy]
kinds: [web]
severity: medium
source: review 2026-12-25, site-security 3, 4; fix site-identity 4
---
## Mistake
A shop website searched its texts for the name, phone and e-mail that stood in the customer record at the moment of deletion. The owner had corrected those details earlier, and the person had once given a second e-mail. The page reported success, but the old surname, the full old number and the second address remained in stored alerts, enquiries and the event log.

## Rule
- Keep a list of every former and additional name, phone, e-mail and messenger id of a customer. Fill it on each correction, merge and noted extra address.
- On deletion remove all listed values from every place that copies text: messages, alerts, queues, logs, notes, chat state. Then delete the list.
- Cover new tables by one test that searches the whole database for the person's details.
- Show the same list in the data export.

## Counter-case
An old number may belong to another customer today. Remove it from the deleted person's records, but leave it in the records of the customer who has it now. Orders and amounts the owner needs for the accounts stay, without the personal details.

## Check
- Given a customer whose name and phone were corrected, when the person is deleted, then neither old nor new values are found in any table.
- Given a second e-mail that was only noted, when the person is deleted, then it is gone too.
- Given an old number now held by another customer, when the first is deleted, then the other record keeps it.
