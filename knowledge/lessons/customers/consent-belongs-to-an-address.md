---
id: consent-belongs-to-an-address
title: Consent belongs to the address it was given for, not to the customer
applies: [customer-data, forms, messaging, whatsapp, email, privacy]
kinds: [web, workflow, cli, capability]
severity: high
source: review 2026-12-25, site-security 1; site specification sections 6 and 15
---
## Mistake
A shop website stored consent as one flag on the customer. A form that added a stranger's phone to a known customer also recorded consent for that phone, although the customer had never agreed to it. The stranger then received the customer's order updates as if she had asked for them.

## Rule
- Record consent with the address it was given for, the channel, the time and the way it was given.
- Before each update or advertisement, check the consent of exactly the address it goes to. The message that asks for it, or one that the person requests at that moment, needs none.
- When an address is replaced or added, do not carry the consent over to the new one. Ask again.
- Let the owner record consent that a customer gave by telephone or in person, and store that source.

## Counter-case
A customer without consent for updates on one channel may still order and ask questions: accept the order, show its status on the page and answer what they write. One tick may cover both the phone and the e-mail typed in the same form if its text says so. A tool that only sends what it is told cannot know the consent: it says that the caller needs it, and does not refuse.

## Check
- Given consent for one number, when the number is replaced, then nothing is sent to the new one until consent is given for it.
- Given a customer with consent for her e-mail, when a form adds a phone without consent, then updates go only to the e-mail.
- Given a customer without consent, when she orders, then the order is accepted and its status is visible on the page.
