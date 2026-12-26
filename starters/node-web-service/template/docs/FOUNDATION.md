# The foundation of this project

This project was not written from nothing. The files in `lib/`, `server.js`, `public/lib/` and `test/foundation/`
are a finished foundation: the parts of a web application that are dangerous to get wrong. They come from a website that
was attacked by reviewers on purpose, and each protection here has a test that fails without it.

The project itself is in `src/features/`, other files in `src/`, `public/` and `test/*.test.js`. Change those freely.
Change the foundation, which includes `src/app.js`, only with its tests running: `npm test`.

## Features

The project grows by features. Each one is a file `src/features/NN-name.js`; `NN` are two digits. `src/app.js` finds
them, takes them in order of their numbers and starts the service. To add a feature, add a file: nothing else changes.

```js
export const feature = {
  migrations: [SQL],                                        // run once each, in this order
  routes({ router, db, limiter, now, log, outside }, env) { router.get('/api/orders', …); },   // may be async
  pages: [{ address: '/orders.html', title: 'Order' },      // links of the navigation
    { address: '/admin-orders.html', title: 'Orders', owner: true }],   // only for the signed-in owner
  widgets: ['/chat-widget.js'],                             // scripts that run on every page
};
```

All four may be left out. A later feature uses the tables of an earlier one and imports what its file exports. The start
stops, with a sentence that names the file and says what to write, when two files have the same number, a file has no
number, `feature` is missing or has a member that nothing uses, a page or widget has no file in `public/`, a page is
listed twice, or `routes` or a migration fails. Without any feature the foundation starts and serves `public/`.

**What pages share.** Every page loads `/lib/site.js` and has `<nav id="site-nav"></nav>`. The script fills it with the
links from `GET /api/site`, which answers `{ signedIn, pages, widgets }` and names the owner's pages only to the signed-in
owner, adds the button to sign out, and runs the widgets as modules. A page that leaves one of the two out fails
`project-pages.test.js`.

**Pages of the owner.** `import { ownerReady } from './lib/site.js'; await ownerReady();` before the first request to
`/api/admin/…`. While nobody is signed in the page shows its first heading and a sign-in form in place of its content.
After the sign-in the form is removed, the content is back and the promise is resolved. While the password that the
program printed is still in use, a form to choose another one stands under the heading. The ids are `owner-sign-in`,
`owner-password`, `owner-new-password`, `owner-current`, `owner-new` and `site-sign-out`. This hides the page, it does not
protect anything: what only the owner may see comes from `router.admin`. Nothing links to the owner's pages for a
stranger; put a link into the footer of the first page, or keep the address as a bookmark.

**Addresses.** Every route of a feature begins with `/api/`, those of the owner with `/api/admin/`; another one stops the
start. Routes win over files, so `/:code` would hide every page and style sheet. Pages are files in `public/`. For a page
about one thing write one file, `/show.html?id=5`, whose script reads `location.search` and asks `/api/…`.

## What each file does

| File | Job |
| --- | --- |
| `server.js` | Reads the settings, starts the service, stops it cleanly |
| `src/app.js`, `lib/features.js` | Find, check and start the features |
| `lib/service.js` | `createService()`: puts the parts together. The project imports everything from here |
| `lib/router.js` | Finds the handler for a request. Checks origin, sign-in, token and the general limit before any handler runs |
| `lib/body.js` | Reads JSON and form data, at most 100 kB |
| `lib/files.js` | Serves `public/` and nothing outside of it |
| `lib/security.js` | Headers, cookies, address of the visitor, limits, requests from other websites |
| `lib/auth.js` | The owner's password, sessions and the limits for guessing |
| `lib/database.js`, `lib/migrations.js` | One SQLite file (`data/app.db`), migrations, transactions |
| `lib/validate.js`, `lib/phone.js` | Rules for what people type |
| `lib/keep-data.js`, `lib/keep-rules.js` | What a feature may do to stored data, see "Changing the data" |
| `lib/visitor-id.js` | The id of a browser: gives it, and keeps it out of requests, answers and the log |
| `lib/outside.js`, `lib/internet.js` | `outside()`: asks another service, see below |
| `lib/reply.js`, `lib/text.js` | Prepared answers, downloads, HTML and CSV text |
| `lib/errors.js`, `lib/log.js`, `lib/settings.js` | Errors for visitors, log lines, environment and `.env` |
| `lib/testing.js`, `lib/test-hooks.js` | Starts the real service for a test, with a movable clock. When an unexpected error of the service answers a test's request (status 500), the request fails with what the service logged, so that a failing test names the cause and not only the status; a test that causes such an error on purpose starts its service with `quiet: true`. A 500 that a route answers itself, with `reply` or `HttpError`, is an answer like any other |
| `lib/browser-testing.js` | `openBrowser(t)`: uses a page in a real browser, see "Pages in a browser". Its parts: `browser-program.js` finds, starts and ends the browser, `browser-page.js` holds the actions, `browser-in-page.js` is what runs inside the page, with `browser-beside.js` for `beside`, `browser-watch.js` is the connection and records the errors |
| `lib/reset-password.js` | `npm run reset-password` |
| `lib/describe.js`, `lib/record.js`, `lib/html.js` | For AutoForge: what the project consists of, see "The map and the record" |
| `public/lib/api.js` | For the pages: `api()`, `el()`, `showFieldErrors()` |
| `public/lib/site.js` | For the pages: navigation, widgets, `ownerReady()` |
| `public/lib/sign-in.html`, `sign-in.js` | Uses the one-time link of `npm run reset-password`, then opens the first page of the owner that a feature names |
| `test/foundation/project-pages.test.js` | Checks the pages of the project: nothing that the browser would block, also in scripts and style sheets, no file or address that does not exist, every element that a script looks up by its id is in a page that runs the script, and every address that a script calls with `api()` or `fetch()` is a route of the service with that method. Every page has what all pages share, and every page and widget of a feature is there. Only what is certain is reported. When a script of a page gives an element an id that is worked out while it runs, or a route makes a page with the same script, ids are left alone; of an address, a part that is worked out is compared only when it stands between two slashes or at the end |
| `test/foundation/project-data.test.js` | For each feature a database is made with the features before it and rows in every table: two that are alike as far as no UNIQUE rule forbids it, one with nothing in what may be empty, for each column two that have only this value in common and two that differ only in it, one with the texts in capital letters, and one for each value that a CHECK lists. Then the migrations of the feature run. They must succeed, no table may have fewer rows or have lost a column, and each still takes such rows. At last the service is started once with all features on a filled database: again nothing may be gone, and every stored row must have the values it had; new rows are fine. The report has a line `NOTE: …` for a table that a migration uses and whose rules refused every row, and for a start that failed in code of the project that could not read the invented rows. AutoForge shows it with the step; it fails nothing |
| `test/foundation/project-routes.test.js` | Calls every route of the project once, as a visitor or, for the owner's routes, as the owner, with nothing or an empty body. Whatever the route answers is right, except an error of its own (status 500 that the code did not choose): then the test fails with what the service logged. Other services cannot be reached meanwhile. It exists because a project's own tests may check its functions and never call a route |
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
await page.click('button', 'Delete', { beside: 'Ann' });   // the only one in the entry that shows Ann
await page.waitForText('#message', 'Thank you');
```

`waitForVisible`, `waitForHidden`, `text`, `isVisible`, `open('/other.html')` and `errors` are there as well. An action
waits up to 4 seconds until it is possible: the element exists, is visible, enabled and not covered, and scrolls to it.
Visible means that a person can see it, if need be after scrolling: not in a closed `<details>`, a hidden or folded parent
(`max-height: 0`), cut off, under something with a background, or outside of the page; the message says which. A text is
found as it is read and as it is written, so `text-transform` changes nothing; `text` returns it as it is written.
The words must be there as written, except that the first letter may be a capital or not where the words begin the
text or a sentence: "No dates are open." is the message "no dates are open", and "Deleted" is not in "could not be
deleted". The text of a button and `beside` prefer whole words: when one entry shows "Ann", "Annabel" is not meant.

Gone is more than not visible. `waitForTextGone` and `waitForHidden` pass when the element or the text was removed, has
`hidden`, `display: none` or `visibility: hidden`, is in a closed `<details>`, or is empty. What is only covered, folded, cut
off, transparent or out of view is still in the page, and the message says so: a message that lies over an entry has not
deleted it. For a folded panel ask `isVisible`.

With `beside` the parts of one entry belong together: what stands in the same `li`, `tr`, `article` or other repeated element
as the text is pressed, whatever other entries hold. Nothing is pressed when two fit there, or when the only one is in the
entry of something else. An `li` inside of an `li` is an entry of its own, as is an `article` in an `article`. So are parts that look
alike, each with a text of its own, when a heading or another text stands before them (a day with its bookings) or when they
stand in one table cell. In plain `div`s or
`p`s that stand alone, with a text beside the button, nobody can tell parts from entries: use a list. After a click the action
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
It runs without a window, in a temporary profile `bt-…` that is removed afterwards, and in its sandbox, except for root on
Linux, where Chromium has none. When a test was killed, the next start removes the profile it left. Chromium on Linux needs
a short path: when `TMPDIR` is long, the profile is in `/tmp`.

**Without a browser** these tests are skipped, never passed: the report says `# SKIP no Chrome, Edge or Chromium is
installed` (`NO_BROWSER_REASON`), and `npm test` still succeeds. Then nobody has checked the pages in a browser. When one
is installed but does not start, the reason goes on with what it printed. A skipped test ends with an error that says
"Skipped, not failed", which some reports of Node.js list although it does not count.

**A field that an answer does not have.** While a test runs, a script that reads such a field of an answer of `api()` gets
an error that names those it has: `the answer of GET /api/admin/me has no field authenticated; it has: signedIn, csrf`.
It is in `page.errors` also when the script catches it. Send `null` for a value that is missing: `undefined` is left out
of JSON. `await`, `JSON.stringify`, `in`, copying, adding fields and an index after the end of a list work as usual. A
page learns that it is under test from the header `X-Under-Test`, which only `lib/router.js` sends, and only when the
service was started with the hooks of `lib/testing.js`. Those travel under a symbol that no environment can hold, a
feature gets its `env` without it, and the router takes the header out of what a handler returns. So a deployed site
never sends it, and there reading such a field gives `undefined`, as always.

## The id of a browser

Every browser gets a random id in the cookie `visitor_…`, and each handler gets it as `visitor`: for a cart, a chat or
"only once per person" without a sign-in. The cookie comes with the first page, or with the answer of a route whose
handler reads `visitor`. It is HttpOnly, so no script can read it, SameSite=Lax, and Secure when the visitor uses https
(`TRUST_PROXY` has to be set for that). It lasts a year. Whoever knows the id is this visitor: use it only to
find the rows of this visitor, never send it to a page and never put it into an address. An answer that contains the id of
the visitor who asks is not sent: status 500, and the log says what to do. The same is true for the id of another visitor
that was given out since the start, except in the answers of `router.admin`. In a test the request fails with that cause.
A request that brings such an id in its body, query, address, a header or another cookie is answered with 400 before a
handler runs, on routes of the owner too, and the log says so once for each route. So no stored text holds an id and stops an answer. When
the owner has to name a visitor, for example to answer in a chat, give the chat a number of its own and send that.
To mark a visitor's own rows, select `visitor = ? AS mine`. The log shows `[hidden]` in place of the id. It says nothing about who a person is; clearing the cookies gives a new one, so it is no
limit against people who want to get around it. Say on the site that such a cookie is used. In a test, requests with the
same `cookieJar: new CookieJar()` come from one browser.

## Asking other services

`outside(url, { method, headers, body })` is the one way to ask another service, for example to send a message:

```js
const { status, json, text } = await outside('https://api.example.com/messages', {
  headers: { Authorization: `Bearer ${env.MESSAGES_KEY}` }, body: { to, text },
});
```

Only `https`, at most 10 seconds and 1 MB of answer, no redirects. An object is sent as JSON, a text or `URLSearchParams`
as it is; with a body the method is POST. A status such as 400 is an answer and no error, so check `status`; `json` is null
when the answer is no JSON. When the service cannot be reached, `outside` throws an `HttpError` with status 502 and a
sentence for the visitor; the log names the host and the cause, without path and query. Store first and ask then, so that
nothing is lost, and never take the address from what a visitor typed. This computer and private networks are not asked,
whatever a name leads to or however a number is written: that is a 502 as well, and the log says why. A header with a line
break, as in a key that was pasted badly, is refused before anything is sent, and its value is never logged.

In a test nothing leaves the computer. A test says what the service answers:

```js
site.outside('https://api.example.com/', ({ method, url, headers, body }) => ({ status: 200, json: { id: 1 } }));
site.outside('https://api.example.com/', null);      // it cannot be reached
assert.equal(site.outsideCalls[0].body.to, '+15550100200');   // { method, url, body } of every call
```

The longest address that fits counts. A call that nothing answers fails the request of the test, also when the handler
catches the error, unless the service was started with `quiet`. Such tests show what the project sends, and not that the
real service accepts it: try that once with a real key.

## The map and the record

`node lib/describe.js` starts the service on an empty temporary folder and prints one line of JSON: `routes`
(`{ method, pattern, admin, takes, answer }`, those of the foundation included), `tables` (`{ name, columns }`), `pages`
(`{ address, title, owner, ids, fields, scripts }`) and `features` (`{ number, file, pages, widgets }`). What the project
itself prints goes to the error output. When the project does not start, the exit code is 1 and the reason is there.

With `TEST_RECORD=<folder>` the tests of the project (not those in `test/foundation/`) leave a file `*.jsonl` for each
process, with one line for every answer of a route: `{ method, pattern, status, fields, takes }`. `fields` is a text with the
names of the fields and never a value: `{ id, code }`, `[{ id, name }]`, `{ orders: [{ id }], total }`; `[]` is a list
without entries or of texts and numbers, `{ … }` an object whose names are data. `page: true` is added when a page in a
browser asked. `takes` names in the same way what was sent, in the body or the address, by a request that was answered
with 200 to 399. `lib/testing.js` reads the variable when it is loaded and takes it out of the environment. Given such a
folder, `describe.js` fills in `answer` and `takes` with the fullest successful one of each.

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
own: `router.post('/api/hooks/pay', handler, { limit: 5000 })`. In tests, requests without `ip` are not counted.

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

The foundation has no user accounts for visitors, no uploads and no live connections, and sends no e-mail by itself. One
owner signs in. Limits are kept in memory: they start afresh after a restart and are not shared between several running copies.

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

`migrations` of a feature is a list of SQL texts. Each runs once, completely or not at all. The database knows a migration
by the number of its feature and its place in the list, such as 02 and 1. So a feature that is added later, or gets one
more text, never changes the number of another, and a file may get another name but never another number. To change a
table, add a new text at the end of the list, or in a later feature. Never edit one that has run: the service then does
not start and says which one it is.

- While you are developing, stop the program and delete the data folder.
- With real data, put back the old text and add the change as a new text at the end.

The foundation never renames, moves or deletes a database by itself.

**A migration of a feature only adds**, because the site may be in use: it can `CREATE` tables, indexes, views and triggers,
`ALTER TABLE … ADD COLUMN`, `INSERT` and `UPDATE`. A new column is optional or has a `DEFAULT`, or there would be no value
for the rows that are stored already. `DROP`, `DELETE`, `RENAME`, `INSERT OR REPLACE`, `PRAGMA`, `ATTACH` and `VACUUM` are
refused, and so is a migration after which a table has fewer rows.

**It makes no rule for a table of an earlier feature**: no UNIQUE index, and no trigger that refuses, changes or deletes its rows.
The rows that are stored may break it. A trigger may write into tables of its own feature. For what a new column cannot do,
make a new table and leave the old one. Two stored rows can be alike, or be two orders of one customer that differ in
everything but the e-mail (`SELECT DISTINCT email, name` gives both), and optional fields can be empty, so a copy into a
column that is UNIQUE or NOT NULL says what happens then:

```sql
ALTER TABLE notes ADD COLUMN mood TEXT NOT NULL DEFAULT 'calm';
ALTER TABLE notes ADD COLUMN day TEXT;
UPDATE notes SET day = date(created_at / 1000, 'unixepoch');
CREATE TABLE customers (email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL) STRICT;
INSERT INTO customers SELECT email, created_at FROM orders WHERE email IS NOT NULL ON CONFLICT DO NOTHING;
```

**Nothing is deleted or rebuilt while the service starts.** `routes()` runs at every start. Until the service listens, `db`
refuses `DROP`, `ALTER`, `DELETE`, `REPLACE`, `DO UPDATE`, an `UPDATE` without `WHERE` or with one that is always true, and new
triggers and UNIQUE indexes. Delete inside a request, for example when the owner asks for it, and leave out expired rows when
you read: `WHERE expires_at > ?`.

**Nothing stored gets another value while the service starts**, or the opening hours that the owner has entered would be those
of the code again after every restart. A first value ends with `ON CONFLICT DO NOTHING`; an `UPDATE` that is needed once is
a migration.

A migration that makes a row refer to nothing is undone, and the message names the table. Rows that referred to nothing
before, for example after changes with an SQLite tool, stop no migration; the log says how many there are and in which
table. Write no `BEGIN` or `COMMIT`: every migration is a transaction already.
