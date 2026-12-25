---
id: messages-go-to-addresses-of-the-request
title: Send messages about a request only to the addresses that came with that request
applies: [customer-data, notifications, messaging]
kinds: [web, workflow, cli, capability]
severity: high
source: review 2026-12-25, binding-fix; verification site-identity 1
---
## Mistake
A shop website sent every order update to all addresses on the customer's record. As the record could hold a stranger's phone, order codes and the owner's notes ("door code 4711") went to him. Protecting the record alone was not enough: with the old delivery, 153 of 280 tested combinations still leaked, and none did once delivery was tied to the request.

## Rule
- Store the phone, e-mail or messenger id typed with an enquiry or order on that enquiry or order.
- Decide the recipients in one function that confirmations, status updates and the admin page all use.
- Send only to addresses stored with the request. Check consent and opt-out on the record that holds the address.
- Show the owner where updates for an order go and why not elsewhere, with a confirmed action that allows the other addresses.

## Counter-case
The first version also required that the address sits on the record the order was attached to. A returning customer who typed a known phone and a new e-mail then got no message at all. An address typed with this very request is enough, whichever record holds it. When the owner corrects an address, open orders need a visible way to use the new one.

## Check
- Given a record that also holds a stranger's phone, when the customer orders with only her e-mail, then only that e-mail gets messages.
- Given a returning customer with a known phone and a new e-mail, when she orders, then she is reached at an address she typed.
- Given an order limited to its addresses, when the owner allows the others, then the next update uses them.
