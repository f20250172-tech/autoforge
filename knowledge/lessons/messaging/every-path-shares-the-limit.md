---
id: every-path-shares-the-limit
title: A limit belongs to the action, not to the form, so every other path to the action must count too
applies: [forms, chat, rate-limits, messaging, whatsapp]
kinds: [web]
severity: high
source: review 2026-12-25, site-messaging 2
---
## Mistake
A shop website limited its contact form to 5 requests per 10 minutes. The web chat created the same customer record, recorded the same consent and sent the same confirmation, but had only a limit on messages. A script made the business send WhatsApp messages to about 10 strangers a minute through the chat, which can get the business number blocked.

## Rule
- For each action that costs money, stores contact details or messages a third person, list all paths that reach it: form, chat, API, import, owner command.
- Put the check in the function that performs the action, so that a new path cannot forget it, and let all public paths use one counter.
- Over the limit, still store the request, but record no consent and send nothing to the typed address.
- Do not tie the limit to a cookie alone: a script drops it. Count per network address as well.

## Counter-case
Requests that the owner or the team enters must not count against the public limit, or an attacker uses up their allowance. A visitor who uses the form after the chat must not lose the request: accept and store it, tell them the team will get back, and hold back only the automatic message.

## Check
- Given a script that leaves a new number in the chat every few seconds without cookies, when 10 minutes pass, then at most the form's limit of confirmations is sent.
- Given the limit is reached in the chat, when the same address uses the form, then the same counter applies and the request is stored.
- Given that the public limit is reached, when the owner enters an order, then its confirmation is sent.
