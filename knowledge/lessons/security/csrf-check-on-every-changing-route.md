---
id: csrf-check-on-every-changing-route
title: Check the request's origin and token centrally for every route that changes something
applies: [auth, sessions, admin, http, forms]
kinds: [web]
severity: high
source: review 2026-12-25, site-security and forge-security, held (request checks)
---
## Mistake
This one held up and should be repeated. Reviewers sent 24 changing admin requests; all were refused without the token, because one shared helper added the check. Where each route must remember it, one forgotten route lets any website act in the owner's name.

## Rule
- Check session and CSRF token in one place before routing, for every method except GET and HEAD.
- Never change data in a GET request, and ignore method-override headers.
- On sign-in and public forms, where no session exists yet, accept "Sec-Fetch-Site: same-origin". Otherwise refuse a foreign Origin and "null".
- Send no "Referrer-Policy: no-referrer" on pages with forms: browsers then send "Origin: null" for your own forms. Use same-origin or strict-origin-when-cross-origin.
- Local programs also check the Host header against their own names.
- Answer 401 without a session and 403 without the token, before using the body.

## Counter-case
Webhooks come from elsewhere without a token: give them their own path with a signature check. Clients that send a Bearer token have no cookie and need no CSRF token. Refusing every "null" locks out all visitors of a site that hides its referrer. Forms must also work without JavaScript, so no check may need a script.

## Check
- Given every registered changing route, when it is called with a session but no token, then each answers 403 and nothing changes.
- Given a form on another site, when it posts to the sign-in, then it is refused.
- Given a real browser and the site's own headers, when the owner or a visitor without JavaScript sends a form, then it succeeds.
