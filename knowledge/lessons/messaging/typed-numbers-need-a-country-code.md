---
id: typed-numbers-need-a-country-code
title: A phone number typed without a country code must be completed or refused, never guessed
applies: [phone-numbers, forms, whatsapp, customer-data]
kinds: [web, workflow, cli, capability]
severity: high
source: review 2026-12-25, site-messaging 4; WhatsApp Cloud API facts
---
## Mistake
A shop website took any 10 digits as a complete international number. A customer in Vancouver typed (604) 555-0100, and the order confirmation with its tracking link went to a number in Malaysia. The site reported success, so the customer never knew. The messaging service guesses too: without a plus sign it puts the country code of the business in front.

## Rule
- Ask for the default country during setup, or derive it from the business number. Show a warning in the admin area while it is missing.
- With a default country, complete national numbers. Without one, accept only numbers that start with +, 00 or 011.
- When a number is refused, say how to write it and give an example.
- Store one normal form with the plus sign, and always pass the plus sign to the sending service.

## Counter-case
Customers in the shop's own country write their number the national way; with a default country set this must simply work. A number that only a person reads and the software never uses is kept as typed. Numbers reported by the messaging service itself are complete and must not be refused. When the rule gets stricter, an owner number saved without a plus stops working: show that clearly.

## Check
- Given no default country, when a visitor types (604) 555-0100 for messages, then the form refuses it and explains the country code.
- Given default country 44, when a visitor types 07911 123456, then +447911123456 is stored.
- Given a message from the service with the sender 16505551234, when it is stored, then the number is accepted as complete.
