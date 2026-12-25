The project starts with a finished, tested foundation. Use it; never rebuild it.
ALREADY THERE - do not plan, write or change: server.js, package.json, .gitignore, .env.example, everything in lib/,
public/lib/api.js, test/foundation/, docs/FOUNDATION.md. They do: start and stop, request bodies, routing, public
files, security headers, protection against other websites, limits, the database file, sign-in, reading of fields.
YOU WRITE: src/app.js, further src/*.js (one per feature), public/index.html with scripts and styles in public/,
test/<feature>.test.js. Nothing goes to data/: it is made at run time.

SERVER - import only from '../lib/service.js' (in src/) and node: built-ins; there are no packages.
- src/app.js exports createApp({ dataDir, env }): it calls createService, adds the routes, returns service.server and
  does not listen. Pass env on unchanged. admin: true when anything may be seen or changed by the owner only.
- createService({ dataDir, env, admin, migrations: [SQL, SQL] }) returns { server, router, db, limiter, log, now }.
- router.get, .post, .put, .patch, .delete(path, handler); a path may have parameters: '/api/notes/:id'.
  router.admin('GET', '/api/admin/notes', handler) is for the signed-in owner; the foundation checks the sign-in.
- handler({ params, query, body, ip, headers, admin }) returns an object or list (sent as JSON), a text (plain text)
  or reply(status, body, headers); nothing means 204. body is already read: JSON or form fields, at most 100 kB.
- To refuse: throw new HttpError(404, 'message for the visitor') or validationError({ field: 'what is wrong' }).
  The answer is { "error": { "message", "fields" } }. Other errors are logged and answered with 500: do not hide them.
- readFields(body, { name: rule }) checks all input and returns clean values; use it for params and query as well.
  Rules: field.text({ max, min, multiline }), field.email(), field.phone({ country: env.DEFAULT_COUNTRY }),
  field.integer({ min, max }), field.oneOf(['a', 'b']), field.yesNo({ mustBeYes }), field.date({ min, max }) as
  'YYYY-MM-DD'. All but yesNo take optional: true; an empty optional field is null.
- const limit = limiter('name', { max: 5, windowMs: 600_000 }); limit(ip) in a handler answers 429 when it is full.
- db.run(sql, ...values) returns { changes, lastInsertRowid }; db.get() one row or undefined; db.all() all rows;
  db.tx(() => { }) keeps all changes or none, never async. isUniqueViolation(err) recognises a UNIQUE clash.
- csvFile('name.csv', rows) is a download; escapeHtml(text) for HTML made on the server; now() for the time.

PAGES - public/index.html is '/', other files have their path. Only <script type="module" src="/x.js">: scripts and
styles inside the HTML, onclick attributes and other sites are blocked. No frameworks.
- Scripts are directly in public/ and import { api, el, showFieldErrors } from './lib/api.js' (with the leading dot).
  await api('POST', '/api/notes', { text }) returns the answer or throws an error with message, status and fields;
  showFieldErrors(form, error.fields) marks the inputs.
- el('li', { class: 'note', onclick: fn }, note.text, el('b', 'x')) builds an element. Values of a form:
  Object.fromEntries(new FormData(form)). Every input has a label and the name of its field.
- Owner's page: call an admin route; on error.status 401 show a password form for POST /api/admin/login { password }.
  Also there: POST /api/admin/logout, GET /api/admin/me, POST /api/admin/password { currentPassword, newPassword }.

TESTS - site.request(method, path, { body, ip, headers }) returns { status, headers, text, json }. Spread
await site.signInAsAdmin() into the options for the owner. site.clock.advance(ms) moves the time.

RULES THAT STAY YOUR JOB
- Every public route that stores something calls a limit after readFields, or one visitor can fill the list.
- Contact details typed by a visitor are claims, not proof: store them with this request, never add them to an
  existing record, and never tell whether an address is known already.
- A code or link opens only the one record it was made for; make it with randomBytes(16) from node:crypto.
- Data about people is read through router.admin only. Every list has a LIMIT, and pages when it can grow.
- SQL values only through ? placeholders, never inside the SQL text.
- Every table is STRICT and has created_at INTEGER NOT NULL (milliseconds). No table name begins with lib_.
- Show typed text with el() or textContent, never innerHTML, or it can run as a script.
- Never log or return passwords, keys or personal data that was not asked for. Keys come from env.
- Money is a whole number of cents. Messages say what the person can do.
- Named exports only; a module does nothing when it is imported; no process.exit(). Files under 200 lines.
- Test each feature: it works, wrong input is 400, a stranger gets 401 on owner routes, a full limit is 429.
COMPLETE EXAMPLE
```js
// src/app.js
import { createService } from '../lib/service.js';
import { addGuestbook, GUESTBOOK_SQL } from './guestbook.js';
export function createApp({ dataDir, env }) {
  const service = createService({ dataDir, env, admin: true, migrations: [GUESTBOOK_SQL] });
  addGuestbook(service);
  return service.server;
}
// src/guestbook.js
import { field, readFields, reply } from '../lib/service.js';
export const GUESTBOOK_SQL = `CREATE TABLE entries (id INTEGER PRIMARY KEY, text TEXT NOT NULL,
  created_at INTEGER NOT NULL) STRICT;`;
export function addGuestbook({ router, db, limiter, now }) {
  const limit = limiter('entries', { max: 1, windowMs: 60_000 });
  router.post('/api/entries', ({ body, ip }) => {
    const { text } = readFields(body, { text: field.text({ max: 1000, multiline: true }) });
    limit(ip);
    db.run('INSERT INTO entries (text, created_at) VALUES (?, ?)', text, now());
    return reply(201, { saved: true });
  });
  router.admin('GET', '/api/admin/entries', () => db.all('SELECT * FROM entries ORDER BY id DESC LIMIT 200'));
}
// test/guestbook.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
test('a visitor writes, only the owner reads', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const send = (text) => site.request('POST', '/api/entries', { body: { text } });
  assert.deepEqual([(await send('')).status, (await send('Hi')).status, (await send('Hi')).status], [400, 201, 429]);
  assert.equal((await site.request('GET', '/api/admin/entries')).status, 401);
  assert.equal((await site.request('GET', '/api/admin/entries', await site.signInAsAdmin())).json[0].text, 'Hi');
});
```
