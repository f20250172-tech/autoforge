---
id: limits-count-per-person
title: Count a rate limit per visitor before counting per address
applies: [rate-limits, chat]
kinds: [web]
severity: medium
source: review 2026-12-25
---
## Mistake
A support chat limited messages by network address only, so one office behind a shared address was locked out.

## Rule
- Limit each visitor first and give a shared network address a much higher ceiling.

## Counter-case
Colleagues behind one office address must all be able to write.

## Check
- Given ten visitors behind one address, when each sends one message, then all are accepted.
