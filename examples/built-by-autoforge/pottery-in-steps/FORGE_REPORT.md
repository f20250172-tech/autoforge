# Build report: Pottery Workshop Sign-Up

**Verified in part (1 of 4 features)** — every check listed below ran and passed for what is in the project, but 3 features are missing: F2 Public workshop sign-up with capacity limit, F3 Owner sign-up list and removal, F4 CSV export of sign-ups.

- Built: 2026-12-26 10:19 UTC
- Mode: written on the tested foundation `node-web-service` (Web service on a tested foundation (Node.js server + browser front end + database))
- Model calls: 107 successful, 31 failed and retried elsewhere, about 877,832 tokens
- Models that wrote this project: gemini/gemini-flash-lite-latest (53), gemini/gemini-3-flash-preview (22), gemini/gemini-4-helium (12), gemini/gemini-3.5-flash (11), gemini/gemini-3.5-flash-lite (7), gemini/gemini-3.1-flash-lite (2)

## Request

> A sign-up page for a pottery workshop. Visitors enter their name, an e-mail address or a phone number, and choose one of three workshop dates. Each date has at most 8 places; a full date cannot be chosen. The owner signs in and sees who signed up for which date, can remove a sign-up, and can download the list as a CSV file.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 1.4 s |
| files | passed | 0.0 s |
| tests | passed | 39.8 s |
| no answers fitted to tests | passed | 0.0 s |
| smoke | passed | 0.3 s |
| secrets | passed | 0.0 s |
| acceptance | passed | 0.0 s |
| sql | passed | 0.1 s |
| reach | passed | 0.1 s |
| statements | passed | 17.6 s |
| tests-notice | passed | 0.0 s |

Tests: 273 passed, 0 failed.

## Features

### F1 Main page and workshop date setup: in the project (2 attempts)

Provides the public main page at / and the owner's workshop date configuration page at /admin/dates so that workshop dates are stored as owner-entered data rather than hardcoded.

- F1.1 When nobody is signed in and opens /admin/dates, the page renders the sign-in form directly without redirecting. — tested in `test/01-workshops.page.test.js`
- F1.2 After signing in, the owner saves up to three workshop dates on /admin/dates; reloading /admin/dates shows the saved labels, each with a maximum capacity of 8 places. — tested in `test/01-workshops.page.test.js`
- F1.3 When no workshop dates have been saved yet, a visitor opening / sees the pottery workshop sign-up page with a message stating that no dates are currently open. — tested in `test/01-workshops.page.test.js`
- F1.4 Once the owner saves workshop dates on /admin/dates, a visitor opening / sees those saved dates listed with their remaining places (8 of 8 available when empty). — tested in `test/01-workshops.page.test.js`

### F2 Public workshop sign-up with capacity limit: missing (2 attempts)

Adds the sign-up form on / and the POST /signup handler so visitors can reserve a place on one available date while enforcing required fields, contact format, and the 8-place limit.

It is missing because: These checks still failed after 6 repair rounds: - F1.3 When no workshop dates have been saved yet, a visitor opening / sees a message stating that no dates are currently open: page.waitForText('#message', …) waited for "no dates are currently open": the element <p id="message"> shows instead: "No dates are currently open". The page / shows: "Pottery Workshop Pottery Workshop Sign-Up No dates are currently open Reserve Your Place Nam - F2.2 A visitor who submits / without a name, without selecting a date, or with neither an e-mail address nor a phone number sees an inline error identifying what is missing, and no sign-up is stored: page.waitForText('body', …) waited for "name": the element <body> shows instead: "Pottery Workshop Pottery Workshop Sign-Up Morning Session - 8 of 8 available Afternoon Session - 8 of 8 available Evening Session - 8 of 8 available Reserve Your Place Name Email

- F2.1 A visitor who submits / with a name, a valid e-mail address or an international phone number starting with +, 00, or 011, and an available date sees a confirmation naming the chosen date, and that date's remaining places decrease by 1.
- F2.2 A visitor who submits / without a name, without selecting a date, or with neither an e-mail address nor a phone number sees an inline error identifying what is missing, and no sign-up is stored.
- F2.3 A visitor who submits a phone number without a country code (such as (604) 555-0100) sees an error refusing it and showing an example with a country code (such as +1 604 555 0100), and no sign-up is stored.
- F2.4 Once a date has 8 sign-ups, it is shown as full and disabled on /, and a direct POST /signup for that date is refused with a message that the date is full without storing a 9th sign-up, even under concurrent requests.

### F3 Owner sign-up list and removal: missing, not tried

Adds the owner's management page at /admin displaying all workshop dates with registered visitors, safe text rendering, and a button to remove an individual sign-up.

It is missing because: it needs F2, which is missing

- F3.1 When nobody is signed in and opens /admin, the page renders the sign-in form directly without redirecting.
- F3.2 After signing in, the owner opens /admin and sees each saved workshop date with its sign-up count out of 8 and each visitor's name, e-mail address, and/or phone number.
- F3.3 When the owner removes a sign-up from /admin, that entry is removed from the list, the date's remaining places on / increase by 1, and a previously full date becomes selectable again.
- F3.4 When a visitor entered <script>alert(1)</script> or Smith & Sons as their name, /admin renders it literally as plain text and no script executes.

### F4 CSV export of sign-ups: missing, not tried

Adds the GET /admin/signups.csv download endpoint linked from /admin, exporting only allowed sign-up fields with safe CSV encoding and formula neutralization.

It is missing because: it needs F2 and F3, which are missing

- F4.1 When nobody is signed in and requests GET /admin/signups.csv, the server returns status 401 and no sign-up data.
- F4.2 When the signed-in owner requests GET /admin/signups.csv, the response has Content-Type text/csv; charset=utf-8 and Content-Disposition attachment; filename="workshop-signups.csv", and contains only the columns date, name, email, phone, and signed_up_at.
- F4.3 The downloaded CSV file contains no session ids, cookie values, CSRF tokens, password hashes, or other internal secret values.
- F4.4 Given a name of Smith & Sons and a value starting with =, +, -, or @ (such as =cmd|'/C calc'!A0 or +16045550100), Smith & Sons appears verbatim in the CSV while cells starting with =, +, -, or @ are prefixed with a single quote (') so spreadsheet software does not evaluate them as formulas.

## Tried, not added

These steps did not pass every check. They changed nothing in the project.

- **Public workshop sign-up with capacity limit** (2026-12-26): These checks still failed after 6 repair rounds: - F1.3 When no workshop dates have been saved yet, a visitor opening / sees a message stating that no dates are currently open: page.waitForText('#message', …) waited for "no dates are currently open": the element <p id="message"> shows instead: "No dates are currently open". The page / shows: "Pottery Workshop Pottery Workshop Sign-Up No dates are currently open Reserve Your Place Nam - F2.2 A visitor who submits / without a name, without selecting a date, or with neither an e-mail address nor a phone number sees an inline error identifying what is missing, and no sign-up is stored: page.waitForText('body', …) waited for "name": the element <body> shows instead: "Pottery Workshop Pottery Workshop Sign-Up Morning Session - 8 of 8 available Afternoon Session - 8 of 8 available Evening Session - 8 of 8 available Reserve Your Place Name Email The attempt can be read in `<data>/work/last-failed/pottery-steps`.

## Known issues

- F2 Public workshop sign-up with capacity limit is missing: These checks still failed after 6 repair rounds:
- F1.3 When no workshop dates have been saved yet, a visitor opening / sees a message stating that no dates are currently open: page.waitForText('#message', …) waited for "no dates are currently open": the element <p id="message"> shows instead: "No dates are currently open". The page / shows: "Pottery Workshop Pottery Workshop Sign-Up No dates are currently open Reserve Your Place Nam
- F2.2 A visitor who submits / without a name, without selecting a date, or with neither an e-mail address nor a phone number sees an inline error identifying what is missing, and no sign-up is stored: page.waitForText('body', …) waited for "name": the element <body> shows instead: "Pottery Workshop Pottery Workshop Sign-Up Morning Session - 8 of 8 available Afternoon Session - 8 of 8 available Evening Session - 8 of 8 available Reserve Your Place Name Email
- F3 Owner sign-up list and removal is missing: it needs F2, which is missing
- F4 CSV export of sign-ups is missing: it needs F2 and F3, which are missing

## How to run

```bash
cd "<projects>/pottery-steps"
npm start
```

Then open http://localhost:3000 .

## Who wrote what

| Lines written by | Server code | Page scripts | Pages and styles | Tests | Other | Together |
|---|---|---|---|---|---|---|
| gemini/gemini-3-flash-preview | 76 | 0 | 311 | 73 | 0 | 460 |
| gemini/gemini-3.5-flash | 0 | 40 | 0 | 67 | 0 | 107 |
| gemini/gemini-flash-lite-latest | 0 | 40 | 0 | 0 | 0 | 40 |
| The tested foundation (delivered, no model wrote it) | 5208 | 363 | 17 | 5022 | 357 | 10967 |

## Generation record

8 file(s) generated; 0 did not pass their individual gates.

## Tests that were changed

The model that writes the code cannot decide that a test is wrong. These were written again:

- `test/01-workshops.page.test.js`: Repair round 4 did not solve this completely. [tests] F1.2 After signing in, the owner saves workshop dates and sees them on reload test/01-workshops.page.test.js:16 `An address of the site begins with "/", for example '/index.html', not {"url":"http://127.0.0.1:41499","logs":[],"adminPassword":"9e6a•••• (18 characters)","outsideCalls":[],"clock":{}}` at TestContext.<anonymous> (file://<a folder of this computer> _[decided by the checks]_
- `test/02-signups.page.test.js` ("F2.1 A visitor who submits / with a name, a valid e-mail address or an international phone number starting with +, 00, or 011, and an available date sees a confirmation naming the chosen date, and that date's remaining places decrease by 1", "F2.2 A visitor who submits / without a name, without selecting a date, or with neither an e-mail address nor a phone number sees an inline error identifying what is missing, and no sign-up is stored", "F2.3 A visitor who submits a phone number without a country code (such as (604) 555-0100) sees an error refusing it and showing an example with a country code (such as +1 604 555 0100), and no sign-up is stored"): The test expects specific hardcoded error messages and confirmation strings that are not mandated by the specification, such as the exact text 'Morning Session' in the success message and specific phrasing for validation errors. _[decided by an independent model]_

## Independent review

The reviewing model reported no defects.

## Lessons from earlier projects

The template "Web service on a tested foundation (Node.js server + browser front end + database)" was built with these lessons:

- `cookies-reach-every-port` — A cookie goes to every port of a host, so a long-lived secret must never be the cookie
- `csrf-check-on-every-changing-route` — Check the request's origin and token centrally for every route that changes something
- `drop-the-trunk-zero` — A zero kept after the country code makes a number that cannot exist
- `encode-for-the-place-of-output` — Encode foreign text for the exact place where it is written
- `login-limits-need-both-sides` — A login limit must neither lock out the owner nor allow unlimited guessing
- `private-files-get-private-modes` — Data folders, databases, logs and tokens need private file modes from the first write
- `recheck-password-before-session` — Check again that the password is still valid at the moment the session is created
- `typed-numbers-need-a-country-code` — A phone number typed without a country code must be completed or refused, never guessed

The models that specified, wrote and reviewed this project were given these lessons:

- `exports-without-session-values` — Exports must not contain values that open a session or a chat
- `csrf-check-on-every-changing-route` — Check the request's origin and token centrally for every route that changes something
- `encode-for-the-place-of-output` — Encode foreign text for the exact place where it is written
- `typed-numbers-need-a-country-code` — A phone number typed without a country code must be completed or refused, never guessed
- `login-limits-need-both-sides` — A login limit must neither lock out the owner nor allow unlimited guessing
- `every-path-shares-the-limit` — A limit belongs to the action, not to the form, so every other path to the action must count too
- `shared-ceilings-can-be-used-up` — A ceiling that one stranger can use up denies the service to everybody else
- `page-scripts-share-one-scope` — Classic page scripts share one scope, so two files with the same constant break each other
- `records-prepared-by-strangers` — A stranger may have created the customer record before the real customer arrives
- `limit-records-from-anonymous-input` — Limit how many records anonymous input can create, not only how many messages it sends
- `contact-details-are-claims` — Contact details typed by a visitor are claims, not proof of who they are
- `consent-belongs-to-an-address` — Consent belongs to the address it was given for, not to the customer

## Notes

- F1.1: "F1.1 When nobody is signed in and opens /admin/dates, the page renders the sign-in form directly" in test/01-workshops.page.test.js also passes when every route of this step answers with an error. That is right only for a statement about the page alone.
