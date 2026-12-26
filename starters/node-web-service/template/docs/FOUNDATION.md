# The foundation of this project

This project was not written from nothing. The files in `lib/`, `server.js`, `public/lib/` and `test/foundation/`
are a finished foundation: the parts of a web application that are dangerous to get wrong. They come from a website that
was attacked by reviewers on purpose, and each protection here has a test that fails without it.

The project itself is in `src/`, `public/` and `test/*.test.js`. Change those freely. Change the foundation only with
its tests running: `npm test`.

## What each file does

| File | Job |
| --- | --- |
| `server.js` | Reads the settings, starts the service, stops it cleanly |
| `lib/service.js` | `createService()`: puts the parts together. The project imports everything from here |
| `lib/router.js` | Finds the handler for a request. Checks origin, sign-in, token and the general limit before any handler runs |
| `lib/body.js` | Reads JSON and form data, at most 100 kB |
| `lib/files.js` | Serves `public/` and nothing outside of it |
| `lib/security.js` | Headers, cookies, address of the visitor, limits, requests from other websites |
| `lib/auth.js` | The owner's password, sessions and the limits for guessing |
| `lib/database.js`, `lib/migrations.js` | One SQLite file (`data/app.db`), migrations, transactions |
| `lib/validate.js`, `lib/phone.js` | Rules for what people type |
| `lib/reply.js`, `lib/text.js` | Prepared answers, downloads, HTML and CSV text |
| `lib/errors.js`, `lib/log.js`, `lib/settings.js` | Errors for visitors, log lines, environment and `.env` |
| `lib/testing.js`, `lib/test-hooks.js` | Starts the real service for a test, with a movable clock. When an unexpected error of the service answers a test's request (status 500), the request fails with what the service logged, so that a failing test names the cause and not only the status; a test that causes such an error on purpose starts its service with `quiet: true`. A 500 that a route answers itself, with `reply` or `HttpError`, is an answer like any other |
| `lib/browser-testing.js` | `openBrowser(t)`: uses a page in a real browser, see "Pages in a browser". Its parts: `browser-program.js` finds, starts and ends the browser, `browser-page.js` holds the actions, `browser-in-page.js` is what runs inside the page, `browser-watch.js` is the connection and records the errors |
| `lib/reset-password.js` | `npm run reset-password` |
| `public/lib/api.js` | For the pages: `api()`, `el()`, `showFieldErrors()` |
| `public/lib/sign-in.html`, `sign-in.js` | Uses the one-time link of `npm run reset-password`, then opens `/admin.html` |
| `test/foundation/project-pages.test.js` | Checks the pages of the project: nothing that the browser would block, also in scripts and style sheets, no file or address that does not exist, every element that a script looks up by its id is in a page that runs the script, and every address that a script calls with `api()` or `fetch()` is a route of the service with that method. Only what is certain is reported. When a script of a page gives an element an id that is worked out while it runs, or a route makes a page with the same script, ids are left alone; of an address, a part that is worked out is compared only when it stands between two slashes or at the end |
| `test/foundation/project-routes.test.js` | Calls every route of the project once, as a visitor or, for the owner's routes, as the owner, with nothing or an empty body. Whatever the route answers is right, except an error of its own (status 500 that the code did not choose): then the test fails with what the service logged. It exists because a project's own tests may check its functions and never call a route |
| `test/foundation/project-pages-browser.test.js` | Opens every HTML page in `public/` in a browser and fails when one has an uncaught error, an error in the console, something that the security policy refused, a file of its own that did not load, or a request that was answered with 500 or more. The owner's pages are used after signing in as well |

## Pages in a browser

The tests of the server cannot see that a page shows the wrong part. `lib/browser-testing.js` therefore uses the pages
in a Chrome, Edge, Chromium or Brave that is installed already. Nothing is downloaded, and no package is needed.

```js
const page = await (await openBrowser(t)).open(site, '/index.html'); // site: from startTestService
await page.fill('#name', 'Ann');            // also dates ('2026-05-31') and numbers
await page.select('#day', 'Monday');        // the value or the text of an option
await page.check('#agree');                 // page.check('#agree', false) takes the tick away
await page.click('#send');                  // page.click('button', 'Send'): the one that shows this text
await page.waitForText('#message', 'Thank you');
```

`waitForVisible`, `waitForHidden`, `text`, `isVisible`, `open('/other.html')` and `errors` are there as well. An action
waits up to 4 seconds until it is possible: the element exists, is visible, enabled and not covered. After a click it
waits until the page has finished loading. A failure names the selector and what the page showed instead. When the page
does not answer at all, for example in an endless loop, the action fails after 5 seconds. Questions of `confirm()` are
answered with yes, links for a new window open in the same one, and downloads are refused. The browser reaches only
`127.0.0.1`. Every `browser.open` is a new visitor with cookies of its own.

`page.signInAsOwner()` goes the way of the owner: it types the password into the visible password field, clicks the
button of that form, and fails unless `POST /api/admin/login` succeeds **and** the password field disappears. With
`{ form: false }` it only gives the browser a session and loads the page again.

In the check of all pages, a page belongs to the owner when it asks a route under `/api/admin/` and is refused with 401,
or when it shows a password field and loads a script that names `/api/admin/login`. That 401 is no error. Such a page is
signed in through its form when it shows a password field, otherwise with a session.

**Which browser.** The program that `AUTOFORGE_BROWSER` names, then `CHROME_PATH`, then the usual places: the program
folders on Windows, `/Applications` on macOS, on Linux the `PATH`, `/snap/bin` and what Playwright has downloaded. One
that does not exist or does not start is passed over. With `AUTOFORGE_BROWSER_SEARCH=off` only the two variables count.
It runs without a window, in a temporary profile that is removed afterwards, and in its sandbox, except for root on
Linux, where Chromium has none.

**Without a browser** these tests are skipped, never passed: the report says `# SKIP no Chrome, Edge or Chromium is
installed` (`NO_BROWSER_REASON`), and `npm test` still succeeds. Then nobody has checked the pages in a browser. When one
is installed but does not start, the reason goes on with what it printed. A skipped test ends with an error that says
"Skipped, not failed", which some reports of Node.js list although it does not count.

## Lessons that are built in

| Lesson | How |
| --- | --- |
| `csrf-check-on-every-changing-route` | The router refuses changes from other websites and, once the owner is signed in, changes without the token. A GET of the owner changes nothing: the database refuses it, and links from other websites to these addresses are refused as well. No route has to remember it |
| `login-limits-need-both-sides` | 5 guesses a minute per address, 15 per large IPv6 network, 40 in total. A browser in which the owner signed in before has only its own limit of 10, and the link from `npm run reset-password` has none, so nobody can lock the owner out |
| `recheck-password-before-session` | A sign-in that overlaps a password change opens no session |
| `cookies-reach-every-port` | The cookie holds only a random session id, the database only its hash. Its name differs per project. Signing out ends it on the server |
| `private-files-get-private-modes` | The data folder has mode 0700 and the database files 0600. On Windows file modes have no effect: keep the folder inside your user folder |
| `encode-for-the-place-of-output` | `el()` for pages, `escapeHtml()` for HTML from the server, `csvFile()` without formulas (see below), log lines without line breaks, and a content security policy behind it |
| `typed-numbers-need-a-country-code` | A local phone number is completed when `DEFAULT_COUNTRY` is set, otherwise refused with advice |
| `drop-the-trunk-zero` | `+44 07911 …` becomes `+447911…`; Italian numbers keep their zero |

## Limits for visitors

All public routes that change something share a general limit: 100 requests in 10 minutes from one address, or 300 from
a large IPv6 network, so at most 600 (1800) an hour. Reading is not limited, and the signed-in owner is not counted. It
only keeps a forgotten route from being filled within minutes; a `limiter` of the project is stricter and comes on top.
If many people send through one sender, such as a payment provider that calls a webhook, give that route a number of its
own: `router.post('/hooks/pay', handler, { limit: 5000 })`. In tests, requests without `ip` are not counted.

## Downloads for spreadsheets

`csvFile()` puts an apostrophe before text that a spreadsheet would run as a formula: at the start of a cell, and after
a semicolon, comma, tab or line break inside of it. So typed text stays text also in a program that splits the file at
semicolons or tabs instead of commas, as many spreadsheets in Europe do. This was checked with LibreOffice; Excel and
Google Sheets begin a formula with the same signs. Numbers, also negative ones, and phone numbers without spaces stay as
they are. In a typed list with hyphens, each line gets an apostrophe; so does a number with a sign that stands in the
middle of a typed text before a comma, which may be a decimal sign there.

## What the project must still take care of

- A stricter limit on every public route that stores something, sends something or costs money. A `limiter` counts per
  address; a large IPv6 network gets three allowances.
- Who may see what. Data about people belongs behind `router.admin`. A code or link opens one record only.
- Typed contact details are claims: never add them to an existing record, and do not reveal which addresses are known.
- SQL with placeholders; typed text shown with `el()` or `textContent`.
- Deleting data about a person when asked, and saying on the site what is stored.
- Backups. Stop the service and copy the data folder, or run `VACUUM INTO 'copy.db'` with an SQLite tool while it runs.
  Copying `app.db` alone from a running service can lose the newest changes.

The foundation has no user accounts for visitors, no e-mail, no uploads and no live connections. One owner signs in.
Limits are kept in memory: they start afresh after a restart and are not shared between several running copies.

## Putting it on the internet

1. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`. Without it, the first start generates a password and prints
   it once. It stays in the log, so choose your own after signing in; until then, sign-in answers `generated: true`.
   Once there is a password, `ADMIN_PASSWORD` is not used any more, and the start says so.
2. Put a proxy with https in front of the service and leave `HOST` at `127.0.0.1` when both run on one computer. With
   Caddy the whole configuration is:

   ```
   example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

3. Set `TRUST_PROXY=1`. Without it all visitors look like one address and share one limit; the log says so. Do not set
   it when the service can also be reached without the proxy: then visitors can invent addresses. The number says how
   many proxies a request passes, internal ones included: behind a content network and Caddy set `2`, or name the header
   that carries the visitor's address. With a number that is too small, visitors share one limit; with one that is too
   large, they can invent addresses.
4. If the proxy changes the `Host` header and forms are refused with "did not come from a page of this site", set
   `PUBLIC_URL` to the address people use.
5. The data folder must survive updates. In a container, put it on a volume and set `DATA_DIR`.

## The password is lost, or strangers use up all sign-in attempts

Run `npm run reset-password` in the project folder on the server, with the same settings as the service. The service can
keep running. The command sets a new password, signs everybody out and prints a link. The link signs in once, within 15
minutes, and works even while strangers use up all attempts, because no limit stands before it. Then choose your own
password. A browser in which you signed in before is not affected by the attempts of others.

## Changing the data

`migrations` in `src/app.js` is a list of SQL texts. Each runs once, completely or not at all. To change a table, add a
new text at the end. Never edit one that has run: the service then does not start and says which one it is.

- While you are developing, stop the program and delete the data folder.
- With real data, put back the old text and add the change as a new text at the end.

The foundation never renames, moves or deletes a database by itself.

SQLite can add a column with `ALTER TABLE … ADD COLUMN …`. For other changes rebuild the table in one migration:

```sql
CREATE TABLE notes_new (id INTEGER PRIMARY KEY, text TEXT NOT NULL, mood TEXT, created_at INTEGER NOT NULL) STRICT;
INSERT INTO notes_new SELECT id, text, NULL, created_at FROM notes;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;
```

Dropping a table drops its indexes and triggers too, also a UNIQUE index that keeps something from being booked twice.
Create its indexes and triggers again at the end of the same migration. If one is missing afterwards, the log names it.

Rows of other tables that refer to it stay. A migration that makes a row refer to nothing is undone, and the message
names the table. Rows that referred to nothing before, for example after changes with an SQLite tool, stop no migration;
the log says how many there are and in which table. Write no `BEGIN` or `COMMIT`: every migration is a transaction
already.
