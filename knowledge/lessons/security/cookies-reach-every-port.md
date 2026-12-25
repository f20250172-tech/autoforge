---
id: cookies-reach-every-port
title: A cookie goes to every port of a host, so a long-lived secret must never be the cookie
applies: [sessions, auth, secrets]
kinds: [web]
severity: medium
source: review 2026-12-25, forge-security 8; fix results forge-security 8
---
## Mistake
A local dashboard put its permanent access token into the cookie and relied on other programs being opened under "localhost" while it lived at 127.0.0.1. A page of another program simply redirected the browser to 127.0.0.1 with its own port. The browser sent the cookie along, and that program had full access for good.

## Rule
- Put only a random session id into the cookie. Store it as a hash, let it expire and make it revocable.
- Accept the permanent token only in an Authorization header or once in a sign-in link, never as a cookie value.
- Set HttpOnly and SameSite, plus Secure over https. Do not count on port, path or host spelling to keep a cookie from another program.
- Offer "Sign out" that ends the session on the server and closes its open event streams.

## Counter-case
The owner should not have to sign in every day or after each restart: a sliding period such as 30 days and sessions that survive a restart keep it comfortable. Scripts with the token in a header must keep working. Say openly what remains: a program visited under the same host can use the session until it ends.

## Check
- Given a signed-in browser, when it opens another port of the same host, then that program never receives the permanent token.
- Given the permanent token sent as a cookie, when the API is called, then it answers 401; in the Authorization header it works.
- Given a signed-in owner, when the server restarts, then the owner is still signed in; after "Sign out" the old cookie gets 401.
