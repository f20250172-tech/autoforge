The project starts with a finished, tested foundation. Use it; never rebuild it.
ALREADY THERE - do not plan, write or change: server.js, package.json, .gitignore, .env.example, everything in lib/
and public/lib/, test/foundation/, docs/FOUNDATION.md. They do: start and stop, request bodies, routing, public files,
security headers, protection against other websites, limits, the database file, sign-in, reading of fields.
YOU WRITE: src/app.js, one src/<feature>.js per feature (it exports its SQL and a function that adds its routes),
public/index.html, public/main.js, public/style.css, further pages, test/<feature>.test.js. Never write to data/.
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
- db.run(sql, ...values) returns { changes, lastInsertRowid }; db.get() one row or undefined; db.all() all rows. Each
  takes ONE statement. db.tx(() => { }) keeps all changes or none, never async. isUniqueViolation(err): UNIQUE clash.
- csvFile('name.csv', rows) is a download; escapeHtml(text) for HTML made on the server; now() for the time.
PAGES - code and styles never go inside the HTML (<script> with code, <style>, style="", onclick=""): the site blocks
them and the page stays empty. One script file and one style file per page. No frameworks, nothing of other websites.
- public/index.html is '/', other files have their path. Scripts import from './lib/api.js' (with the leading dot).
  await api('POST', '/api/notes', { text }) returns the answer or throws an error with message, status and fields.
- el('li', { class: 'note', onclick: fn }, note.text, el('b', 'x')) builds an element; text goes in as a child.
  Every input has a label and the name of its field; showFieldErrors(form, error.fields) marks them.
- Owner's page: public/admin.html. Call an admin route; on error.status 401 show a password form for
  POST /api/admin/login { password }. Also there: POST /api/admin/logout, GET /api/admin/me and
  POST /api/admin/password { currentPassword, newPassword }; offer that while login or me answers generated: true.
TESTS - site.request(method, path, { body, ip, headers }) returns { status, headers, text, json }. Spread
await site.signInAsAdmin() into the options for the owner. site.clock.advance(ms) moves the time.
- Give each request of a test its own address ({ ip: '203.0.113.' + n }) unless the test is about the limit.
- A stranger gets 401 on an owner's route before any field is checked. Test that each feature works and refuses.
- Test YOUR routes only: sign-in, its limits, sessions, CSRF and the headers have their tests in test/foundation/.
- Test each page the way a person uses it (openBrowser in the example): do the action, then wait for what the person
  must see. All are async: page.fill(selector, text), .select(selector, option), .check(selector), .click(selector)
  or .click('button', 'its text'), .waitForText(selector, 'part of the text'), .waitForVisible(selector),
  .waitForHidden(selector), .text(selector), .isVisible(selector), .open('/other.html'). Selectors are CSS.
- await page.signInAsOwner() on the owner's page types the password into its form; the form must disappear. Then wait
  for the owner's part. Each browser.open(site, address) is another visitor. page.errors lists errors of the scripts.
RULES THAT STAY YOUR JOB
- Every public route that stores something calls a limit after readFields. Without one a network is stopped only after
  100 changes in 10 minutes (in a test: only with ip). Messages say what the person can do.
- Contact details typed by a visitor are claims, not proof: store them with this request, never add them to another
  record, and never tell whether an address is known. Data about people is read through router.admin only.
- A code or link opens only the one record it was made for; make it with randomBytes(16) from node:crypto.
- Tables are made only in migrations. Never edit one that exists; append a new SQL text. Every table is STRICT and
  has created_at INTEGER NOT NULL (ms). No name begins with lib_. SQL values only through ?. Lists: LIMIT and pages.
- A GET never changes anything. Never use innerHTML. Never log passwords, keys or personal data; keys come from env.
- Money is a whole number of cents. Named exports only; nothing runs at import; no process.exit(). Files < 200 lines.
COMPLETE EXAMPLE
```
FILE src/app.js
import { createService, field, readFields, reply } from '../lib/service.js';
const SQL = `CREATE TABLE entries (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;`;
export function createApp({ dataDir, env }) {
  const { server, router, db, limiter, now } = createService({ dataDir, env, admin: true, migrations: [SQL] });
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
  return server;
}
FILE public/index.html
<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Guestbook</title>
<link rel="stylesheet" href="/style.css"><script type="module" src="/main.js"></script></head><body><h1>Guestbook</h1>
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
FILE test/guestbook.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
test('a visitor writes, everybody reads, only the owner deletes', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const send = (text, n) => site.request('POST', '/api/entries', { body: { text }, ip: '203.0.113.' + n });
  const answers = [await send('', 1), await send('Hi', 1), await send('Hi', 1), await send('Ho', 2)];
  assert.deepEqual(answers.map((answer) => answer.status), [400, 201, 429, 201]);
  assert.equal((await site.request('DELETE', '/api/admin/entries/1')).status, 401);
  await site.request('DELETE', '/api/admin/entries/1', await site.signInAsAdmin());
  assert.deepEqual((await site.request('GET', '/api/entries')).json, [{ id: 2, text: 'Ho' }]);
});
test('a visitor sends an entry on the page and sees it in the list', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/index.html');
  await page.fill('#text', 'Hello');
  await page.click('#form button');
  await page.waitForText('#message', 'Thank you');
  assert.equal(await page.text('#list'), 'Hello');
});
```
