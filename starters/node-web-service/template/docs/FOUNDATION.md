# The foundation of this project

This project was not written from nothing. The files in `lib/`, `server.js`, `public/lib/api.js` and `test/foundation/`
are a finished foundation: the parts of a web application that are dangerous to get wrong. They come from a website that
was attacked by reviewers on purpose, and each protection here has a test that fails without it.

The project itself is in `src/`, `public/` and `test/*.test.js`. Change those freely. Change the foundation only with
its tests running: `npm test`.

## What each file does

| File | Job |
| --- | --- |
| `server.js` | Reads the settings, starts the service, stops it cleanly |
| `lib/service.js` | `createService()`: puts the parts together. The project imports everything from here |
| `lib/router.js` | Finds the handler for a request. Checks origin, sign-in and token before any handler runs |
| `lib/body.js` | Reads JSON and form data, at most 100 kB |
| `lib/files.js` | Serves `public/` and nothing outside of it |
| `lib/security.js` | Headers, cookies, address of the visitor, limits, requests from other websites |
| `lib/auth.js` | The owner's password, sessions and the limits for guessing |
| `lib/database.js` | One SQLite file (`data/app.db`), migrations, transactions |
| `lib/validate.js`, `lib/phone.js` | Rules for what people type |
| `lib/reply.js`, `lib/text.js` | Prepared answers, downloads, HTML and CSV text |
| `lib/errors.js`, `lib/log.js`, `lib/settings.js` | Errors for visitors, log lines, environment and `.env` |
| `lib/testing.js`, `lib/test-hooks.js` | Starts the real service for a test, with a movable clock |
| `lib/reset-password.js` | `npm run reset-password` |
| `public/lib/api.js` | For the pages: `api()`, `el()`, `showFieldErrors()` |

## Lessons that are built in

| Lesson | How |
| --- | --- |
| `csrf-check-on-every-changing-route` | The router refuses changes from other websites and, once the owner is signed in, changes without the token. No route has to remember it |
| `login-limits-need-both-sides` | 5 guesses a minute per address, 15 per large IPv6 network, 40 in total. A browser in which the owner signed in before has its own allowance, and the password from `npm run reset-password` needs none, so nobody can lock the owner out |
| `recheck-password-before-session` | A sign-in that overlaps a password change opens no session |
| `cookies-reach-every-port` | The cookie holds only a random session id, the database only its hash. Its name differs per project. Signing out ends it on the server |
| `private-files-get-private-modes` | The data folder has mode 0700 and the database files 0600. On Windows file modes have no effect: keep the folder inside your user folder |
| `encode-for-the-place-of-output` | `el()` for pages, `escapeHtml()` for HTML from the server, `csvFile()` without formulas, log lines without line breaks, and a content security policy behind it |
| `typed-numbers-need-a-country-code` | A local phone number is completed when `DEFAULT_COUNTRY` is set, otherwise refused with advice |
| `drop-the-trunk-zero` | `+44 07911 …` becomes `+447911…`; Italian numbers keep their zero |

## What the project must still take care of

- A limit on every public route that stores something, sends something or costs money. A `limiter` counts per address;
  a large IPv6 network gets three allowances.
- Who may see what. Data about people belongs behind `router.admin`. A code or link opens one record only.
- Typed contact details are claims: never add them to an existing record, and do not reveal which addresses are known.
- SQL with placeholders; typed text shown with `el()` or `textContent`.
- Deleting data about a person when asked, and saying on the site what is stored.
- Backups. Stop the service and copy the data folder, or run `VACUUM INTO 'copy.db'` with an SQLite tool while it runs.
  Copying `app.db` alone from a running service can lose the newest changes.

The foundation has no user accounts for visitors, no e-mail, no uploads and no live connections. One owner signs in.
Limits are kept in memory: they start afresh after a restart and are not shared between several running copies.

## Putting it on the internet

1. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`. Without it, the start prints a generated password until
   somebody has signed in once.
2. Put a proxy with https in front of the service and leave `HOST` at `127.0.0.1` when both run on one computer. With
   Caddy the whole configuration is:

   ```
   example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

3. Set `TRUST_PROXY=1`. Without it all visitors look like one address and share one limit; the log says so. Do not set
   it when the service can also be reached without the proxy: then visitors can invent addresses. If the proxy itself
   stands behind another one, such as a content network, set `2`, or name the header that carries the visitor's address.
4. If the proxy changes the `Host` header and forms are refused with "did not come from a page of this site", set
   `PUBLIC_URL` to the address people use.
5. The data folder must survive updates. In a container, put it on a volume and set `DATA_DIR`.

## The password is lost, or strangers use up all sign-in attempts

Run `npm run reset-password` in the project folder on the server, with the same settings as the service. It prints a new
password and signs everybody out. The service can keep running. This password works even during an attack; sign in and
choose your own afterwards.

## Changing the data

`migrations` in `src/app.js` is a list of SQL texts. Each runs once. To change a table, add a new text at the end, and
never edit one that has run on real data: the service then refuses to start and says so. While the database holds nothing
yet, an edited migration simply starts a new database, and the old file stays as `app.db.unused-…`.
