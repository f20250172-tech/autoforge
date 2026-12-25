---
id: chat-stays-with-its-owner
title: Naming another person in a chat must not move the chat to that person
applies: [customer-data, chat, privacy]
kinds: [web]
severity: medium
source: review 2026-12-25, site-security 3; fixes site-identity 1, site-messaging
---
## Mistake
A website chat was linked to customer A. When A wrote "please also write to my colleague, bob@work.example", the software assigned the whole conversation to Bob. Bob's data export then contained A's name, number and messages, while A's export was empty. Deleting A reported success, but her details stayed in the chat.

## Rule
- Once a chat or browser belongs to a customer, never reassign it because of details typed in it.
- Store another person's details as a note on the request, without consent and without sending anything to them.
- Keep the identity of a chat apart from the people mentioned in it.
- Where a channel itself proves the sender, as with a phone number in a messenger, let the chat follow that sender.

## Counter-case
The software cannot tell a colleague's address from a second address of the same person. So do not drop it and do not send there silently: keep it visible for the owner, who can add it. A visitor who is not linked to anybody yet must still be able to leave their details in the chat.

## Check
- Given a chat of customer A, when A types Bob's e-mail, then the chat still belongs to A and Bob's export contains nothing of it.
- Given that chat, when A is deleted, then A's name and number are gone from its messages.
- Given a new visitor, when they type their own details, then the chat is linked to their record.
