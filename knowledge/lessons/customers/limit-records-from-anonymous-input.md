---
id: limit-records-from-anonymous-input
title: Limit how many records anonymous input can create, not only how many messages it sends
applies: [rate-limits, chat, forms, customer-data]
kinds: [web]
severity: medium
source: review 2026-12-25, verification site-identity 8
---
## Mistake
A website limited new contacts to 5 per 10 minutes per visitor. Above the limit it sent no messages, but it still created the customer record. A single chat in which every message held another e-mail address produced 200 customers in 10 minutes, up to 28,800 a day. Real customers disappear in such a list, and the owner could only remove the entries one by one.

## Rule
- For every anonymous entry point, state how many rows of each kind one visitor, one address and the whole site can create.
- Above the limit keep the details as text on the existing chat or enquiry and create no new record.
- Let form, chat and other entry points share one budget for the same kind of record.
- Allow only a few additional contacts per conversation.
- Give the owner a filter and a bulk action for entries nobody has confirmed.

## Counter-case
Reaching the limit must not lose a real request. An office or a mobile network shares one address, so store the enquiry, show it to the owner and tell the visitor that the team will answer. Entries made by the owner do not count towards the limit.

## Check
- Given one chat with 200 different e-mail addresses, when it ends, then only a few customer records exist.
- Given a visitor over the limit, when they send a real enquiry, then the owner sees it with the typed details.
- Given an attacker at the limit, when the owner enters a customer, then it is saved.
