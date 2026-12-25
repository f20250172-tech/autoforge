---
id: drop-the-trunk-zero
title: A zero kept after the country code makes a number that cannot exist
applies: [phone-numbers, forms]
kinds: [web, workflow, cli, capability]
severity: medium
source: verification 2026-12-25, site-messaging 13
---
## Mistake
A form asked people to add their country code. Many put it in front of the number as they know it, for example +44 07911 123456. The form accepted this and queued the confirmation for a number that does not exist. When such a customer later writes from the real number, it matches no record, so a second customer is created.

## Rule
- After + and the country code, drop one leading zero of the national part for countries that use a trunk zero, such as 44, 49, 33, 31 and 61.
- Keep the zero where it belongs to the number, as in Italy (39). Use a table by country, not one rule for all.
- Also accept the written form with the zero in brackets, such as +44 (0)20.
- Ignore an extension at the end, or say in the error message that it must be left out.
- Compare numbers only in the normal form, so that a typed number and a reported one find the same customer.

## Counter-case
Removing a zero everywhere would break Italian numbers, where the zero is part of the number. A customer who types an extension or "tel:" made no mistake with the country code: a message that speaks only of the country code leaves them stuck.

## Check
- Given +44 07911 123456, when the form is sent, then +447911123456 is stored.
- Given an Italian number +39 06 followed by the local number, when the form is sent, then the zero is kept.
- Given a customer stored from +49 0171 2345678, when a message arrives from 491712345678, then it belongs to the same customer.
