---
id: recheck-password-before-session
title: Check again that the password is still valid at the moment the session is created
applies: [auth, sessions]
kinds: [web]
severity: medium
source: review 2026-12-25, site-security 6; fix site-identity 6
---
## Mistake
A website read the password hash, ran the slow check and then created the session. When the owner changed the password during that check, the change signed out all other sessions first, and the login with the old password opened a new one afterwards. Somebody who knew the old password kept full access for up to 12 hours. Two overlapping password changes had the same flaw.

## Rule
- After a slow check, read the stored state again in the same transaction that writes the result. Refuse if it has changed.
- Apply this to login, password change, reset links and every other step where time passes between check and action.
- Change the password and end the other sessions in one transaction.
- Test the overlap with parallel calls, not only one after the other.

## Counter-case
The owner who changes the password stays signed in on the device used for the change. A login refused for this reason gets the ordinary "sign in again" answer and works at once with the new password.

## Check
- Given a login with the old password in progress, when the password changes before it ends, then no session is created.
- Given two overlapping password changes, when both finish, then only one has succeeded.
- Given a normal password change, when it ends, then the own session works and all others are closed.
