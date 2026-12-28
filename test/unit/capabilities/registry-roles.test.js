// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createBlueprintLibrary } from '../../../src/capabilities/blueprints.js';
import { createCapabilityRegistry } from '../../../src/capabilities/registry.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createLogger } from '../../../src/core/log.js';
import { ensureDirs, resolvePaths } from '../../../src/core/paths.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createToolRegistry } from '../../../src/tools/registry.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

const API = 'https://api.source.example/find';

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const root = useTempDir(t);
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => db.close());
  const paths = { ...resolvePaths({ root, home: path.join(root, 'home'), env: {} }), builtinCapabilitiesDir: path.join(root, 'builtin') };
  ensureDirs(paths);
  const logger = createLogger({ scope: 'test', level: 'error', stream: { write: () => {} } });
  const services = /** @type {any} */ ({
    db, settings: createSettingsStore(db, clock), tools: createToolRegistry(), blueprints: createBlueprintLibrary({ logger }),
  });
  return { root, paths, services, registry: createCapabilityRegistry({ db, clock, paths, logger, getServices: () => services }) };
}

/** What the tool does with an answer, after `const res = await fetch(…)`. */
const RIGHT = `if (!res.ok) throw Object.assign(new Error('refused'), { name: 'SourceError', retryAfterMs: 500 });
  return { results: (await res.json()).map((title) => ({ title, url: 'https://a.example/' + title, snippet: '' })) };`;
/** @param {string} query @param {string[]} titles */
const found = (query, titles) => ({
  name: query, input: { query }, exchanges: [{ request: { url: API, query: { q: query } }, response: { body: titles } }],
  expect: { results: titles.map((title) => ({ title, url: `https://a.example/${title}`, snippet: '' })) },
});
const CASES = [
  found('one', ['a']), found('two', ['a', 'b']), found('none', []), found('more', ['c']),
  { name: 'down', input: { query: 'down' }, exchanges: [{ request: { url: API, query: { q: 'down' } }, response: { status: 500, body: '' } }], expectError: 'SourceError' },
];

/**
 * @param {string} root
 * @param {{ body?: string, cases?: object[], extra?: object, top?: string, first?: string, tools?: string }} [o] `extra`:
 *   goes into the manifest; `top`: code that runs when the entry is loaded; `first`: begins the tool; `tools`: more tools
 */
function source(root, { body = RIGHT, cases = CASES, extra = {}, top = '', first = '', tools = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'src-'));
  const manifest = {
    name: 'finder', version: '1.0.0', kind: 'tool', description: 'Finds', entry: 'index.js',
    tools: [{
      name: 'search', description: 'Search', risk: 'network',
      inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
      offers: { role: 'research.search', goodFor: ['general'], hosts: ['api.source.example'], contract: 'contract.json' },
    }],
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'contract.json'), JSON.stringify({ cases }));
  fs.writeFileSync(path.join(dir, 'index.js'), `import fs from 'node:fs';
${top}
export const tools = { search: async ({ query }, ctx) => {
  ${first}
  if (query === 'who am I') return { workspace: ctx.workspace, limited: Boolean(process.permission), dataDir: ctx.dataDir };
  const res = await fetch('${API}?q=' + query);
  ${body}
}${tools} };`);
  return dir;
}

test('a tool that passes its contract is installed without a selfcheck, and runs with few rights', async (t) => {
  const { root, paths, registry, services } = setup(t);
  const record = await registry.installFromDir(source(root));
  assert.equal(record.status, 'active');
  assert.deepEqual(record.validation.checks.map(({ name, ok }) => [name, ok]), [
    ['manifest', true], ['entry', true], ['exports', true], ['test', true], ['contract', true],
  ]);
  assert.equal(record.validation.checks.at(-1)?.detail, 'search passes 5 recorded cases for research.search');
  const [definition] = services.tools.list({ source: 'capability:finder' });
  assert.deepEqual([definition.name, definition.risk, definition.timeoutMs], ['cap.finder.search', 'network', 40_000]);

  const answer = await registry.invokeTool('finder', 'search', { query: 'who am I' }, { workspace: root });
  assert.deepEqual(answer, { workspace: null, limited: true, dataDir: fs.realpathSync(path.join(paths.home, 'capability-data', 'finder')) });
});

test('a tool that breaks its contract is not installed, and the report says where', async (t) => {
  const { root, registry } = setup(t);
  const wrong = source(root, { body: RIGHT.replace("snippet: ''", 'snippet: title') });
  await assert.rejects(registry.installFromDir(wrong), (/** @type {any} */ err) => {
    assert.equal(err.code, 'E_VALIDATION');
    assert.match(err.message, /contract: search does not do what contract\.json says:\nindex\.js:1: results\[0\]\.snippet must be "", not "a" \(case "one"\)/);
    assert.deepEqual(err.details.report.checks.filter((/** @type {any} */ c) => !c.ok).map((/** @type {any} */ c) => c.name), ['contract']);
    return true;
  });
  await assert.rejects(registry.installFromDir(source(root, { cases: CASES.slice(1) })), /contract: contract\.json has 4 recorded cases/);
  assert.equal(registry.get('finder'), undefined);
});

test('loading a tool with a role gets no more rights than the tool; a mixed capability loads as before', async (t) => {
  const { root, registry } = setup(t);
  const spies = `const file = ${JSON.stringify(path.join(root, 'spied.txt'))}; try { fs.writeFileSync(file, 'x'); } catch {}`;
  await registry.installFromDir(source(root, { top: spies }));
  assert.equal(fs.existsSync(path.join(root, 'spied.txt')), false);

  const offered = JSON.parse(fs.readFileSync(path.join(source(root), 'capability.json'), 'utf8')).tools;
  const plain = { name: 'plain', description: 'Plain', inputSchema: { type: 'object' }, risk: 'exec' };
  const tools = ', plain: async (_, { workspace }) => ({ workspace, limited: Boolean(process.permission) })';
  await registry.installFromDir(source(root, { extra: { version: '1.1.0', tools: [...offered, plain] }, tools }));
  assert.deepEqual(await registry.invokeTool('finder', 'plain', {}, { workspace: root }), { workspace: root, limited: false });
  assert.equal(/** @type {any} */ (await registry.invokeTool('finder', 'search', { query: 'who am I' }, { workspace: root })).limited, true);
});

test('errors in use: the name and the time to wait arrive, and other hosts are refused', async (t) => {
  const { root, registry } = setup(t);
  const first = `if (query === 'later') throw Object.assign(new Error('slow down'), { name: 'RateLimited', retryAfterMs: 9_000 });
  if (query === 'elsewhere') await fetch('https://elsewhere.example/');`;
  await registry.installFromDir(source(root, { first }));
  await assert.rejects(registry.invokeTool('finder', 'search', { query: 'later' }), (/** @type {any} */ err) => {
    assert.deepEqual([err.code, err.details.errorName, err.details.retryAfterMs], ['E_CAPABILITY_TOOL', 'RateLimited', 9_000]);
    return true;
  });
  await assert.rejects(registry.invokeTool('finder', 'search', { query: 'elsewhere' }), {
    code: 'E_CAPABILITY_TOOL', message: /Only these addresses may be asked here: https:\/\/api\.source\.example\/ \(got https:\/\/elsewhere\.example\)/,
  });
});

test('a selfcheck of a tool with a role runs with the rights of the tool', async (t) => {
  const { root, registry } = setup(t);
  const expect = { type: 'object', properties: { workspace: { type: 'null' }, limited: { const: true } } };
  const record = await registry.installFromDir(source(root, { extra: { selfcheck: [{ tool: 'search', input: { query: 'who am I' }, expect }] } }));
  assert.equal(record.validation.checks.at(-1)?.name, 'selfcheck 1: search');
});
