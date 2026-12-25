---
id: build-messages-to-the-channel-length
title: Ask the channel how much text it carries now, before building the message
applies: [messaging, whatsapp, notifications, chat]
kinds: [web, workflow, cli, capability]
severity: medium
source: verification 2026-12-25, site-messaging 4; WhatsApp Cloud API facts
---
## Mistake
A website bundled alerts into texts of up to 3,500 characters. When the owner had not written for a day, the messages went out through an approved template whose variable was cut at 1,000 characters. The program had marked every entry as delivered: of 40 waiting chats 8 were never named, and of 30 held-back orders 13.

## Rule
- Let the sending part report the usable length for this recipient at this moment. Free text and templates have different limits.
- Build the message to that length and leave the rest for a next message that says that more follows.
- Mark an entry as reported only if it is in the text that was really sent, after any shortening.
- Never shorten silently in the lowest layer: return the cut to the caller or refuse the text.
- Remove line breaks and long runs of spaces from template variables: the WhatsApp service refuses them.

## Counter-case
Do not make every message as short as the smallest limit without need: in an open conversation a full answer in one message reads better than four pieces. A bundle in several parts must also stay within the owner's alert limits, so put the most important entries first.

## Check
- Given 40 waiting chats and an owner who last wrote two days ago, when bundles are sent, then every chat is named in one of them.
- Given an owner who wrote an hour ago, when the same list is sent, then it uses the longer limit.
- Given a text that the sending layer had to shorten, when it is sent, then the missing entries stay marked as not reported.
