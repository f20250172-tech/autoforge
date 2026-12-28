# Pottery Workshop Sign-Up

A web service where visitors sign up for one of three pottery workshop dates (up to 8 places each) by providing their name and an e-mail address or international phone number. Full dates cannot be chosen. The owner configures the three workshop dates, views sign-ups grouped by date, removes entries to free places, and downloads the list as a formula-safe CSV file.

## Features

- **Main page and workshop date setup** — Provides the public main page at / and the owner's workshop date configuration page at /admin/dates so that workshop dates are stored as owner-entered data rather than hardcoded.

## Asked for, but not in it

- **Public workshop sign-up with capacity limit**: These checks still failed after 6 repair rounds: - F1.3 When no workshop dates have been saved yet, a visitor opening / sees a message stating that no dates are currently open: page.waitForText('#message', …) waited for "no dates are currently open": the element <p id="message"> shows instead: "No dates are currently open". The page / shows: "Pottery Workshop Pottery Workshop Sign-Up No dates are currently open Reserve Your Place Nam - F2.2 A visitor who submits / without a name, without selecting a date, or with neither an e-mail address nor a phone number sees an inline error identifying what is missing, and no sign-up is stored: page.waitForText('body', …) waited for "name": the element <body> shows instead: "Pottery Workshop Pottery Workshop Sign-Up Morning Session - 8 of 8 available Afternoon Session - 8 of 8 available Evening Session - 8 of 8 available Reserve Your Place Name Email
- **Owner sign-up list and removal**: it needs F2, which is missing
- **CSV export of sign-ups**: it needs F2 and F3, which are missing

## Requirements

Node.js 22.16 or newer (but not 23). No packages to install.

## Run

```bash
npm start
```

Then open http://localhost:3000 . Set the `PORT` environment variable to use another port.

## Test

```bash
npm test
```

## Files

- `public/admin/dates.html` — F1 Main page and workshop date setup
- `public/admin/dates.js` — F1 Main page and workshop date setup
- `public/index.html` — F1 Main page and workshop date setup
- `public/main.js` — F1 Main page and workshop date setup
- `public/style.css` — F1 Main page and workshop date setup
- `src/features/01-workshops.js` — F1 Main page and workshop date setup
- `test/01-workshops.page.test.js` — F1 Main page and workshop date setup
- `test/01-workshops.test.js` — F1 Main page and workshop date setup

The other files are the tested foundation "Web service on a tested foundation (Node.js server + browser front end + database)". Its own tests are part of `npm test`.

## Who wrote what

| Lines written by | Server code | Page scripts | Pages and styles | Tests | Other | Together |
|---|---|---|---|---|---|---|
| gemini/gemini-3-flash-preview | 76 | 0 | 311 | 73 | 0 | 460 |
| gemini/gemini-3.5-flash | 0 | 40 | 0 | 67 | 0 | 107 |
| gemini/gemini-flash-lite-latest | 0 | 40 | 0 | 0 | 0 | 40 |
| The tested foundation (delivered, no model wrote it) | 5208 | 363 | 17 | 5022 | 357 | 10967 |

## Assumptions

- The tested node-web-service foundation already handles owner sign-in, session management, login rate limits (with device cookie and IPv6 network scoping), central CSRF/origin checks on state-changing routes, and security headers (CSP without unsafe-inline, appropriate Referrer-Policy).
- Workshop dates are free-form text labels entered by the owner (up to 3 slots) so no business dates are hardcoded; clearing a slot that already has sign-ups is refused until those sign-ups are removed.
- Visitors may provide an e-mail address, a phone number, or both; at least one valid contact field is required.
- Because no default country is configured and no SMS service is used, phone numbers without a country prefix (+, 00, or 011) are refused with an example, and accepted numbers are stored normalized with a leading + (00/011 replaced by + and formatting spaces/hyphens/parentheses removed).
- Duplicate contact entries are permitted up to the 8-place limit so a visitor can register more than one participant using the same e-mail or phone.
- Capacity enforcement uses a single atomic database transaction / conditional INSERT checking COUNT(*) < 8 to prevent overbooking under concurrent submissions.
- CSV formula neutralization prefixes any cell starting with =, +, -, or @ (other than plain numbers like -12.50) with a single quote, which also safely prefixes normalized + phone numbers when opened in spreadsheets.
- HTML templates escape all dynamic values by default, and no visitor-supplied text is used in the CSV download filename.

---

Built by AutoForge. **Verified in part (1 of 4 features). This project is not verified**: 3 features are missing: F2 Public workshop sign-up with capacity limit, F3 Owner sign-up list and removal, F4 CSV export of sign-ups — read `FORGE_REPORT.md` before relying on it.
