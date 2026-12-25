---
id: digits-are-not-always-a-phone-number
title: Digits in a sentence need context before they count as a phone number
applies: [chat, phone-numbers, customer-data]
kinds: [web]
severity: medium
source: review 2026-12-25, site-messaging 7; verification site-messaging 7, 8
---
## Mistake
A chat assistant took every run of 10 digits as a phone number. "My invoice number is 4512345678, why was I charged twice?" was answered with a promise to call that number, and a false customer was stored. The stricter fix then missed real numbers: "I want to order a table. Ann Lee, 07911 123456" was ignored and the lead was lost.

## Rule
- Accept digits when they have an international prefix, when a number was just asked for, or when they fit the default country and stand after a name or in a message with a wish.
- Do not accept digits that follow a document word: invoice, order, booking, ticket, case, serial, reference, tracking, VAT, PO, or #.
- Do not take past forms such as "I called you about" or "I sent a text about" as a sign that a phone number follows.
- When it is unclear, answer the question in the message and ask whether the digits are a phone number. Do not store a customer on a guess.

## Counter-case
The most common way to leave contact details is a name, a comma and a local number, without the word "phone". A rule that demands a phone word loses these customers. Build the test list from both kinds of sentences and run all of them after each change of the rule.

## Check
- Given "I called you about booking 4512345678 and nobody answered", when it arrives, then no customer is stored and the complaint is handled.
- Given default country 44 and "I want to order a table. Ann Lee, 07911 123456", when it arrives, then name, number and wish are stored.
- Given that the assistant asked for a number, when plain national digits arrive, then they are accepted.
