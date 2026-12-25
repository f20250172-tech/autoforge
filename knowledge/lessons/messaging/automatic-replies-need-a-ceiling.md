---
id: automatic-replies-need-a-ceiling
title: An automatic reply needs a ceiling per person and must notice that it is talking to a machine
applies: [chat, model-output, messaging, whatsapp]
kinds: [web]
severity: high
source: review 2026-12-25, site-messaging 1; verification site-messaging 1
---
## Mistake
The WhatsApp assistant of a shop website answered every message, with no limit per person. A customer's away message answered the assistant, the assistant answered back, and a test with 300 such messages produced 301 replies. Each reply can cost money and a model call. The web chat had a limit, this channel had none.

## Rule
- Limit automatic replies per person and channel by hour and by day (for example 15 and 40), counted from stored messages so that a restart does not reset the count.
- Stop when the same text arrives several times within minutes, or when the assistant gave its "I am not sure" answer three times in a row.
- Check the limit before the model is called, not only before the message is sent.
- Apply a limit to the owner's own number too: the owner's phone can also have an away message.

## Counter-case
People repeat themselves: a customer sends the same tracking code at 0, 4 and 8 hours, or "Thanks" three times. Counting equal texts over 24 hours silenced them. Count repeats only at machine speed, never count tracking codes, and let the hourly and daily ceilings stop slow loops. A request to stop is always carried out, also at the limit.

## Check
- Given an away message that answers every reply, when it arrives 300 times at 6-second intervals, then only a few replies go out and the owner is told once.
- Given two alternating texts from one sender, when they continue all day, then replies end at the hourly and daily ceiling.
- Given a customer who sends the same tracking code three times in 8 hours, when the third arrives, then it is answered.
