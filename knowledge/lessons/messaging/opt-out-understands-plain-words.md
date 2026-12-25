---
id: opt-out-understands-plain-words
title: A request to stop comes in many wordings, and some sentences with "stop" are not one
applies: [messaging, whatsapp, email, chat, privacy]
kinds: [web, workflow, cli, capability]
severity: high
source: review 2026-12-25, site-messaging 9; verification site-messaging 5, 11, 12
---
## Mistake
A shop's assistant recognised only a few phrases as an opt-out, so "Please remove me from your list" got "I am not sure" and the updates went on. The wider version ignored question marks: "No more updates? When will my order arrive?" ended all updates.

## Rule
- Recognise the usual wordings: "stop" alone, unsubscribe, remove me from the list, do not message me, no longer want these messages, do not want to hear from you.
- Judge the whole message. A piece that ends in a question mark is no opt-out, except a request such as "can you stop messaging me?". A wish about calls or goods ("I no longer want the red one") ends nothing.
- When the wording is unclear, change nothing and answer: "Send STOP to end all updates."
- Carry out STOP and START before all other checks: in every chat mode, after a hand-over and at every limit.
- Confirm in one message what was switched off and how to switch it on again.

## Counter-case
A customer who waits for an order and writes "Please stop calling me. WhatsApp is fine." must keep getting order updates. A customer who sends "start" after "stop" must be switched on even while the assistant is off, because the confirmation promised it.

## Check
- Given "I no longer want to receive these messages", when it arrives, then updates end, or the reply names STOP.
- Given "No more updates? When will my order arrive?", when it arrives, then consent stays and the question is handled.
- Given a chat run by a person, when the customer sends "stop" and then "start", then updates are on again and both are confirmed.
