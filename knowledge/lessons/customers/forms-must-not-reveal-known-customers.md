---
id: forms-must-not-reveal-known-customers
title: A public form must not show whether an address belongs to a known customer
applies: [forms, auth, customer-data]
kinds: [web]
severity: medium
source: review 2026-12-25, site-security 1; fix site-messaging, contract request 2
---
## Mistake
A shop website greeted a sender with the name stored for the typed address, which told a stranger that the person is a customer. A second hint was smaller: a number without country code was refused, except when a customer with exactly these digits existed. Trying numbers therefore showed which ones were on file.

## Rule
- Give the same answer, status code and wording whether or not the typed address is known. This also holds for sign-in, sign-up and password reset.
- Validate typed values by format only. Lookups that accept values "as on file" are for internal calls.
- Tell only the owner that a request may belong to an existing customer.
- Never show earlier orders, names or addresses because somebody typed a matching e-mail or number.

## Counter-case
Returning customers should not be left guessing. They can still see their history through something they hold, such as the tracking link of an order. A plain format error ("please include the country code") is allowed, as long as it is the same for everybody. Somebody who signs up again must not wait for nothing: tell them by e-mail that the account exists. A public user name may be called taken.

## Check
- Given one known and one unknown e-mail, when each is sent with the same form, then status and text of the answers are equal.
- Given a customer number typed without country code, when a visitor enters it, then it is refused like any other such number.
- Given a valid tracking link, when the customer opens it, then the order status is shown.
