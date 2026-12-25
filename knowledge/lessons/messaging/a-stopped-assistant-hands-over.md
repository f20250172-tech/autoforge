---
id: a-stopped-assistant-hands-over
title: When a limit stops the assistant, a person must take over and the stop must end
applies: [chat, notifications, whatsapp, rate-limits]
kinds: [web]
severity: high
source: verification 2026-12-25, site-messaging 1
---
## Mistake
To end reply loops, a shop's assistant went silent after three identical messages. The customer was told nothing, the stop never expired, and later messages caused no alert. A customer then wrote "I would like to order 20 more tables" and "I need to talk to a person urgently": no answer, and the owner never heard of it.

## Rule
- When a limit stops automatic replies, send the customer one message that a person will answer, and alert the owner with a link to the chat.
- Give every automatic stop an end: after some hours, or when a different text arrives. The hourly and daily ceilings still bound a loop.
- Mute repeated alerts only for the text that caused the stop. Alert again for any other text, for example at most once per 10 minutes.
- Always alert when the customer asks for a person or wants to buy, whatever state the chat is in.

## Counter-case
The strict version, silence until the owner acts, hurts the honest customer who only repeated "hello?" and the owner who loses an order. The opposite also hurts: an alert for each message of a looping machine floods the owner. Bundle repeats of the same text, but let new content through.

## Check
- Given a chat stopped by a limit, when the customer writes "I need to talk to a person", then the owner gets an alert with a link.
- Given a chat stopped for repeated texts, when a different question arrives, then it is answered or the owner is alerted.
- Given a machine that keeps repeating one text, when the assistant has stopped, then the owner gets one alert and not one per message.
