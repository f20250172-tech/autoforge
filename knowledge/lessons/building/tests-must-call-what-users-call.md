---
id: tests-must-call-what-users-call
title: Test a service through the addresses its users call, not only through its functions
applies: [testing, verification, http, ui, model-output]
kinds: [web]
severity: high
source: real build 2026-12-25 (sixth build on the web starter)
---
## Mistake
A sign-up site ended "verified" with 196 passing tests. Its own test called the functions of one module and never a route. In a browser, the owner's export failed with a server error on every call, and the owner's page still showed the sign-in form after a successful sign-in. No check went the way a person goes.

## Rule
- For each route, write at least one test that sends a real request and asserts status and body.
- Call the owner's routes as the signed-in owner, and once as a stranger to see the refusal.
- Treat a 500 that the code did not choose as a failed test, and show what the service logged.
- For a page, assert what the person sees after the action: which part is shown, which message appears.
- Name in the report the behaviour that no check covers.

## Counter-case
Tests of functions are right for rules with many cases, such as limits and validation. Keep them and add the request on top. A route may answer 400, 401, 404 or 409 to an empty request; only an error of its own is a defect.

## Check
- Given a route whose handler throws on every call, when the tests run, then one fails and names the route and the logged cause.
- Given a project whose own tests call only functions, when it is checked, then every route has still been requested once.
- Given a route that answers 400 to an empty body, when it is requested with one, then no test fails.
