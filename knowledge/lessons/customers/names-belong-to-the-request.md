---
id: names-belong-to-the-request
title: Keep the typed name with the request; never answer with the name on file
applies: [customer-data, forms, notifications, privacy]
kinds: [web]
severity: medium
source: review 2026-12-25, site-security 1; verification site-identity 5, 6
---
## Mistake
A shop website kept one name per customer record. When a second family member ordered with a shared e-mail, the typed name was thrown away and the owner saw the wrong person. In confirmations the site used the stored name, so a stranger who had prepared a record with the victim's e-mail and his own phone was greeted with her full name.

## Rule
- Store the name typed with an enquiry or order on that enquiry or order.
- Show that name and the typed addresses in the owner's alert and on the order page. If it differs from the record, show both.
- In automatic messages use the name typed with this request, or none. Never insert a stored name because an address matched.
- Do not fill an empty name on an existing record from anonymous input.
- Include these names in export and deletion.

## Counter-case
Couples, families and offices share one address, and people write their name in different ways. A different name is therefore normal: do not refuse the order, warn the customer or create an alarm. Just show the owner who ordered this time.

## Check
- Given a customer Peter with a shared e-mail, when Anna orders with it, then alert and order page name Anna.
- Given a stored name, when somebody sends a form with the same address and another name, then the confirmation does not contain the stored name.
- Given a record without a name, when a visitor types one, then it is kept on the request only.
