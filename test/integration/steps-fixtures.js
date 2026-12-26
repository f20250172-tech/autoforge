// @ts-check
/**
 * A project that grows on the small starter tiny-grow, and a scripted model that writes two features for it. Every
 * check is real; only the model is scripted. The steps run in a run kind of their own.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkpoint } from '../../src/builder/checkpoints.js';
import { listProjectFiles } from '../../src/builder/projects.js';
import { withKeys } from '../../src/builder/replan.js';
import { withRunCache } from '../../src/builder/run-cache.js';
import { getStack } from '../../src/builder/stacks.js';
import { checkProject, runStep } from '../../src/builder/steps/index.js';
import { F, setup } from './build-fixtures.js';

/** @typedef {import('../../src/builder/steps/index.js').StepRecord} StepRecord */
/** @typedef {import('../../src/builder/steps/index.js').StepBase} StepBase */

export const PRODUCTS = {
  id: 'F1', title: 'Products', description: 'The owner enters products, everybody sees them.',
  statements: ['POST /api/products with a title stores it, and GET /api/products lists it.', 'POST /api/products without a title is refused with "Please enter a title."'],
};
export const ORDERS = {
  id: 'F2', title: 'Orders', description: 'A visitor orders a product.', statements: ['POST /api/orders with the id of a product answers with the title that was ordered.'],
};

export const PRODUCTS_MODULE = `import { HttpError } from '../../lib/service.js';

const SQL = 'CREATE TABLE products (id INTEGER PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT';

export function productById(db, id) {
  return db.get('SELECT id, title FROM products WHERE id = ?', id);
}

export const feature = {
  migrations: [SQL],
  routes({ router, db, now }) {
    router.get('/api/products', () => db.all('SELECT id, title FROM products ORDER BY id'));
    router.post('/api/products', ({ body }) => {
      if (!body.title) throw new HttpError(400, 'Please enter a title.');
      const { lastInsertRowid } = db.run('INSERT INTO products (title, created_at) VALUES (?, ?)', body.title, now());
      return { id: Number(lastInsertRowid) };
    });
  },
};`;
export const HEAD = `import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
`;
export const PRODUCTS_TEST = `${HEAD}
test('F1.1 a product that was entered is in the list', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const { json } = await site.request('POST', '/api/products', { body: { title: 'Candle' } });
  const list = (await site.request('GET', '/api/products')).json;
  assert.deepEqual(list.map((one) => [one.id, one.title]), [[json.id, 'Candle']]);
});

test('F1.2 a product without a title is refused', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const answer = await site.request('POST', '/api/products', { body: {} });
  assert.equal(answer.status, 400);
  assert.equal(answer.json.error, 'Please enter a title.');
});`;
export const ORDERS_MODULE = `import { HttpError } from '../../lib/service.js';
import { productById } from './01-products.js';

const SQL = 'CREATE TABLE orders (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT';

export const feature = {
  migrations: [SQL],
  routes({ router, db, now }) {
    router.post('/api/orders', ({ body }) => {
      const product = productById(db, body.product_id);
      if (!product) throw new HttpError(404, 'There is no such product.');
      db.run('INSERT INTO orders (product_id, created_at) VALUES (?, ?)', product.id, now());
      return { ordered: product.title };
    });
  },
};`;
export const ORDERS_TEST = `${HEAD}
test('F2.1 an order is answered with the title of the product', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const { json } = await site.request('POST', '/api/products', { body: { title: 'Candle' } });
  const answer = await site.request('POST', '/api/orders', { body: { product_id: json.id } });
  assert.equal(answer.json.ordered, 'Candle');
});`;

/** @param {string} name @param {Record<string, unknown>} [more] @returns {any} */
export const planned = (name, more = {}) => ({
  path: name, purpose: `The ${name.startsWith('test/') ? 'test' : 'code'} of this step.`, kind: name.startsWith('test/') ? 'test' : name.startsWith('public/') ? 'asset' : 'source',
  exports: name.startsWith('src/') ? ['feature'] : [], dependsOn: [], approxLines: 40, ...more,
});
export const PRODUCTS_PLAN = {
  overview: 'One module with the table of the products and two routes.', changes: [],
  routes: [
    { method: 'GET', path: '/api/products', takes: [], answers: '200 [{ id, title }]', refuses: [] },
    { method: 'POST', path: '/api/products', takes: ['title'], answers: '200 { id }', refuses: ['400 Please enter a title.'] },
  ],
  files: [planned('src/features/01-products.js', { exports: ['feature', 'productById(db, id) → { id, title }'] }), planned('test/01-products.test.js')],
};
export const ORDERS_PLAN = {
  overview: 'One module with the table of the orders and one route.', changes: [],
  routes: [{ method: 'POST', path: '/api/orders', takes: ['product_id'], answers: '200 { ordered }', refuses: ['404 There is no such product.'] }],
  files: [planned('src/features/02-orders.js', { dependsOn: ['src/features/01-products.js'] }), planned('test/02-orders.test.js')],
};

/** @param {string} name @param {string} body */
export const answer = (name, body) => `${name}\n${F}${name.split('.').at(-1)}\n${body.trim()}\n${F}\nEND_OF_FILE\n`;
/** The request asks for this file. @param {string} name */
export const asksFor = (name) => new RegExp(`<file_to_write>\\npath: ${name.replaceAll('.', '\\.')}\\n`);

/** @param {any} llm @param {Record<string, string>} files */
export function writes(llm, files) {
  for (const [name, body] of Object.entries(files)) llm.on({ match: asksFor(name) }, () => answer(name, body));
}

/** The answers for both features, for everything that no earlier rule answers. @param {any} llm */
export function script(llm) {
  llm.on({ purpose: 'build.step-plan', match: /<feature>\nF1 / }, () => JSON.stringify(PRODUCTS_PLAN));
  llm.on({ purpose: 'build.step-plan', match: /<feature>\nF2 / }, () => JSON.stringify(ORDERS_PLAN));
  writes(llm, {
    'src/features/01-products.js': PRODUCTS_MODULE, 'test/01-products.test.js': PRODUCTS_TEST, 'src/features/02-orders.js': ORDERS_MODULE, 'test/02-orders.test.js': ORDERS_TEST,
  });
  llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
  llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'implementation', reason: 'The statement says what the test expects.' }));
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ llm?: any, stack?: string, spec?: Record<string, unknown>, starter?: string, browser?: string | null }} [options] `starter`: folder of another starter to install
 */
export async function growing(t, options = {}) {
  const world = setup(t, { starters: true, ...(options.llm ? { llm: options.llm } : {}) });
  const { engine, services, root } = world;
  const id = options.stack ?? 'tiny-grow';
  if (options.starter) fs.cpSync(options.starter, path.join(root, 'starters', id), { recursive: true });
  const stack = /** @type {import('../../src/builder/stacks.js').Stack} */ (getStack(id, { dir: path.join(root, 'starters') }));
  const spec = /** @type {any} */ ({
    title: 'Candle shop', summary: 'A small shop for candles.', stack: id, users: [], features: [], dataModel: [], interfaces: [], nonGoals: [], assumptions: [], risks: [], ...options.spec,
  });
  const project = services.projects.create({ name: spec.title, kind: 'app', request: 'A shop.', stack: id });
  for (const [name, text] of Object.entries(stack.scaffold({ name: project.name, slug: project.slug, spec }))) {
    fs.mkdirSync(path.dirname(path.join(project.dir, name)), { recursive: true });
    fs.writeFileSync(path.join(project.dir, name), text);
  }
  await checkpoint(project.dir, 'scaffold');
  /** @type {StepBase} */
  const base = { project, spec, stack, kept: [], locks: {}, browser: options.browser, lessons: [], credentials: [], doubtful: [] };

  /** What Part B does between two steps. @param {StepRecord} record */
  const keep = (record) => {
    if (record.state !== 'kept') return;
    const { number, title, description, statements, files } = record;
    base.kept = [...base.kept, { id: record.id, number, title, description, statements, files }];
    base.locks = { ...base.locks, ...record.locks };
  };
  /** @type {Partial<import('../../src/builder/steps/index.js').StepOptions>} */
  const more = {};
  engine.registerKind('test-steps', async (runCtx, input) => {
    const ctx = withRunCache(runCtx);
    if (input.check) return ctx.step('check:1', () => checkProject(ctx, base));
    const { kept, locks } = base;
    /** @type {StepRecord[]} */
    const records = [];
    try {
      /** @type {Set<number>} */
      const used = new Set();
      for (const { feature, number, planGate } of input.steps) {
        // As the builder does it: a number that was not kept is given again, with other keys.
        const own = used.has(number) ? withKeys(ctx, `${feature.id}:`) : ctx;
        used.add(number);
        records.push(await runStep(own, base, feature, { number, maxRepairRounds: 2, maxReviewRounds: 1, ...(planGate ? { planGate } : {}), ...more }));
        keep(/** @type {StepRecord} */ (records.at(-1)));
      }
    } finally {
      Object.assign(base, { kept, locks }); // a resumed run begins with what was there before it
    }
    return records;
  });
  const start = (/** @type {any} */ input) => engine.createRun({ kind: 'test-steps', title: 'Steps', input });
  const grow = async (/** @type {Array<{ feature: any, number: number, planGate?: boolean }>} */ ...steps) => {
    const run = start({ steps });
    const done = await engine.runToCompletion(run.id);
    if (done.status !== 'succeeded') throw new Error(`the run ended ${done.status}: ${JSON.stringify(done.error)}`);
    const records = /** @type {StepRecord[]} */ (done.output);
    records.forEach(keep);
    return { run: done, records, keys: engine.listSteps(run.id).map((step) => step.key) };
  };
  return {
    ...world, base, project, more, start, grow, stack,
    check: async () => /** @type {import('../../src/types.js').VerifyResult} */ ((await engine.runToCompletion(start({ check: true }).id)).output),
    read: (/** @type {string} */ name) => fs.readFileSync(path.join(project.dir, name), 'utf8'),
    files: async () => Object.fromEntries((await listProjectFiles(project.dir)).map((name) => [name, fs.readFileSync(path.join(project.dir, name), 'utf8')])),
    work: path.join(services.paths.home, 'work'),
  };
}

/** The file that a request asks for. @param {any} call @returns {string} */
export const target = (call) => /<file_to_write>\npath: (\S+)/.exec(call.messages[1].content)?.[1] ?? '';
