---
id: tracking-code-proves-one-order
title: Knowing a tracking code gives access to that one order, not to the customer
applies: [customer-data, notifications, messaging, whatsapp, privacy]
kinds: [web]
severity: high
source: review 2026-12-25, site-security 1 (second route); binding-fix; verification site-identity 1
---
## Mistake
A shop website let people send their order code from a messenger to get updates there. The code was treated as proof of being the customer, and the sender's number was written into the customer record. A stranger placed an order with only the victim's e-mail, received the code himself and sent it from his phone. After that he got updates about her other orders too.

## Rule
- Treat a code or link as permission for the one record it was issued for.
- When a code arrives from a new address, add that address to this order only, not to the customer or other orders.
- Remember that whoever filled in the form gets the code: it does not prove that the typed e-mail is theirs.
- Do not let a code replace an address the order already uses, and do not count sending it as undoing an opt-out.

## Counter-case
Customers really do continue from the website on their phone, and the button for that must work. Under a strict rule, a customer with two devices sent her code and got no updates, because an automatic duplicate was in the way. The sender must get either updates for that order or a clear answer.

## Check
- Given a stranger's order with the victim's e-mail, when he sends its code from his phone, then he gets nothing about her other orders.
- Given a customer without a phone on her order, when she sends its code from a messenger, then updates for that order arrive there.
- Given a sender who had opted out, when he sends a code, then updates stay off.
