The project starts with a finished, tested foundation. Use it; never rebuild it.
ALREADY THERE - do not plan, write or change: server.js, src/app.js, package.json, .gitignore, .env.example, lib/,
public/lib/, test/foundation/, docs/FOUNDATION.md. They do: routing, bodies, files, headers, limits, data, sign-in.
YOU WRITE: one src/features/NN-name.js per feature (NN: its number with two digits), its pages in public/ with a
script for each, test/NN-name.test.js (requests) and test/NN-name.page.test.js (pages in a browser). The first feature
also writes public/index.html, public/main.js and public/style.css, which all pages use. Never write to data/.
SERVER - import only from '../../lib/service.js', other files in src/ and node: built-ins; there are no packages.
- A feature module exports feature = { migrations: [SQL], routes({ router, db, limiter, now, log, outside }, env) { },
  pages: [{ address: '/orders.html', title: 'Order', owner: false }], widgets: ['/chat.js'] } and nothing else. pages:
  links of the navigation, owner: true only for the signed-in owner. widgets: scripts of every page.
- router.get, .post, .put, .patch, .delete('/api/notes/:id', handler). Every path begins with /api/; pages are files.
  router.admin('GET', '/api/admin/notes', handler) is for the signed-in owner; the foundation checks the sign-in.
- handler({ params, query, body, ip, visitor, headers, admin }) returns an object or list (sent as JSON), a text
  (plain text) or reply(status, body, headers); nothing means 204. body: JSON or form fields.
- To refuse: throw new HttpError(404, 'message for the visitor') or validationError({ field: 'what is wrong' }). The
  answer is { "error": { "message", "fields" } }. Other errors are logged and answered with 500: do not hide them.
- readFields(body, { name: rule }) checks all input and returns clean values; use it for params and query as well.
  Rules: field.text({ max, min, multiline }), field.email(), field.phone({ country: env.DEFAULT_COUNTRY }),
  field.integer({ min, max }), field.oneOf(['a', 'b']), field.yesNo({ mustBeYes }), field.date({ min, max }) as
  'YYYY-MM-DD'. All but yesNo take optional: true; an empty optional field is null.
- const limit = limiter('name', { max: 5, windowMs: 600_000 }); limit(ip) in a handler answers 429 when it is full.
- db.run(sql, ...values) returns { changes, lastInsertRowid }; db.get() one row or undefined; db.all() all rows. Each
  takes ONE statement, values only as ?. db.tx(() => { }): all changes or none, never async. isUniqueViolation(err).
- visitor: the secret id of the browser (cart, chat), only to find its rows. No page gets or sends it: use a row's id.
- await outside('https://…', { method, headers, body }) asks another service (never fetch) and returns { status, json,
  text }; an object as body is sent as JSON. When the service is not reached it throws, and the visitor reads that.
- csvFile('name.csv', rows) is a download; escapeHtml(text) for HTML made on the server; now() for the time.
PAGES - code and styles never go inside the HTML (<script> with code, <style>, style="", onclick=""): the site blocks
them. No frameworks, nothing of other websites. Every page loads /lib/site.js and has <nav id="site-nav"></nav>.
- public/index.html is '/', other files have their path. Scripts import from './lib/api.js' (with the leading dot).
  await api('POST', '/api/notes', { text }) returns the answer or throws an error with message, status and fields.
  Reading a field that the answer does not have is an error in the tests: send null for a value that is missing.
- el('li', { class: 'note', onclick: fn }, note.text, el('b', 'x')) builds an element; text goes in as a child. Every
  input has a label and the name of its field; showFieldErrors(form, error.fields) marks them.
- Owner's page: import { ownerReady } from './lib/site.js'; await ownerReady() before the first admin route. It shows
  the sign-in form until the owner is signed in. Write no password form and no sign-out button; nothing redirects.
TESTS - each statement of the specification has one test whose name begins with its id: test('F1.1 a visitor …'). Such
a file imports only node:test, node:assert/strict, node:crypto, ../lib/testing.js, ../lib/browser-testing.js and
../src/app.js. Compare single fields of an answer, never a whole answer: a later feature may add a field to it.
- site.request(method, path, { body, ip, headers }) returns { status, headers, text, json }. Spread await
  site.signInAsAdmin() into the options for the owner. site.clock.advance(ms) moves the time. One visitor over several
  requests: const cookieJar = new CookieJar() from ../lib/testing.js, given as { cookieJar } to each.
- site.outside('https://api.x.example/', ({ method, url, body }) => ({ status: 200, json: { id: 1 } })) answers in
  place of another service; without it the request fails. site.outsideCalls lists what was asked.
- Give each request its own { ip: '203.0.113.' + n } unless the limit is tested. Owner's routes answer strangers 401.
- Test each page the way a person uses it (openBrowser in the example): do the action, then wait for what the person
  must see. All async, css is a selector: page.fill(css, text), .select(css, option), .options(css), .check(css),
  .click(css), .click('button', 'Delete', { beside: 'Ann' }) for one of several entries, .text(css), .isVisible(css),
  .waitForText(css, 'part'), .waitForVisible(css), .open('/x.html'), .signInAsOwner(), .waitForTextGone(css, 'part'),
  .waitForHidden(css): removed or hidden, not only covered or folded. Each browser.open is a new visitor.
RULES THAT STAY YOUR JOB
- Every public route that stores something calls a limit after readFields. Messages say what to do.
- Contact details typed by a visitor are claims, not proof: store them with this request, never add them to another
  record, and never tell whether an address is known. Data about people is read through router.admin only.
- A code or link opens only the one record it was made for; make it with randomBytes(16) from node:crypto.
- Tables are made only in migrations. Never edit one that exists; a new one only adds: ALTER TABLE t ADD COLUMN c TEXT
  (NOT NULL needs a DEFAULT). DROP, DELETE, RENAME and PRAGMA are refused there; on tables of earlier features also
  UNIQUE indexes and triggers that change or refuse rows. Copy: … SELECT … WHERE c IS NOT NULL ON CONFLICT DO NOTHING.
- Only handlers delete, never routes() itself. Tables are STRICT with created_at INTEGER NOT NULL (ms); none is lib_*.
- A GET never changes anything. Never use innerHTML. Never log passwords, keys or personal data; keys come from env.
- Prices, products, opening hours and contact details of the business are never in code: the owner enters them.
- Money is a whole number of cents. Named exports only; nothing runs at import; no process.exit(). Files < 200 lines.
A LATER FEATURE uses the tables of an earlier one and imports its functions. In src/features/02-likes.js, for example:
const SQL = `CREATE TABLE likes (entry_id INTEGER NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
  visitor TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;`; … FROM entries e JOIN likes l ON l.entry_id = e.id
COMPLETE EXAMPLE
```
FILE src/features/01-entries.js
import { field, readFields, reply } from '../../lib/service.js';
const SQL = `CREATE TABLE entries (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;`;
export const feature = {
  migrations: [SQL], pages: [{ address: '/', title: 'Guestbook' }],
  routes({ router, db, limiter, now }) {
    const limit = limiter('entries', { max: 1, windowMs: 60_000 });
    router.get('/api/entries', () => db.all('SELECT id, text FROM entries ORDER BY id DESC LIMIT 200'));
    router.post('/api/entries', ({ body, ip }) => {
      const { text } = readFields(body, { text: field.text({ max: 1000, multiline: true }) });
      limit(ip);
      db.run('INSERT INTO entries (text, created_at) VALUES (?, ?)', text, now());
      return reply(201, { saved: true });
    });
    router.admin('DELETE', '/api/admin/entries/:id', ({ params }) => {
      db.run('DELETE FROM entries WHERE id = ?', readFields(params, { id: field.integer({ min: 1 }) }).id);
    });
  },
};
FILE public/index.html
<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Guestbook</title>
<link rel="stylesheet" href="/style.css"><script type="module" src="/lib/site.js"></script>
<script type="module" src="/main.js"></script></head><body><nav id="site-nav"></nav><h1>Guestbook</h1>
<form id="form"><label for="text">Your entry</label><textarea id="text" name="text"></textarea>
<button>Send</button></form><p id="message" role="status"></p><ul id="list"></ul></body></html>
FILE public/style.css
body { max-width: 40rem; margin: 2rem auto; padding: 0 1rem; font: 1rem/1.5 system-ui, sans-serif; }
FILE public/main.js
import { api, el, showFieldErrors } from './lib/api.js';
const form = document.querySelector('#form');
const list = document.querySelector('#list');
const message = document.querySelector('#message');
const tell = (text, fields = {}) => { message.textContent = text; showFieldErrors(form, fields); };
const show = async () => list.replaceChildren(...(await api('GET', '/api/entries')).map((e) => el('li', e.text)));
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('POST', '/api/entries', Object.fromEntries(new FormData(form)));
    form.reset(); tell('Thank you.'); await show();
  } catch (error) { tell(error.message, error.fields); }
});
show().catch((error) => tell(error.message));
FILE test/01-entries.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
test('F1.1 a visitor sends one entry a minute, and only the owner deletes it', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const send = (text, n) => site.request('POST', '/api/entries', { body: { text }, ip: '203.0.113.' + n });
  const answers = [await send('', 1), await send('Hi', 1), await send('Hi', 1), await send('Ho', 2)];
  assert.deepEqual(answers.map((answer) => answer.status), [400, 201, 429, 201]);
  assert.equal((await site.request('DELETE', '/api/admin/entries/1')).status, 401);
  await site.request('DELETE', '/api/admin/entries/1', await site.signInAsAdmin());
  assert.equal((await site.request('GET', '/api/entries')).json.length, 1);
});
FILE test/01-entries.page.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
test('F1.2 a visitor sends an entry on the page and sees it in the list', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/index.html');
  await page.fill('#text', 'Hello');
  await page.click('#form button');
  await page.waitForText('#message', 'Thank you');
  assert.equal(await page.text('#list'), 'Hello');
});
```
