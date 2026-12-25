---
id: webhooks-need-a-proven-sender
title: A webhook is a public door: prove the sender of every event with a secret, checked on the raw body
applies: [webhooks, http, secrets, auth, workflows]
kinds: [web, workflow]
severity: high
source: review 2026-12-25, forge-security 7; site-security, held (signature checks)
---
## Mistake
A tool let a webhook without a secret start workflows that contained shell commands: one unsigned request from any program was enough. It also offered no way to store a webhook secret, so an owner could not have done it right. A website that received messages from a chat service held up: it checked each signature and refused every wrong one.

## Rule
- Refuse to switch on a webhook without a secret when it can start commands, tools, model agents, builds or other workflows, also in nested steps.
- Compute the signature over the raw bytes received, before parsing, and compare in constant time.
- Refuse a missing signature, a wrong hash, a wrong prefix and an empty configured secret with 401.
- Provide the place to enter, replace and remove the secret together with the webhook feature.

## Counter-case
Some honest senders cannot sign, and owners try things out locally. A webhook that only stores or displays something may run without a secret if the page shows a clear warning. Workflows that were already on before the rule came need a notice to the owner, not a silent stop.

## Check
- Given a webhook with a shell step and no secret, when the owner switches it on, then it is refused with the way to set a secret.
- Given a signed request, when one byte of the body or the prefix is changed, then the answer is 401 and nothing starts.
- Given a correct signature over a body with unusual spacing, when it arrives, then it is accepted.
