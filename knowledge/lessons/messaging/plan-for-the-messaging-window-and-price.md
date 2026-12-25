---
id: plan-for-the-messaging-window-and-price
title: Whether a WhatsApp business message may be sent depends on time, permission and money: specify all three
applies: [whatsapp, messaging, notifications]
kinds: [web, workflow, cli, capability]
severity: high
source: WhatsApp Cloud API facts, December 2026; review 2026-12-25, site-messaging 1, 8
---
## Mistake
A shop's owner answered a customer's question from the day before, and the message could never arrive: free text is allowed only for 24 hours after the person last wrote. After that only templates approved beforehand may be sent, and no template was set up. A reply loop would have used up the 1,000 free messages of a month in under two hours.

## Rule
- For each message type write down: free text or template, which template, and what happens when none is approved.
- Remember that the owner is a recipient too: alerts need a template when the owner has not written for a day.
- Record consent with its source before the first message. Offer a way to a person in every automated conversation.
- Count sent messages, show the use of the free allowance, and warn before it ends. Without a payment method nothing is delivered after it.
- Look up current prices and limits when building. They change several times a year.

## Counter-case
A small shop without templates or a payment method must still work: receive messages, answer within 24 hours, and use e-mail or the admin area for the rest. A cost limit must not silently stop order confirmations; warn the owner and use another channel.

## Check
- Given an owner who wrote 25 hours ago, when an order arrives, then the alert goes out as a template or by e-mail.
- Given a customer who wrote an hour ago, when the assistant answers, then free text is used.
- Given that most of the free allowance is used, when the next message is sent, then the owner has been warned.
