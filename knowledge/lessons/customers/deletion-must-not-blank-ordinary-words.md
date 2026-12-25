---
id: deletion-must-not-blank-ordinary-words
title: A name typed by a stranger is free text, so do not erase it blindly in other records
applies: [customer-data, deletion, admin, privacy]
kinds: [web]
severity: high
source: review 2026-12-25, verification site-identity 2
---
## Mistake
To delete a person completely, a shop website removed their full name from the records of all other customers, in any letter case. A spam entry had used the name "Custom order". When the owner deleted it, every order with that standard title became "[removed]", also on the public tracking pages, and "Thank you" vanished from notes. There was no undo.

## Rule
- In other people's records, remove phone numbers, e-mail addresses and messenger ids by exact match.
- Remove a name there only from a text that also contains one of the person's addresses.
- Never change titles, templates or notes written by the owner or the software because of a name.
- Before an irreversible deletion, show how many records of other customers will change.

## Counter-case
Too little is also wrong: when somebody was mentioned in another customer's chat with name and number, both must go. In the person's own records the name is removed everywhere. A namesake who is also a customer keeps their name.

## Check
- Given a spam customer named "Custom order", when it is deleted, then other customers' orders, notes and tracking pages are unchanged.
- Given another customer's chat with the person's name and phone, when the person is deleted, then both are gone from it.
- Given two customers with the same name, when one is deleted, then the other keeps the name.
