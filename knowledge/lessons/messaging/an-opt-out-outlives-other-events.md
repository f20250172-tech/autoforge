---
id: an-opt-out-outlives-other-events
title: An opt-out ends only by the person's own word, never as a side effect
applies: [messaging, whatsapp, email, customer-data, privacy]
kinds: [web, workflow, cli, capability]
severity: high
source: site specification sections 6 and 15; verification 2026-12-25, site-messaging 11
---
## Mistake
Where an opt-out is only a missing consent flag, any later event can switch messages on again by accident: a merge of two records, an import, a new order, a tracking code. The opposite also happened in a shop website: "start" after "stop" was ignored while the assistant was off, although the reply had just promised that it works.

## Rule
- Store an opt-out as its own fact with address and time, not merely as missing consent.
- Let merges, imports, new orders, tracking codes and ordinary messages keep an opt-out in force.
- End an opt-out only when the person agrees again: "start" from that address, or consent the owner records on their behalf.
- Process "stop" and "start" before any pause, limit or human mode.

## Counter-case
Somebody who opted out may still order and ask questions: accept the order and answer what they write. Tell them how to switch updates on again, and make sure it works. An opt-out on the messenger does not have to stop e-mail about an order.

## Check
- Given a customer who wrote "stop", when records are merged or a new order arrives, then no update goes to that number.
- Given the same customer, when "start" comes from that number, then updates work again, also while a person runs the chat.
- Given the same customer, when they ask a question, then it is answered.
