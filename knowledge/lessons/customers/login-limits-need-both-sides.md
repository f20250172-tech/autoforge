---
id: login-limits-need-both-sides
title: A login limit must neither lock out the owner nor allow unlimited guessing
applies: [auth, rate-limits, admin, sessions]
kinds: [web]
severity: high
source: review 2026-12-25, site-security 2; verification site-identity 7
---
## Mistake
A website allowed 30 wrong logins a minute per user name, counted over all addresses. Six networks sending wrong passwords kept the owner out for as long as they liked. The fix gave every address one attempt a minute regardless, which removed the total limit: 2,000 addresses could test 2,000 passwords a minute, and the flood of slow password checks delayed the owner's login by 19 seconds.

## Rule
- Limit attempts per address and also in total per user name.
- Give a browser that has signed in before a signed, long-lived device cookie, and let it pass the total limit under its own small limit.
- Count IPv6 by network, for /64 and also for /48.
- Cap password checks running at once and reserve a place for known devices.
- Give the owner a way back that needs no web login, such as a command on the server.

## Counter-case
Any limit an outsider can fill up is a weapon against the owner. A new device during an attack may have to wait, but a known device with the right password must get in. A few typing mistakes should cost seconds or a minute, never hours.

## Check
- Given a constant attack on the owner's name, when the owner signs in from a known browser, then it works quickly.
- Given 2,000 addresses with one guess each in a minute, when the total limit is reached, then further guesses are not checked.
- Given a device cookie, when it is used to guess, then its own limit stops it.
