---
id: shared-ceilings-can-be-used-up
title: A ceiling that one stranger can use up denies the service to everybody else
applies: [forms, email, messaging, whatsapp, notifications, rate-limits]
kinds: [web]
severity: high
source: verification 2026-12-25, site-messaging 3
---
## Mistake
To stop abuse, a shop website allowed 100 confirmations a day in total. One address used them up in under 5 hours by sending a form every two minutes with invented numbers. After that no honest customer got an order confirmation, and none was sent later. The owner saw only a count of what was held back, without names or order codes.

## Rule
- Before each site-wide ceiling, put a smaller limit per source (address, visitor, account), so that one source reaches only a small share.
- Reserve a part of every shared ceiling for the owner and for important actions such as real orders.
- Queue what exceeds the ceiling and send it when there is room, or list it for the owner with a "send now" action. Do not discard it.
- For each ceiling write in the specification: who can use it up, how fast, and what honest people then lose.

## Counter-case
Several honest people can share one address (an office, a school, a mobile network), so a limit per address must leave room for them. When it is reached, still store the order or enquiry and tell the visitor the truth. Refusing the request itself would lose the customer.

## Check
- Given one address that sends a form every 2 minutes all day, when another customer orders, then that customer's confirmation is sent.
- Given a spent public ceiling, when the owner enters an order, then its confirmation is still sent.
- Given a confirmation held back by a ceiling, when there is room again, then it is sent or the owner sees which order it belongs to.
