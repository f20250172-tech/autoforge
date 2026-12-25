---
id: limit-live-connections-per-address
title: Count open connections per network address, because a cookie or conversation can be renewed at will
applies: [rate-limits, http, chat, admin]
kinds: [web]
severity: low
source: review 2026-12-25, site-security 7; verification site-identity, confirmed 7
---
## Mistake
A website limited live connections to 2,000 in all and 50 per conversation, but each request without a cookie made a new conversation. One computer could hold all 2,000 after 16 minutes. Other visitors and the owner's live view, which shared the total, were refused.

## Rule
- Limit how many connections are open at once per address, not only how fast they are opened. About 30 per address worked here.
- Never base a limit only on something the visitor can renew freely, such as a cookie, a conversation or a session.
- Give the owner's area its own allowance outside the visitors' total.
- Answer 429 with Retry-After, and let the page fall back to asking at intervals.
- Take the address from the connection or a trusted proxy only, never from a header the visitor can write.

## Counter-case
Offices, schools and mobile networks put many honest people behind one address. The limit must allow for that, and whoever is over it must still get messages through the slower fallback. Count closed and broken connections down reliably, or honest visitors are locked out over time.

## Check
- Given 30 open streams from one address, when it opens another, then it gets 429 while another address and the owner get 200.
- Given a visitor over the limit, when a chat answer arrives, then the page still shows it through the fallback.
- Given 100 connections that broke off, when the same address connects again, then it is accepted.
