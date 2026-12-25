---
id: no-stranger-text-in-business-messages
title: Text typed by a stranger must not travel in messages sent in the business's name
applies: [forms, email, whatsapp, messaging, notifications, rate-limits]
kinds: [web]
severity: high
source: review 2026-12-25, site-security 5; fix site-messaging
---
## Mistake
A shop website confirmed every form by e-mail and began with the typed name. A spammer could enter "winner, claim $500 now: https://..." as the name and other people's addresses as the e-mail. The business's own account then sent the fraud, 300 mails in 10 hours from one address. That can get the account blocked, so that real order mail no longer arrives.

## Rule
- In a message caused by an anonymous form or chat, use only fixed text, the owner's data and values the program made, such as an order code or link.
- Greet with the typed name only if it looks like a name: no ://, www, @, domain or run of 5 or more digits. Otherwise greet with "Hi,".
- Do not echo the typed message, subject or company name to an address that nobody has confirmed.
- Limit first messages to unconfirmed addresses per source, and per hour and day for the whole site. Tell the owner what was held back.

## Counter-case
Honest names: "Dr. Smith Jr.", "J. R. Müller", "O'Neil", "Li" and "Smith & Co. Ltd" must pass. If a name is doubtful, still send the confirmation. The owner must see exactly what was typed. Above the limit the order is still stored and shown on the page; orders entered by the owner do not count.

## Check
- Given a name that contains a web address, when the form is sent, then the confirmation has neither name nor address and the owner sees both as plain text.
- Given the name "Dr. Smith Jr.", when the form is sent, then the greeting uses it.
- Given a site over its hourly limit, when a customer orders, then the order is saved and the owner is told.
