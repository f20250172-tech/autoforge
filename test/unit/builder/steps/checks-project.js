// @ts-check
/**
 * A project on the real web starter with one finished feature (F1 Notes) and one step that is being built (F2 Orders),
 * for the tests of what is checked in a step. Everything is right; each test breaks what it is about.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestsOf } from '../../../../src/builder/foundation.js';
import { getStack } from '../../../../src/builder/stacks.js';
import { digestOf } from '../../../../src/builder/steps/locks.js';
import { useTempDir } from '../../../helpers/tmp.js';

const STARTER = fileURLToPath(new URL('../../../../starters/node-web-service/', import.meta.url));

const HEAD = `import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
`;
const PAGE_HEAD = `import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
`;
const page = (/** @type {string} */ title, /** @type {string} */ script, /** @type {string} */ body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="/style.css"><script type="module" src="/lib/site.js"></script>
<script type="module" src="${script}"></script></head><body><nav id="site-nav"></nav><h1>${title}</h1>${body}</body></html>
`;

/** @type {Record<string, string>} */
export const KEPT_FILES = {
  'src/features/01-notes.js': `import { field, readFields, reply } from '../../lib/service.js';
export const feature = {
  migrations: ['CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;'],
  pages: [{ address: '/', title: 'Notes' }],
  routes({ router, db, now }) {
    router.get('/api/notes', () => db.all('SELECT id, text FROM notes ORDER BY id'));
    router.post('/api/notes', ({ body }) => {
      const { text } = readFields(body, { text: field.text({ max: 100 }) });
      db.run('INSERT INTO notes (text, created_at) VALUES (?, ?)', text, now());
      return reply(201, { saved: true });
    });
  },
};
`,
  'public/index.html': page('Notes', '/main.js', '<ul id="list"></ul>'),
  'public/main.js': `import { api, el } from './lib/api.js';
const notes = await api('GET', '/api/notes');
document.querySelector('#list').replaceChildren(...notes.map((note) => el('li', note.text)));
`,
  'public/style.css': 'body { margin: 2rem; }\n',
  'test/01-notes.test.js': `${HEAD}
test('F1.1 a visitor writes a note and everybody reads it', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  assert.equal((await site.request('POST', '/api/notes', { body: { text: 'Hello' } })).status, 201);
  assert.equal((await site.request('GET', '/api/notes')).json[0].text, 'Hello');
});
`,
};

/** @type {Record<string, string>} */
export const STEP_FILES = {
  'src/features/02-orders.js': `import { field, HttpError, readFields, reply } from '../../lib/service.js';
export const feature = {
  migrations: ['CREATE TABLE orders (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;'],
  pages: [{ address: '/orders.html', title: 'Order' }],
  routes({ router, db, now }) {
    router.post('/api/orders', ({ body }) => {
      const { name } = readFields(body, { name: field.text({ max: 100 }) });
      const { lastInsertRowid } = db.run('INSERT INTO orders (name, created_at) VALUES (?, ?)', name, now());
      return reply(201, { id: lastInsertRowid });
    });
    router.get('/api/orders/:id', ({ params }) => {
      const { id } = readFields(params, { id: field.integer({ min: 1 }) });
      const order = db.get('SELECT id, name FROM orders WHERE id = ?', id);
      if (!order) throw new HttpError(404, 'There is no such order.');
      return order;
    });
  },
};
`,
  'public/orders.html': page('Order', '/orders.js', '<form id="form"><label for="name">Name</label><input id="name" name="name"><button>Order</button></form><p id="message"></p>'),
  'public/orders.js': `import { api, showFieldErrors } from './lib/api.js';
const form = document.querySelector('#form');
const message = document.querySelector('#message');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const { id } = await api('POST', '/api/orders', Object.fromEntries(new FormData(form)));
    const order = await api('GET', \`/api/orders/\${id}\`);
    message.textContent = \`Thank you, \${order.name}\`;
  } catch (error) {
    showFieldErrors(form, error.fields ?? {});
    message.textContent = error.message;
  }
});
`,
  'test/02-orders.test.js': `${HEAD}
test('F2.1 a visitor orders and can look the order up', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const { status, json } = await site.request('POST', '/api/orders', { body: { name: 'Ann' } });
  assert.equal(status, 201);
  assert.equal((await site.request('GET', '/api/orders/' + json.id)).json.name, 'Ann');
});
test('F2.2 an order without a name is refused', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  assert.equal((await site.request('POST', '/api/orders', { body: {} })).status, 400);
});
`,
  'test/02-orders.page.test.js': `${PAGE_HEAD}
test('F2.1 a visitor orders on the page and is thanked', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/orders.html');
  await page.fill('#name', 'Ann');
  await page.click('#form button');
  await page.waitForText('#message', 'Thank you, Ann');
});
test('F2.2 a visitor who gives no name reads that it is missing', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/orders.html');
  await page.click('#form button');
  await page.waitForText('#form', 'Please fill in this field');
});
`,
};

/** @type {import('../../../../src/builder/steps/index.js').StepFeature} */
export const FEATURE = {
  id: 'F2', title: 'Orders', description: 'Visitors order.',
  statements: ['A visitor who sends the form with a name is thanked.', 'A visitor who gives no name reads that it is missing.'],
};
export const MODULE = 'src/features/02-orders.js';
export const SCRIPT = 'public/orders.js';
export const REQUEST_TEST = 'test/02-orders.test.js';
export const PAGE_TEST = 'test/02-orders.page.test.js';

/** @param {string} dir @param {Record<string, string | null>} files null: the file is not there */
export function write(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (content === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, content);
  }
}

/** @param {string} file @returns {import('../../../../src/types.js').PlanFile} */
function planned(file) {
  const kind = file.startsWith('test/') ? 'test' : file.startsWith('public/') ? 'asset' : 'source';
  const dependsOn = file === REQUEST_TEST ? [MODULE] : file === PAGE_TEST ? [MODULE, 'public/orders.html', SCRIPT]
    : file === SCRIPT ? ['public/orders.html', MODULE] : file === 'test/01-notes.test.js' ? ['src/features/01-notes.js'] : [];
  return { path: file, kind, purpose: `The file ${file}.`, exports: kind === 'source' ? ['feature'] : [], dependsOn, approxLines: 50, covers: [] };
}

/**
 * The project with the step in it, in a working copy, and the environment of the attempt.
 * @param {import('node:test').TestContext} t
 * @param {{ files?: Record<string, string | null>, foundation?: boolean, more?: Record<string, any> }} [options] `files`: in place of
 *   those above; `foundation`: with the tests of the foundation, which take their time
 * @returns {any} a BuildEnv
 */
export function stepProject(t, { files = {}, foundation = false, more = {} } = {}) {
  const root = useTempDir(t, 'forge-step-');
  const [real, copy] = [path.join(root, 'project'), path.join(root, 'copy')];
  fs.cpSync(path.join(STARTER, 'template'), real, { recursive: true });
  if (!foundation) fs.rmSync(path.join(real, 'test'), { recursive: true });
  const originals = Object.fromEntries(fs.readdirSync(real, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).map((file) => [path.relative(real, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]));
  write(real, KEPT_FILES);
  fs.cpSync(real, copy, { recursive: true });
  const step = { ...STEP_FILES, ...files };
  write(copy, step);
  const own = new Set(Object.keys(step).filter((file) => step[file] !== null));
  return {
    projectDir: copy, runId: 'r', signal: new AbortController().signal, log() {}, stack: getStack('node-web-service'), originals, foundation: digestsOf(originals),
    spec: { title: 'Shop', summary: 'A shop.', stack: 'node-web-service', users: [], features: [], dataModel: [], interfaces: [], nonGoals: [], assumptions: [], risks: [] },
    plan: { overview: '', files: [...own].map(planned) }, known: new Set([...Object.keys(originals), ...Object.keys(KEPT_FILES), ...Object.keys(step)]),
    own, browser: null,
    step: {
      feature: FEATURE, number: 2, projectDir: real, recordDir: path.join(root, 'record'), locks: { 'test/01-notes.test.js': digestOf(KEPT_FILES['test/01-notes.test.js']) },
      kept: [{
        id: 'F1', number: 1, title: 'Notes', description: 'Visitors write notes.', files: { added: Object.keys(KEPT_FILES), changed: [] },
        statements: [{ id: 'F1.1', text: 'A visitor writes a note and everybody reads it.', test: 'test/01-notes.test.js' }],
      }],
    },
    ...more,
  };
}
