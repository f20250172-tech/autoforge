---
id: csrf-check-on-every-changing-route
title: Check the request's origin and token centrally for every route that changes something
applies: [auth, sessions, admin, http, forms]
kinds: [web]
severity: high
source: review 2026-12-25, site-security and forge-security, held (request checks)
---
## Mistake
This one held up and should be repeated. Reviewers sent 24 changing admin requests with four body types and a method-override header; all were refused without the token. One shared helper registered all admin routes and added the check. Where each route has to remember such a check, one forgotten route lets any website act in the owner's name.

## Rule
- Check session and CSRF token in one place before routing, for every method except GET and HEAD. A new route is protected without doing anything.
- Never change data in a GET request, and ignore method-override headers.
- On sign-in and public forms, where no session exists yet, refuse a foreign Origin, "null" and cross-site requests.
- Programs on the local computer also check the Host header against their own names.
- Answer 401 without a session and 403 without the token, before the body is acted on.

## Counter-case
Real webhooks come from elsewhere and carry no token: give them their own path with a signature check. Command-line clients that send a Bearer token have no cookie and need no CSRF token. The form must also work without JavaScript, so put the token or origin check where it does not depend on a script.

## Check
- Given every registered changing route, when it is called with a session but no token, then each answers 403 and nothing changes.
- Given a form on another site, when it posts to the sign-in, then it is refused.
- Given the owner's page or a visitor without JavaScript, when a form is sent, then it succeeds.
