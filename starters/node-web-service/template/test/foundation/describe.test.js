// @ts-check
/** The map and the record: lib/describe.js, lib/record.js and TEST_RECORD, in a small project of their own. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fieldsOf, takenBy } from '../../lib/record.js';
import { tempDir } from './helper.js';

const ROOT = path.join(import.meta.dirname, '..', '..');

const FEATURE = `console.log('printed by the project');
export const feature = {
  migrations: [\`CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
    CREATE INDEX by_time ON notes (created_at);\`],
  routes({ router, db, now }) {
    router.get('/api/notes', () => db.all('SELECT id, text FROM notes'));
    router.post('/api/notes', ({ body }) => {
      if (!body.text) throw new Error('nothing to store');
      db.run('INSERT INTO notes (text, created_at) VALUES (?, ?)', body.text, now());
      return { saved: true, folder: String(process.env.TEST_RECORD), names: Object.keys(process.env).join() };
    });
    router.admin('GET', '/api/admin/notes/:id', ({ params }) => ({ id: params.id, tags: ['a'], by: { name: 'Ann' } }));
  },
  pages: [{ address: '/', title: 'Notes' }, { address: '/admin.html', title: 'All', owner: true }],
  widgets: ['/chat.js'],
};
`;
/** Written apart, so that nobody takes the text below for imports and tests of this file. */
const LOAD = 'import';
const NOTES_TEST = `${LOAD} assert from 'node:assert/strict';
${LOAD} test from 'node:test';
${LOAD} { startTestService } from '../lib/testing.js';
${LOAD} { createApp } from '../src/app.js';
test("notes", async (t) => {
  const site = await startTestService(createApp, { quiet: true });
  t.after(site.close);
  await site.request('GET', '/api/notes');
  const { json } = await site.request('POST', '/api/notes', { body: { text: 'a secret text' } });
  assert.equal(json.folder, 'undefined');
  assert.ok(!json.names.includes('TEST_RECORD'));
  assert.equal((await site.request('POST', '/api/notes', { body: {} })).status, 500);
  await site.request('GET', '/api/notes?q=typed');
  assert.equal((await site.request('GET', '/api/admin/notes/5')).status, 401);
  await site.request('GET', '/api/admin/notes/5', await site.signInAsAdmin());
  await site.request('GET', '/index.html');
  assert.equal((await site.request('GET', '/api/none')).status, 404);
  await site.request('GET', '/api/notes', { headers: { 'sec-fetch-mode': 'cors' } });
});
`;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [more] */
function project(t, more = {}) {
  const dir = path.join(tempDir(t), 'project');
  for (const name of ['package.json', 'lib', path.join('src', 'app.js'), path.join('public', 'lib')]) {
    fs.cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
  }
  for (const [name, text] of Object.entries({
    'src/features/01-notes.js': FEATURE,
    'public/index.html': '<!doctype html><title>Old title</title><form id="form"><input name="text"><select name="mood">'
      + '</select><button name="b">x</button></form><script type="module" src="/main.js"></script>',
    'public/admin.html': '<!doctype html><title>x</title><p id="list"></p>',
    'public/other.html': '<!doctype html><title>Not listed</title>',
    'public/chat.js': '', 'test/01-notes.test.js': NOTES_TEST, 'test/foundation/routes.test.js': NOTES_TEST.replaceAll('../', '../../'),
    ...more,
  })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

/** @param {string} dir @param {string[]} args @param {Record<string, string>} [env] */
async function node(dir, args, env = {}) {
  // Otherwise the inner test run reports to this one.
  const { NODE_TEST_CONTEXT: _, TEST_RECORD: __, ...rest } = process.env;
  const child = spawn(process.execPath, args, { cwd: dir, env: { ...rest, ...env } });
  let [out, err] = ['', ''];
  child.stdout.on('data', (text) => { out += text; });
  child.stderr.on('data', (text) => { err += text; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, out, err };
}

test('the map holds what the started service has, in one line, whatever the project prints', async (t) => {
  // A timer that the project leaves running must not keep AutoForge waiting.
  const dir = project(t, { 'src/features/01-notes.js': `setInterval(() => {}, 1000);\n${FEATURE}` });
  const { code, out, err } = await node(dir, ['lib/describe.js']);
  assert.equal(code, 0, err);
  assert.equal(out.trimEnd().split('\n').length, 1, out);
  const map = JSON.parse(out);
  assert.deepEqual(Object.keys(map), ['routes', 'tables', 'pages', 'features']);
  const own = map.routes.filter((/** @type {any} */ one) => one.pattern.includes('notes'));
  assert.deepEqual(own, [
    { method: 'GET', pattern: '/api/notes', admin: false, takes: '', answer: '' },
    { method: 'POST', pattern: '/api/notes', admin: false, takes: '', answer: '' },
    { method: 'GET', pattern: '/api/admin/notes/:id', admin: true, takes: '', answer: '' },
  ]);
  assert.deepEqual(map.tables, [{ name: 'notes', columns: ['id', 'text', 'created_at'] }]);
  assert.deepEqual(map.pages, [
    { address: '/admin.html', title: 'All', owner: true, ids: ['list'], fields: [], scripts: [] },
    { address: '/index.html', title: 'Notes', owner: false, ids: ['form'], fields: ['text', 'mood'], scripts: ['/main.js'] },
    { address: '/other.html', title: 'Not listed', owner: false, ids: [], fields: [], scripts: [] },
  ]);
  assert.deepEqual(map.features, [{
    number: 1, file: 'src/features/01-notes.js', widgets: ['/chat.js'],
    pages: [{ address: '/', title: 'Notes', owner: false }, { address: '/admin.html', title: 'All', owner: true }],
  }]);
  assert.ok(!fs.existsSync(path.join(dir, 'data')), 'the data of the project are left alone');
});

test('a project that does not start is not described, and the reason is said', async (t) => {
  const { code, out, err } = await node(project(t, { 'src/features/02-x.js': 'export const other = 1;' }), ['lib/describe.js']);
  assert.deepEqual([code, out], [1, '']);
  assert.match(err, /cannot be described: src\/features\/02-x\.js does not export "feature"/);
});

test('the tests of a project leave a record without values, and its code does not find the folder', async (t) => {
  const dir = project(t);
  const record = path.join(tempDir(t), 'record');
  const run = await node(dir, ['--test', '--test-reporter=tap', 'test/01-notes.test.js', 'test/foundation/routes.test.js'],
    { TEST_RECORD: record });
  assert.equal(run.code, 0, run.out);
  const files = fs.readdirSync(record);
  assert.equal(files.length, 1, 'the tests of the foundation leave none');
  const text = fs.readFileSync(path.join(record, files[0]), 'utf8');
  assert.doesNotMatch(text, /secret|typed|Ann/);
  const lines = text.trimEnd().split('\n').map((line) => JSON.parse(line));
  const seen = lines.map(({ method, pattern, status, fields, ...more }) => {
    return [method, pattern, status, fields, ...Object.entries(more).flat()];
  });
  const failed = '{ error: { message } }';
  assert.deepEqual(seen, [
    ['GET', '/api/notes', 200, '[]'],
    ['POST', '/api/notes', 200, '{ saved, folder, names }', 'takes', '{ text }'],
    ['POST', '/api/notes', 500, failed],
    ['GET', '/api/notes', 200, '[{ id, text }]', 'takes', '{ q }'],
    ['GET', '/api/admin/notes/:id', 401, failed],
    ['POST', '/api/admin/login', 200, seen[5][3], 'takes', '{ password }'],
    ['GET', '/api/admin/notes/:id', 200, '{ id, tags: [], by: { name } }'],
    ['GET', '/api/notes', 200, '[{ id, text }]', 'page', true], // a browser says how it asks, a test does not
  ]);

  fs.appendFileSync(path.join(record, files[0]), '{"method":"GET","patt'); // a process that was ended meanwhile
  const { routes } = JSON.parse((await node(dir, ['lib/describe.js', record])).out);
  const answers = Object.fromEntries(routes.map((/** @type {any} */ one) => [`${one.method} ${one.pattern}`, one.answer]));
  assert.equal(answers['GET /api/notes'], '[{ id, text }]', 'the fullest one');
  assert.equal(answers['POST /api/notes'], '{ saved, folder, names }', 'a refusal is no answer');
  assert.equal(answers['GET /api/admin/notes/:id'], '{ id, tags: [], by: { name } }');
  assert.equal(answers['GET /healthz'], '', 'not asked');
  const takes = Object.fromEntries(routes.map((/** @type {any} */ one) => [`${one.method} ${one.pattern}`, one.takes]));
  assert.deepEqual([takes['POST /api/notes'], takes['GET /api/notes'], takes['GET /api/admin/notes/:id']], ['{ text }', '{ q }', '']);
});

test('without TEST_RECORD nothing is written', async (t) => {
  const dir = project(t);
  const before = fs.readdirSync(dir).sort();
  assert.equal((await node(dir, ['--test', 'test/01-notes.test.js'])).code, 0);
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
});

test('what a route takes is told by requests that were not refused, by names alone', () => {
  const dates = { dates: [{ dateLabel: 'Oct 1', capacity: 8 }] };
  for (const status of [200, 204, 399]) assert.deepEqual(takenBy(status, dates), { takes: '{ dates: [{ dateLabel, capacity }] }' });
  for (const status of [199, 400, 401, 500]) assert.deepEqual(takenBy(status, dates), {});
  for (const nothing of [undefined, {}, 'a text', Buffer.from('x')]) assert.deepEqual(takenBy(200, nothing), {});
  assert.deepEqual(takenBy(200, { 'ann@example.com': 1 }), { takes: '{ … }' });
});

test('the names of fields are told, and names that are data are not', () => {
  assert.equal(fieldsOf({ id: 1, at: new Date(0), none: undefined, code: null }), '{ id, at, code }');
  assert.equal(fieldsOf([{ id: 1 }, { id: 2, note: 'x' }]), '[{ id, note }]');
  assert.equal(fieldsOf({ orders: [{ id: 1, lines: [{ price: 5 }] }], total: 1 }), '{ orders: [{ id, lines: [{ price }] }], total }');
  assert.equal(fieldsOf({ counts: { 'ann@example.com': 2 } }), '{ counts: { … } }');
  assert.equal(fieldsOf({ '2026-05-31': 2 }), '{ … }');
  for (const nothing of ['a text', undefined, null, 5, Buffer.from('x')]) assert.equal(fieldsOf(nothing), '');
});
