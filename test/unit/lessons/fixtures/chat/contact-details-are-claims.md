---
id: contact-details-are-claims
title: Contact details typed by a visitor are claims, not proof
applies: [customer-data, forms, chat]
kinds: [web]
severity: high
source: review 2026-12-25, site-security 1
---
## Mistake
A shop website merged a chat visitor into an existing customer record as soon as the visitor typed that customer's
e-mail address. Anyone who knew the address could read the past orders.

## Rule
- Store contact details typed by a visitor as unverified and keep them apart from the customer record.
- Link a visitor to a customer only after a code sent to the known address was entered.

## Counter-case
An honest customer on a new device must still get an answer without proving anything.

## Check
- Given a visitor who types the address of a customer, when the visitor asks for past orders, then none are shown.
- Given a new visitor, when they leave an address and a question, then both reach the inbox.
