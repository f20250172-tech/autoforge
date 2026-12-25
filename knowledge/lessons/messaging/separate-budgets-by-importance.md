---
id: separate-budgets-by-importance
title: Give important events their own allowance so that cheap events cannot use it up
applies: [forms, notifications, chat, rate-limits]
kinds: [web]
severity: high
source: review 2026-12-25, site-messaging 3, 6; verification site-messaging 6
---
## Mistake
All alerts to a shop owner shared one allowance of 200 a day. One visitor sent 200 invented enquiries through the chat in 10 minutes; for the next 24 hours no real order caused an alert. In the same way, seven new chats used up the allowance of customers who asked for a person, because each such chat was counted twice.

## Rule
- List all events that send a message and sort them by how much a missed one costs: orders, a person is wanted, enquiries, general news.
- Give each class its own counter and allowance. An event that anyone can cause for free never draws on the allowance of an order.
- Classify by content, not by origin: an enquiry with contact details that was left in a chat is an enquiry, not "chat news".
- Count one conversation once, even if it triggers several events.

## Counter-case
A separate allowance is not an unlimited one: hand-offs without a daily ceiling let one script send the owner thousands of messages. And a busy honest day must not push a real wish into the cheap class: a customer who left a number in a chat was never announced while chat news was paused.

## Check
- Given 200 invented chat enquiries in 10 minutes, when a real order arrives, then the owner is alerted about the order.
- Given that chat news is paused, when a visitor leaves a purchase wish with a number, then the owner hears about it, singly or in a bundle.
- Given one chat that starts and asks for a person, when allowances are counted, then it counts once.
