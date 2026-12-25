---
id: queue-order-only-within-one-topic
title: Keep queued messages in order within one topic, and let independent messages pass
applies: [messaging, notifications, email, whatsapp, scheduling]
kinds: [web]
severity: medium
source: review 2026-12-25, site-messaging 5; verification site-messaging 9
---
## Mistake
A message queue sent whatever was due. After a temporary error, "delivered" overtook "your order is confirmed", and the second half of a long reply arrived first. The fix let only the oldest message of each recipient go out: one unimportant alert that the service refused five times held back a new-order alert for 73 minutes.

## Rule
- Give each queued message a topic key: the parts of one text, the updates of one order, or the replies in one conversation.
- While a message waits for a retry, hold back only later messages with the same recipient and the same topic key.
- Let orders and requests for a person pass a waiting message on another topic.
- Use the same rules in every queue (chat service, e-mail), best through shared code.
- Write down the longest possible wait: add up all retry delays and check that nothing urgent can wait that long.

## Counter-case
Strict order for each recipient looks safe but hurts the owner, whose alerts all go to one number: one failing message blocks everything. No order at all hurts the customer, who reads an outdated status last. If the service limits the pace for one recipient, that pause does apply to all messages to that person.

## Check
- Given "confirmed" waiting for a retry, when "delivered" for the same order is queued, then the customer never reads "confirmed" last.
- Given a chat alert that is refused five times, when an order alert is queued, then it is sent without waiting for the first.
- Given a long text in three parts, when the first part fails once, then the parts arrive in order.
