// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createBlueprintLibrary } from '../../../src/capabilities/blueprints.js';
import { createCapabilityRegistry } from '../../../src/capabilities/registry.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createLogger } from '../../../src/core/log.js';
import { ensureDirs, resolvePaths } from '../../../src/core/paths.js';
import { runCommand } from '../../../src/core/proc.js';
import { SETTINGS, createSettingsStore } from '../../../src/core/settings.js';
import { createToolRegistry } from '../../../src/tools/registry.js';
import { createTestDb } from '../../helpers/db.js';
import { makeTempDir, removeTempDir } from '../../helpers/tmp.js';

/** @typedef {import('../../../src/types.js').WorkflowRecord} WorkflowRecord */

const REPO = resolvePaths({ env: {} }).root;

/** The parts of the workflow store the registry uses. */
function fakeWorkflows() {
  /** @type {Map<string, any>} */
  const rows = new Map();
  return {
    rows,
    save(/** @type {any} */ definition, /** @type {any} */ { origin = {}, enabled = true } = {}) {
      if (definition.name === 'explode') throw new Error('store failure');
      const row = { id: definition.id, name: definition.name, definition, origin, enabled };
      rows.set(row.id, row);
      return row;
    },
    get: (/** @type {string} */ id) => rows.get(id),
    list: () => [...rows.values()],
    setEnabled(/** @type {string} */ id, /** @type {boolean} */ enabled) { rows.get(id).enabled = enabled; },
    remove: (/** @type {string} */ id) => void rows.delete(id),
    validate: (/** @type {any} */ d) => (d.steps.length > 0
      ? { ok: true, errors: [] } : { ok: false, errors: [{ path: 'steps', message: 'is empty' }] }),
  };
}

/** @param {import('node:test').TestContext} t @param {{ builtin?: string, workflows?: boolean }} [options] */
function setup(t, options = {}) {
  const root = makeTempDir();
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => {
    db.close();
    removeTempDir(root);
  });
  const paths = {
    ...resolvePaths({ root, home: path.join(root, 'home'), env: {} }),
    builtinCapabilitiesDir: options.builtin ?? path.join(root, 'builtin'),
  };
  ensureDirs(paths);
  /** @type {string[]} */
  const logs = [];
  const logger = createLogger({ scope: 'test', level: 'info', stream: { write: (line) => logs.push(line) } });
  const workflows = fakeWorkflows();
  const settings = createSettingsStore(db, clock);
  const services = /** @type {any} */ ({
    db, settings, tools: createToolRegistry(), blueprints: createBlueprintLibrary({ logger }),
    workflows: options.workflows === false ? undefined : workflows,
  });
  const create = () => createCapabilityRegistry({ db, clock, paths, logger, getServices: () => services });
  return { root, paths, db, clock, logs, services, settings, workflows, create, registry: create() };
}

/** @param {string} dir @param {Record<string, unknown>} files objects are written as JSON */
function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

const NEW_CODE = 'export const tools = { greet: async () => ({ version: "new" }) };';
const INPUT = { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false };

/**
 * A capability "greeter" whose tool `greet` answers with its version.
 * @param {string} root @param {string} version
 * @param {{ manifest?: Record<string, unknown>, files?: Record<string, unknown>, code?: string }} [options]
 */
function greeter(root, version, { manifest = {}, files = {}, code } = {}) {
  return writeFiles(path.join(root, `src-${version}-${Math.random().toString(36).slice(2)}`), {
    'capability.json': {
      name: 'greeter',
      version,
      kind: 'tool',
      description: 'Greets',
      entry: 'index.js',
      tools: [{ name: 'greet', description: 'Greet', inputSchema: INPUT, risk: 'safe', timeoutMs: 20_000 }],
      test: { cmd: 'node', args: ['test.js'] },
      selfcheck: [{ tool: 'greet', input: { text: 'x' }, expect: { type: 'object', required: ['version'] } }],
      ...manifest,
    },
    'index.js': code ?? `export const tools = {
      greet: async ({ text }, { workspace, dataDir }) => ({ text, version: '${version}', workspace, dataDir }) };`,
    'test.js': `import { tools } from './index.js'; import fs from 'node:fs';
      fs.writeFileSync('dirty.txt', 'x'); if (!tools.greet) process.exit(1);`,
    ...files,
  });
}

/** @param {any} services */
const toolNames = (services) => services.tools.list().map((/** @type {any} */ tool) => tool.name);

describe('versions', () => {
  test('install, invoke, upgrade, rollback, disable, enable, remove', async (t) => {
    const { root, paths, registry, services, db } = setup(t);
    const source = greeter(root, '1.0.0', {
      files: { 'node_modules/x/index.js': '', 'data/x.db': '', 'lib/data/a.js': '' },
    });
    const v1 = await registry.installFromDir(source, { origin: { projectId: 'prj_1' } });
    assert.equal(v1.status, 'active');
    assert.equal(v1.dir, path.join(paths.capabilitiesDir, 'greeter', '1.0.0'));
    assert.deepEqual(v1.origin, { projectId: 'prj_1' });
    assert.deepEqual(v1.validation.checks.map((c) => [c.name, c.ok]), [
      ['manifest', true], ['entry', true], ['exports', true], ['test', true], ['selfcheck 1: greet', true],
    ]);
    assert.deepEqual(registry.get('greeter'), v1);
    assert.deepEqual(fs.readdirSync(v1.dir).sort(), ['capability.json', 'index.js', 'lib', 'package.json', 'test.js']);
    assert.equal(fs.existsSync(path.join(source, 'dirty.txt')), false, 'tests run in a copy');
    assert.deepEqual(fs.readdirSync(paths.tmpDir), []);
    assert.deepEqual(fs.readdirSync(path.join(paths.capabilitiesDir, 'greeter')), ['1.0.0']);

    const tool = services.tools.get('cap.greeter.greet');
    assert.equal(tool.source, 'capability:greeter');
    assert.equal(tool.risk, 'safe');
    const direct = await registry.invokeTool('greeter', 'greet', { text: 'hi' });
    const dataDir = path.join(paths.home, 'capability-data', 'greeter');
    assert.deepEqual(direct, { text: 'hi', version: '1.0.0', workspace: null, dataDir });
    assert.ok(fs.existsSync(dataDir));
    const viaTools = await services.tools.invoke('cap.greeter.greet', { text: 'hi' }, { workspace: root, services });
    assert.equal(viaTools.workspace, root);

    const origin = { projectId: 'prj_1', runId: 'run_2' };
    await registry.installFromDir(greeter(root, '1.1.0'), { origin });
    await registry.installFromDir(greeter(root, '1.10.0'), { origin });
    const states = () => registry.list().map((r) => `${r.version} ${r.status}`);
    assert.deepEqual(states(), ['1.10.0 active', '1.1.0 superseded', '1.0.0 superseded']);
    const version = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    assert.equal(await version(), '1.10.0');
    assert.deepEqual(toolNames(services), ['cap.greeter.greet']);

    assert.equal((await registry.rollback('greeter')).version, '1.1.0');
    assert.equal(await version(), '1.1.0');
    assert.equal((await registry.rollback('greeter')).version, '1.0.0', 'going back again goes further back');
    assert.deepEqual(states(), ['1.10.0 superseded', '1.1.0 superseded', '1.0.0 active']);

    registry.disable('greeter');
    registry.disable('greeter');
    assert.deepEqual(toolNames(services), []);
    assert.equal(registry.get('greeter')?.status, 'disabled');
    await assert.rejects(registry.invokeTool('greeter', 'greet', {}), { code: 'E_CONFLICT' });
    await registry.enable('greeter');
    await registry.enable('greeter');
    assert.equal(await version(), '1.0.0');

    registry.remove('greeter');
    assert.deepEqual([registry.list(), toolNames(services)], [[], []]);
    assert.equal(db.get('SELECT count(*) AS n FROM capabilities')?.n, 0);
    assert.equal(fs.existsSync(path.join(paths.capabilitiesDir, 'greeter')), false);
    assert.throws(() => registry.remove('greeter'), { code: 'E_NOT_FOUND' });
    assert.throws(() => registry.disable('greeter'), { code: 'E_NOT_FOUND' });
    await assert.rejects(registry.enable('greeter'), { code: 'E_NOT_FOUND' });
    await assert.rejects(registry.rollback('greeter'), { code: 'E_NOT_FOUND' });
  });

  test('rollback without an earlier version is a conflict', async (t) => {
    const { root, registry } = setup(t);
    await registry.installFromDir(greeter(root, '1.0.0'));
    await assert.rejects(registry.rollback('greeter'), { code: 'E_CONFLICT' });
    assert.equal(registry.get('greeter')?.status, 'active');
  });

  test('the same version is replaced only when its content differs', async (t) => {
    const { root, registry, clock, paths } = setup(t);
    const source = greeter(root, '1.0.0');
    const first = await registry.installFromDir(source);
    clock.advance(1_000);
    assert.deepEqual(await registry.installFromDir(source), first, 'not validated again');

    fs.writeFileSync(path.join(source, 'index.js'), NEW_CODE);
    const second = await registry.installFromDir(source);
    assert.equal(second.installedAt, first.installedAt + 1_000);
    assert.deepEqual(await registry.invokeTool('greeter', 'greet', {}), { version: 'new' });
    assert.deepEqual(fs.readdirSync(path.join(paths.capabilitiesDir, 'greeter')), ['1.0.0', '1.0.0_2'], 'no other leftovers');

    fs.writeFileSync(path.join(source, 'index.js'), 'export const tools = { greet: async () => 5 };');
    await assert.rejects(registry.installFromDir(source), /selfcheck/);
    assert.deepEqual(await registry.invokeTool('greeter', 'greet', {}), { version: 'new' });

    await registry.installFromDir(greeter(root, '2.0.0'));
    fs.writeFileSync(path.join(source, 'index.js'), NEW_CODE);
    assert.equal((await registry.installFromDir(source)).status, 'active', 'installing an old version activates it');
    assert.equal(registry.get('greeter')?.version, '1.0.0');
  });

  test('replaced files of the same version are kept, and a rollback brings them back', async (t) => {
    const { root, registry, paths } = setup(t);
    const answer = (/** @type {string} */ text) => greeter(root, '1.0.0', {
      code: `export const tools = { greet: async () => ({ version: '${text}' }) };`,
    });
    const version = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    const states = () => registry.list().map((r) => `${r.version} ${r.status}`);
    const origin = { projectId: 'prj_1' };
    await registry.installFromDir(answer('first'), { origin });
    await registry.installFromDir(answer('second'), { origin });
    assert.deepEqual([await version(), states()], ['second', ['1.0.0 active', '1.0.0+1 superseded']]);
    const back = await registry.rollback('greeter');
    assert.deepEqual([back.version, back.origin, await version()], ['1.0.0+1', origin, 'first']);
    assert.equal((await registry.rollback('greeter')).version, '1.0.0', 'and forward again');
    assert.equal(await version(), 'second');

    for (const text of ['third', 'fourth', 'fifth', 'sixth']) await registry.installFromDir(answer(text), { origin });
    assert.deepEqual(states(), ['1.0.0 active', '1.0.0+5 superseded', '1.0.0+4 superseded', '1.0.0+3 superseded']);
    assert.deepEqual(
      fs.readdirSync(path.join(paths.capabilitiesDir, 'greeter')).sort(), ['1.0.0', '1.0.0_3', '1.0.0_4', '1.0.0_5'], 'nothing that is installed was moved',
    );
    await registry.rollback('greeter');
    assert.equal(await version(), 'fifth');
  });

  test('a capability of another origin is not replaced unless that is asked for', async (t) => {
    const { root, registry, services } = setup(t);
    services.projects = { list: () => [{ id: 'prj_A', name: 'CSV Tool' }] };
    const version = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    const before = await registry.installFromDir(greeter(root, '1.0.0'), { origin: { projectId: 'prj_A', runId: 'run_1' } });
    for (const origin of [{ projectId: 'prj_B' }, {}, undefined]) {
      for (const number of ['1.0.0', '2.0.0']) {
        await assert.rejects(registry.installFromDir(greeter(root, number), { origin }), (/** @type {any} */ err) => {
          assert.equal(err.code, 'E_CONFLICT');
          assert.match(err.message, /"greeter" \(version 1\.0\.0, from the project "CSV Tool"\)/);
          assert.match(err.message, origin?.projectId ? /from the project "prj_B"/ : /installed from a folder/);
          assert.match(err.message, /--replace/);
          return true;
        });
      }
    }
    registry.disable('greeter');
    await assert.rejects(registry.installFromDir(greeter(root, '1.0.0')), { code: 'E_CONFLICT' }, 'also while it is off');
    await registry.enable('greeter');
    assert.deepEqual(registry.list(), [before]);

    const other = await registry.installFromDir(
      greeter(root, '1.0.0', { code: NEW_CODE }), { origin: { projectId: 'prj_B' }, replace: true },
    );
    assert.deepEqual([await version(), other.origin.projectId], ['new', 'prj_B']);
    assert.deepEqual((await registry.rollback('greeter')).origin, { projectId: 'prj_A', runId: 'run_1' });
    assert.equal(await version(), '1.0.0');
  });

  test('a tool from a kit is replaced by the next one from the same kit, and by no other', async (t) => {
    const { root, registry } = setup(t);
    const version = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    await registry.installFromDir(greeter(root, '1.0.0'), { origin: { projectId: 'prj_A', runId: 'run_1', kit: 'tools/one' } });
    for (const origin of [{ projectId: 'prj_B', kit: 'tools/two' }, { projectId: 'prj_B' }]) {
      await assert.rejects(registry.installFromDir(greeter(root, '1.1.0'), { origin }), { code: 'E_CONFLICT' });
    }
    const next = await registry.installFromDir(greeter(root, '1.1.0'), { origin: { projectId: 'prj_B', runId: 'run_2', kit: 'tools/one' } });
    assert.deepEqual([await version(), next.origin.kit, next.origin.replacedVersion], ['1.1.0', 'tools/one', undefined]);
    await registry.rollback('greeter');
    assert.equal(await version(), '1.0.0');

    // A person who changes the project of the tool and adds it by hand still needs nobody's leave.
    const byHand = await registry.installFromDir(greeter(root, '1.2.0'), { origin: { projectId: 'prj_A' } });
    assert.deepEqual([await version(), byHand.origin.kit], ['1.2.0', undefined]);
    await assert.rejects(
      registry.installFromDir(greeter(root, '1.3.0'), { origin: { projectId: 'prj_C', kit: 'tools/one' } }),
      { code: 'E_CONFLICT' }, 'a build does not push aside what a person has changed',
    );
  });

  test('the first rollback after a replacement by another origin returns to what was in use', async (t) => {
    const { root, registry } = setup(t);
    const A = { projectId: 'prj_A' };
    const B = { projectId: 'prj_B' };
    /** @param {string} number @param {string} text @param {{ projectId: string }} origin */
    const install = (number, text, origin) => registry.installFromDir(greeter(root, number, {
      code: `export const tools = { greet: async () => ({ version: '${text}' }) };`,
    }), { origin, replace: true });
    const inUse = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    /** @param {string[]} expected */
    const goBack = async (...expected) => {
      for (const text of expected) {
        await registry.rollback('greeter');
        assert.equal(await inUse(), text);
      }
    };
    await install('1.0.0', 'A old', A);
    await install('1.1.0', 'A in use', A);
    const replaced = await install('1.0.0', 'B', B);
    assert.equal(replaced.origin.replacedVersion, '1.1.0');
    await goBack('A in use');
    assert.equal(registry.list().some((r) => r.origin.replacedVersion), false, 'only the first one');
    await goBack('B', 'A old', 'A in use');

    // Updates of the new origin are taken back one by one, also when a version of the old one is in between.
    await install('1.0.0', 'B again', B);
    await install('1.2.0', 'B newer', B);
    await goBack('B again', 'A in use');

    // A replaced version that is off comes back as well, and rebuilding does not push it out of the kept copies.
    registry.disable('greeter');
    for (const text of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']) await install('1.1.0', text, B);
    assert.equal(await inUse(), 'B6');
    await goBack('B5');
    const kept = async () => {
      for (let i = 0; i < 6; i++) {
        if (await inUse() === 'A in use') return true;
        await registry.rollback('greeter');
      }
      return false;
    };
    assert.ok(await kept(), 'the version of the other project can still be reached');
  });

  test('a rollback finds replaced files that have got another version number', async (t) => {
    const { root, registry } = setup(t);
    const files = (/** @type {string} */ number, /** @type {string} */ text) => greeter(root, number, {
      code: `export const tools = { greet: async () => ({ version: '${text}' }) };`,
    });
    const inUse = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    await registry.installFromDir(files('1.0.0', 'A1'), { origin: { projectId: 'prj_A' } });
    await registry.installFromDir(files('2.0.0', 'B'), { origin: { projectId: 'prj_B' }, replace: true });
    await registry.installFromDir(files('1.0.0', 'A2'), { origin: { projectId: 'prj_A' }, replace: true });
    for (const expected of ['B', 'A1']) {
      await registry.rollback('greeter');
      assert.equal(await inUse(), expected);
    }
  });

  test('replacing a capability by the same files makes it belong to the new origin', async (t) => {
    const { root, registry } = setup(t);
    const source = greeter(root, '1.0.0');
    await registry.installFromDir(source, { origin: { projectId: 'prj_A' } });
    const origin = { projectId: 'prj_B' };
    assert.deepEqual((await registry.installFromDir(source, { origin, replace: true })).origin, origin);
    await registry.installFromDir(greeter(root, '1.1.0'), { origin });
  });

  test('concurrent installs do not interleave', async (t) => {
    const { root, registry, services } = setup(t);
    await Promise.all(['1.0.0', '1.0.1', '1.0.2'].map((v) => registry.installFromDir(greeter(root, v))));
    assert.deepEqual(registry.list().map((r) => r.status), ['active', 'superseded', 'superseded']);
    assert.deepEqual(toolNames(services), ['cap.greeter.greet']);
  });
});

describe('failed installations leave the active version alone', () => {
  /** @type {Array<[string, string, Parameters<typeof greeter>[2], RegExp]>} */
  const cases = [
    ['manifest', 'manifest', { manifest: { entry: '../x.js' } }, /entry: must not contain/],
    ['missing entry', 'entry', { manifest: { entry: 'gone.js' } }, /gone\.js does not exist/],
    ['syntax error', 'entry', { code: 'export const tools = ;' }, /index\.js has a syntax error[^]*SyntaxError/],
    ['import error', 'exports', { code: 'import "./gone.js"; export const tools = {};' }, /Cannot find module/],
    ['undeclared tool', 'exports', { code: 'export const tools = { other() {} };' }, /does not export .*: greet/],
    ['failing test', 'test', { files: { 'test.js': 'console.log("why it failed"); process.exit(3);' } },
      /exit code 3[^]*why it failed/],
    ['hanging test', 'test', {
      files: { 'test.js': 'setInterval(() => {}, 1000);' },
      manifest: { test: { cmd: 'node', args: ['test.js'], timeoutMs: 300 } },
    }, /did not finish in 300 ms/],
    ['refused command', 'test', { manifest: { test: { cmd: 'npm', args: ['publish'] } } }, /not allowed: publishing/],
    ['throwing selfcheck', 'selfcheck 1: greet',
      { code: 'export const tools = { greet() { throw new Error("boom"); } };' }, /failed: boom/],
    ['unexpected selfcheck result', 'selfcheck 1: greet', { code: 'export const tools = { greet: () => ({}) };' },
      /version: required property is missing/],
    ['selfcheck input', 'selfcheck 1: greet', { manifest: { selfcheck: [{ tool: 'greet', input: { nope: 1 } }] } },
      /unexpected property/],
  ];
  test('every kind of failure', async (t) => {
    const { root, paths, registry, services } = setup(t);
    await registry.installFromDir(greeter(root, '1.0.0'));
    const before = registry.list();
    for (const [what, check, options, message] of cases) {
      const source = greeter(root, '2.0.0', options);
      await assert.rejects(registry.installFromDir(source), (/** @type {any} */ err) => {
        assert.equal(err.code, 'E_VALIDATION', what);
        assert.match(err.message, message, what);
        const last = err.details.report.checks.at(-1);
        assert.deepEqual([err.details.report.ok, last.name, last.ok], [false, check, false], what);
        return true;
      });
      assert.deepEqual(registry.list(), before, what);
      assert.deepEqual(toolNames(services), ['cap.greeter.greet'], what);
      assert.deepEqual(fs.readdirSync(path.join(paths.capabilitiesDir, 'greeter')), ['1.0.0'], what);
      assert.deepEqual(fs.readdirSync(paths.tmpDir), [], what);
    }
    assert.equal(/** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version, '1.0.0');
  });

  test('a missing or unreadable manifest', async (t) => {
    const { root, registry } = setup(t);
    const nowhere = path.join(root, 'nowhere');
    await assert.rejects(registry.installFromDir(nowhere), /capability\.json: the file does not exist/);
    const dir = writeFiles(path.join(root, 'bad'), { 'capability.json': '{' });
    await assert.rejects(registry.installFromDir(dir), { code: 'E_VALIDATION' });
  });

  test('cancelling stops the running check', async (t) => {
    const { root, paths, registry } = setup(t);
    const controller = new AbortController();
    const source = greeter(root, '1.0.0', { files: { 'test.js': 'setInterval(() => {}, 1000);' } });
    const installing = registry.installFromDir(source, { signal: controller.signal });
    setTimeout(() => controller.abort(), 400);
    await assert.rejects(installing, { code: 'E_CANCELLED' });
    await assert.rejects(registry.installFromDir(source, { signal: controller.signal }), { code: 'E_CANCELLED' });
    assert.deepEqual([registry.list(), fs.readdirSync(paths.tmpDir)], [[], []]);
  });

  test('a registration that fails is undone, files included', async (t) => {
    const { root, registry, services } = setup(t);
    const source = greeter(root, '1.0.0');
    await registry.installFromDir(source);
    const before = registry.list();
    const { register } = services.tools;
    let failures = 1;
    services.tools.register = (/** @type {any} */ tool) => {
      if (failures-- > 0) throw new Error('registry failure');
      register(tool);
    };
    fs.writeFileSync(path.join(source, 'index.js'), NEW_CODE);
    await assert.rejects(registry.installFromDir(source), /registry failure/);
    assert.deepEqual(registry.list(), before);
    assert.equal(/** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version, '1.0.0');
    assert.deepEqual(toolNames(services), ['cap.greeter.greet']);
  });
});

describe('running tools', () => {
  const code = `import fs from 'node:fs';
    export const tools = { greet: async ({ text }) => {
      if (text === 'throw') { console.error('diagnosis'); throw new TypeError('bad idea'); }
      if (text === 'hang') { console.log('working'); await new Promise((r) => setTimeout(r, 60_000)); }
      if (text === 'spin') for (;;);
      if (text === 'garbage') { fs.writeSync(1, '@@FORGE_RESULT@@{oops\\n{}\\n'); return 'fine'; }
      if (text === 'chatty') { for (let i = 0; i < 3000; i++) console.log('x'.repeat(1000)); return 'fine'; }
      if (text === 'exit') { console.error('leaving'); process.exit(3); }
      if (text === 'exit0') process.exit(0);
      if (text === 'forge') { fs.writeSync(1, '@@FORGE_RESULT@@{"ok":maybe}'); process.exit(0); }
      if (text === 'memory') { const a = []; for (;;) a.push(new Array(1e6).fill(Math.random())); }
      if (text === 'flood') return 'x'.repeat(20 << 20);
      if (text === 'env') return Object.keys(process.env).filter((k) => k.startsWith('FORGE_TEST'));
      return { version: 1, cwd: process.cwd() };
    } };`;

  test('failures are reported cleanly', async (t) => {
    const { root, registry } = setup(t);
    const { dir } = await registry.installFromDir(greeter(root, '1.0.0', { code }));
    /** @param {string} text @param {{ timeoutMs?: number, signal?: AbortSignal }} [options] */
    const call = (text, options) => registry.invokeTool('greeter', 'greet', { text }, options);

    assert.deepEqual(await call('ok'), { version: 1, cwd: dir });
    await assert.rejects(call('throw'), (/** @type {any} */ err) => {
      assert.equal(err.code, 'E_CAPABILITY_TOOL');
      assert.equal(err.message, 'cap.greeter.greet failed: bad idea');
      assert.equal(err.details.errorName, 'TypeError');
      assert.match(err.details.stderr, /diagnosis/);
      return true;
    });
    await assert.rejects(call('hang', { timeoutMs: 2_500 }), (/** @type {any} */ err) => {
      assert.equal(err.code, 'E_TIMEOUT');
      assert.match(err.message, /within 2500 ms/);
      assert.match(err.details.stderr, /working/);
      return true;
    });
    await assert.rejects(call('spin', { timeoutMs: 700 }), { code: 'E_TIMEOUT' });
    assert.equal(await call('garbage'), 'fine');
    assert.equal(await call('chatty'), 'fine');
    await assert.rejects(call('exit'), /exited with code 3 without returning a result\. Last output: leaving/);
    await assert.rejects(call('exit0'), /exited with code 0 without returning a result/);
    await assert.rejects(call('forge'), /without returning a result/);
    await assert.rejects(call('flood'), /more than 16 MB/);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    await assert.rejects(call('hang', { signal: controller.signal }), { code: 'E_CANCELLED' });
  });

  test('memory is capped', { timeout: 60_000 }, async (t) => {
    const { root, registry } = setup(t);
    await registry.installFromDir(greeter(root, '1.0.0', { code }));
    await assert.rejects(registry.invokeTool('greeter', 'greet', { text: 'memory' }), (/** @type {any} */ err) => {
      assert.equal(err.code, 'E_CAPABILITY_TOOL');
      assert.match(err.details.stderr, /heap/);
      return true;
    });
  });

  test('input is checked before anything runs, and the environment is clean', async (t) => {
    const { root, registry } = setup(t);
    await registry.installFromDir(greeter(root, '1.0.0', { code }));
    await assert.rejects(registry.invokeTool('greeter', 'greet', { text: 5 }), { code: 'E_VALIDATION' });
    await assert.rejects(registry.invokeTool('greeter', 'greet', null), { code: 'E_VALIDATION' });
    await assert.rejects(registry.invokeTool('greeter', 'other', {}), { code: 'E_NOT_FOUND' });
    await assert.rejects(registry.invokeTool('nobody', 'greet', {}), { code: 'E_NOT_FOUND' });
    process.env.FORGE_TEST_SECRET = 'x';
    t.after(() => delete process.env.FORGE_TEST_SECRET);
    assert.deepEqual(await registry.invokeTool('greeter', 'greet', { text: 'env' }), []);
  });

  test('the command policy of the settings applies to tests', async (t) => {
    const { root, registry, settings } = setup(t);
    settings.set(SETTINGS.SAFETY, { allowedCommands: ['python'] });
    await assert.rejects(registry.installFromDir(greeter(root, '1.0.0')), /"node" is not one of the allowed commands/);
  });
});

/** @param {string} dir @param {string} version @param {string[]} ids @param {string} [name] */
function flows(dir, version, ids, name = 'Flow') {
  return writeFiles(path.join(dir, `flows-${version}-${ids.join('')}-${name}`), {
    'capability.json': {
      name: 'flows', version, kind: 'workflow', description: 'd', workflows: ids.map((id) => `w/${id}.json`),
    },
    ...Object.fromEntries(ids.map((id) => [`w/${id}.json`, { id, name, steps: [{ id: 's', type: 'wait', ms: 1 }] }])),
  });
}

describe('workflow and blueprint capabilities', () => {
  test('workflows follow the capability', async (t) => {
    const { root, registry, workflows, create } = setup(t);
    await registry.installFromDir(flows(root, '1.0.0', ['a', 'b']));
    assert.deepEqual(workflows.list().map((w) => [w.id, w.enabled, w.origin]), [
      ['a', true, { capability: 'flows' }], ['b', true, { capability: 'flows' }],
    ]);
    workflows.setEnabled('b', false);
    await registry.installFromDir(flows(root, '1.1.0', ['b', 'c']));
    assert.deepEqual(workflows.list().map((w) => [w.id, w.enabled]).sort(), [['b', false], ['c', true]]);

    workflows.rows.get('c').name = 'edited by the person';
    await create().loadAll();
    assert.equal(workflows.get('c').name, 'edited by the person');

    registry.disable('flows');
    assert.deepEqual(workflows.list().map((w) => w.enabled), [false, false]);
    const c = workflows.get('c');
    workflows.rows.set('c', { ...c, origin: {} });
    await assert.rejects(registry.enable('flows'), /would be overwritten/);
    assert.equal(registry.get('flows')?.status, 'disabled');
    workflows.rows.set('c', c);
    await registry.enable('flows');
    assert.equal(workflows.get('c').name, 'edited by the person');
    assert.deepEqual(workflows.list().map((w) => [w.id, w.enabled]).sort(), [['b', false], ['c', true]], 'as it was before');
    workflows.rows.set('mine', { id: 'mine', name: 'm', origin: {}, enabled: true });
    registry.remove('flows');
    assert.deepEqual(workflows.list().map((w) => w.id), ['mine']);
  });

  test('workflows that start by themselves stay off until a person switches them on', async (t) => {
    const { root, registry, workflows, logs } = setup(t);
    const cron = { type: 'schedule', cron: '0 9 * * *' };
    /** @param {string} version @param {Record<string, any[] | undefined>} triggers */
    const make = (version, triggers) => writeFiles(path.join(root, `auto-${version}`), {
      'capability.json': {
        name: 'flows', version, kind: 'workflow', description: 'd', workflows: Object.keys(triggers).map((id) => `${id}.json`),
      },
      ...Object.fromEntries(Object.entries(triggers).map(([id, list]) => [`${id}.json`, {
        id, name: id, triggers: list, steps: [{ id: 's', type: 'shell', cmd: 'node' }],
      }])),
    });
    const on = () => workflows.list().filter((w) => w.enabled).map((w) => w.id).sort();
    const first = await registry.installFromDir(make('1.0.0', {
      byhand: undefined, manual: [{ type: 'manual' }], timed: [cron], hook: [{ type: 'webhook', path: 'go' }],
      event: [{ type: 'manual' }, { type: 'event', event: 'run.status' }],
    }));
    assert.deepEqual(on(), ['byhand', 'manual']);
    const report = first.validation.checks.at(-1);
    assert.deepEqual([report?.name, report?.ok], ['automatic workflows', true]);
    assert.match(report?.detail ?? '', /"timed" starts by itself.*"hook".*webhook "go" needs a secret.*"event"/);
    assert.match(logs.join(''), /WARN.*"timed" starts by itself and is switched off/);
    assert.deepEqual(registry.get('flows'), first);

    // The person's decision survives a new version and switching the capability off and on.
    workflows.setEnabled('timed', true);
    registry.disable('flows');
    assert.deepEqual(on(), []);
    await registry.enable('flows');
    assert.deepEqual(on(), ['byhand', 'manual', 'timed']);
    workflows.setEnabled('hook', true); // as an earlier version of AutoForge left it
    const second = await registry.installFromDir(make('1.1.0', {
      byhand: [cron], manual: [{ type: 'manual' }], timed: [cron], hook: [{ type: 'webhook', path: 'go' }], added: [cron],
    }));
    assert.deepEqual(on(), ['manual', 'timed'], 'a first automatic trigger in an update is not agreed to either');
    assert.match(second.validation.checks.at(-1)?.detail ?? '', /"byhand".*"hook".*"added"/);
    registry.disable('flows');
    const third = await registry.installFromDir(make('1.2.0', { manual: [{ type: 'manual' }], timed: [cron] }));
    assert.deepEqual(on(), ['manual', 'timed']);
    assert.deepEqual([third.origin, third.validation.checks.some((c) => c.name === 'automatic workflows')], [{}, false]);
  });

  test('invalid, foreign and failing workflows are refused', async (t) => {
    const { root, registry, workflows } = setup(t);
    workflows.rows.set('a', { id: 'a', name: 'mine', origin: {}, enabled: true });
    await assert.rejects(registry.installFromDir(flows(root, '1.0.0', ['a'])), /would be overwritten/);
    const empty = flows(root, '1.0.1', ['z']);
    writeFiles(empty, { 'w/z.json': { id: 'z', name: 'z', steps: [] } });
    await assert.rejects(registry.installFromDir(empty), /steps: is empty/);
    writeFiles(empty, { 'w/z.json': '[]' });
    await assert.rejects(registry.installFromDir(empty), { code: 'E_VALIDATION' });
    await assert.rejects(registry.installFromDir(flows(root, '1.0.2', ['q'], 'explode')), /store failure/);
    assert.deepEqual(registry.list(), []);
  });

  test('without a workflow store the capability is installed and a warning logged', async (t) => {
    const { root, registry, logs, services, workflows } = setup(t, { workflows: false });
    const record = await registry.installFromDir(flows(root, '1.0.0', ['a']));
    assert.match(record.validation.checks[1].detail, /not validated/);
    assert.match(logs.join(''), /no workflow store/);
    services.workflows = workflows;
    await registry.loadAll();
    assert.deepEqual(workflows.list().map((w) => w.id), ['a'], 'added as soon as there is one');
  });

  test('blueprints', async (t) => {
    const { root, registry, services, create } = setup(t);
    /** @param {string} version @param {Record<string, unknown>} [overrides] */
    const make = (version, overrides = {}) => writeFiles(path.join(root, version), {
      'capability.json': {
        name: 'bp-cap', version, kind: 'blueprint', description: 'd', blueprint: 'bp/blueprint.json',
      },
      'bp/template/data/keep.txt': 'x',
      'bp/blueprint.json': {
        name: 'shop', version, title: 'S', description: 'd', keywords: ['shop'], templateDir: 'template',
        configFile: 'c.json', configSchema: {}, customization: { guidance: 'g' },
        verify: [{ name: 't', cmd: 'node', args: [] }],
        run: { cmd: 'node', args: [], portEnv: 'PORT', defaultPort: 1, healthPath: '/' }, ...overrides,
      },
    });
    const record = await registry.installFromDir(make('1.0.0'));
    const shop = services.blueprints.get('shop');
    assert.deepEqual([shop.source, shop.dir], ['capability:bp-cap', path.join(record.dir, 'bp')]);
    assert.ok(fs.existsSync(path.join(shop.dir, 'template', 'data', 'keep.txt')), 'only a top-level data/ is dropped');

    await assert.rejects(registry.installFromDir(make('1.1.0', { verify: [] })), /verify/);
    await registry.installFromDir(make('1.2.0'));
    assert.equal(services.blueprints.get('shop').manifest.version, '1.2.0');
    await registry.rollback('bp-cap');
    assert.equal(services.blueprints.get('shop').manifest.version, '1.0.0');
    registry.disable('bp-cap');
    assert.equal(services.blueprints.get('shop'), undefined);
    await registry.enable('bp-cap');
    services.blueprints.unregister('shop');
    await create().loadAll();
    assert.equal(services.blueprints.get('shop').manifest.version, '1.0.0');
    registry.remove('bp-cap');
    assert.deepEqual(services.blueprints.list(), []);
  });
});

describe('which workflows are on after a rollback', () => {
  const cron = { type: 'schedule', cron: '0 3 * * *' };
  const A = { origin: { projectId: 'prj_A' }, replace: true };
  const B = { origin: { projectId: 'prj_B' }, replace: true };
  let count = 0;
  /** @param {string} root @param {string} version @param {Record<string, any[]>} triggers */
  const make = (root, version, triggers) => writeFiles(path.join(root, `jobs-${count++}`), {
    'capability.json': {
      name: 'jobs', version, kind: 'workflow', description: 'd', workflows: Object.keys(triggers).map((id) => `${id}.json`),
    },
    ...Object.fromEntries(Object.entries(triggers).map(([id, list]) => [`${id}.json`, {
      id, name: `${id} ${version}`, triggers: list, steps: [{ id: 's', type: 'shell', cmd: 'node' }],
    }])),
  });
  const V1 = { nightly: [cron], weekly: [cron], report: [], other: [] };
  /** @param {ReturnType<typeof fakeWorkflows>} workflows */
  const on = (workflows) => workflows.list().filter((w) => w.enabled).map((w) => w.id).sort();
  /** @param {any} record */
  const told = (record) => record.validation.checks.find((/** @type {any} */ c) => c.name === 'automatic workflows')?.detail ?? '';

  test('after a replacement by another project the workflows are on and off exactly as the owner had them', async (t) => {
    const { root, registry, workflows } = setup(t);
    await registry.installFromDir(make(root, '1.1.0', V1), A);
    workflows.setEnabled('nightly', true);
    workflows.setEnabled('report', false);
    await registry.installFromDir(make(root, '1.0.0', { bjob: [] }), B);
    assert.deepEqual(on(workflows), ['bjob']);
    const back = await registry.rollback('jobs');
    assert.deepEqual([back.version, on(workflows), told(back)], ['1.1.0', ['nightly', 'other'], '']);
    assert.deepEqual(back.origin, { projectId: 'prj_A' });

    // The same version number, a capability that was switched off, and installing the old files again.
    await registry.installFromDir(make(root, '1.1.0', { bjob: [cron] }), B);
    assert.deepEqual(on(workflows), []);
    await registry.rollback('jobs');
    assert.deepEqual(on(workflows), ['nightly', 'other']);
    registry.disable('jobs');
    await registry.installFromDir(make(root, '3.0.0', { cjob: [] }), B);
    await registry.rollback('jobs');
    assert.deepEqual(on(workflows), ['nightly', 'other']);
  });

  test('agreeing to a workflow of one project is not agreeing to another project\'s of the same name', async (t) => {
    const { root, registry, workflows } = setup(t);
    await registry.installFromDir(make(root, '1.0.0', V1), A);
    workflows.setEnabled('nightly', true);
    const other = await registry.installFromDir(make(root, '2.0.0', { nightly: [cron] }), B);
    assert.deepEqual(on(workflows), []);
    assert.match(told(other), /"nightly" starts by itself and is switched off until you switch it on/);
    await registry.rollback('jobs');
    assert.deepEqual(on(workflows), ['nightly', 'other', 'report']);
  });

  test('after an update the last word of the person counts, and what stays off is named', async (t) => {
    const { root, registry, workflows } = setup(t);
    await registry.installFromDir(make(root, '1.0.0', V1), A);
    workflows.setEnabled('nightly', true);
    workflows.setEnabled('weekly', true);
    // The update turns "report" into something that starts by itself, which AutoForge keeps off.
    await registry.installFromDir(make(root, '1.1.0', { ...V1, report: [cron] }), A);
    assert.deepEqual(on(workflows), ['nightly', 'other', 'weekly']);
    workflows.setEnabled('nightly', false);
    const back = await registry.rollback('jobs');
    assert.deepEqual(on(workflows), ['other', 'report', 'weekly']);
    assert.match(told(back), /"nightly" was on when this version was last in use\. It stays off, because it was switched off after that/);
    assert.doesNotMatch(told(back), /report|weekly/);
  });

  test('own changes to a workflow are not kept, and this is said; a schedule that was taken out does not come back on', async (t) => {
    const { root, registry, workflows } = setup(t);
    await registry.installFromDir(make(root, '1.0.0', V1), A);
    /** @param {string} id @param {any[]} triggers */
    const edit = (id, triggers) => {
      const row = workflows.get(id);
      workflows.rows.set(id, { ...row, enabled: true, definition: { ...row.definition, triggers } });
    };
    edit('nightly', []);
    edit('weekly', [{ type: 'schedule', cron: '0 5 * * *' }]);
    await registry.installFromDir(make(root, '2.0.0', { bjob: [] }), B);
    const back = await registry.rollback('jobs');
    assert.deepEqual(on(workflows), ['other', 'report', 'weekly']);
    for (const id of ['nightly', 'weekly']) {
      assert.match(told(back), new RegExp(`Your own changes to the workflow "${id}" are not kept: it is now as version 1\\.0\\.0 ships it`));
    }
    // Switching off and on keeps them.
    edit('nightly', []);
    registry.disable('jobs');
    await registry.enable('jobs');
    assert.deepEqual([on(workflows), workflows.get('nightly').definition.triggers], [['nightly', 'other', 'report', 'weekly'], []]);
  });

  test('a rollback says where it will lead before it is made', async (t) => {
    const { root, registry } = setup(t);
    assert.equal(registry.rollbackVersion('greeter'), null);
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) await registry.installFromDir(greeter(root, version));
    for (let i = 0; i < 4; i++) {
      const promised = registry.rollbackVersion('greeter');
      assert.equal((await registry.rollback('greeter')).version, promised);
    }
  });
});

describe('an installation that was interrupted', () => {
  test('stopped between the files and the database entry, the old version goes on with its own files', async (t) => {
    const { root } = setup(t);
    const home = path.join(root, 'crash-home');
    const [first, second] = ['first', 'second'].map((text) => greeter(root, '1.0.0', {
      code: `export const tools = { greet: async () => ({ version: '${text}' }) };`,
    }));
    const script = `
      import { createApp } from ${JSON.stringify(new URL('../../../src/app.js', import.meta.url).href)};
      const app = await createApp({ home: ${JSON.stringify(home)}, env: { FORGE_PROJECTS: ${JSON.stringify(path.join(home, 'p'))} }, logToConsole: false, loadCapabilities: false });
      const { capabilities, db } = app.services;
      if (process.argv[1] === 'crash') {
        await capabilities.installFromDir(${JSON.stringify(first)}, { origin: { projectId: 'A' } });
        db.tx = () => process.exit(9);
        await capabilities.installFromDir(${JSON.stringify(second)}, { origin: { projectId: 'B' }, replace: true });
      }
      await capabilities.loadAll();
      const run = async () => (await capabilities.invokeTool('greeter', 'greet', {})).version;
      const seen = [await run()];
      await capabilities.installFromDir(${JSON.stringify(second)}, { origin: { projectId: 'B' }, replace: true });
      seen.push(await run());
      await capabilities.rollback('greeter');
      seen.push(await run());
      console.log(JSON.stringify(seen));
      await app.close();`;
    const node = (/** @type {string} */ mode) => runCommand({
      cmd: process.execPath, args: ['--input-type=module', '-e', script, mode], cwd: root, timeoutMs: 60_000,
    });
    assert.equal((await node('crash')).code, 9);
    const after = await node('after');
    assert.deepEqual(JSON.parse(after.stdout), ['first', 'second', 'first'], after.output);
  });

  test('what an earlier version of AutoForge left behind is repaired at the start, and only that', async (t) => {
    const { root, registry, create, logs, paths, db } = setup(t);
    const answer = (/** @type {string} */ text) => ({
      manifest: { description: text }, code: `export const tools = { greet: async () => ({ version: '${text}' }) };`,
    });
    const version = async () => /** @type {any} */ (await registry.invokeTool('greeter', 'greet', {})).version;
    for (const leftover of ['1.0.0+1', '.replaced-0a1b2c']) {
      const { dir } = await registry.installFromDir(greeter(root, '1.0.0', answer('own')));
      fs.renameSync(dir, path.join(path.dirname(dir), leftover));
      fs.cpSync(greeter(root, '1.0.0', answer('foreign')), dir, { recursive: true });
      assert.equal(await version(), 'foreign');
      await create().loadAll();
      assert.equal(await version(), 'own', leftover);
      assert.match(logs.join(''), /WARN.*greeter 1\.0\.0: an installation was interrupted/);
      assert.deepEqual(registry.repairFolders().map((r) => [r.name, r.version, path.basename(r.dir)]).at(-1), ['greeter', '1.0.0', leftover]);
      registry.remove('greeter');
    }

    // A copy whose deletion failed is no reason to go back to it: the record and its folder agree.
    const { dir } = await registry.installFromDir(greeter(root, '1.0.0', answer('own')));
    fs.cpSync(greeter(root, '1.0.0', answer('own')), `${dir}+7`, { recursive: true });
    writeFiles(`${dir}+7`, { 'index.js': NEW_CODE });
    // Files that a person has changed by hand stay in use, when nothing beside them is certain to be the right one.
    await registry.installFromDir(greeter(root, '1.0.0', { ...answer('edited'), manifest: { name: 'second' } }));
    writeFiles(path.join(paths.capabilitiesDir, 'second', '1.0.0'), { 'capability.json': { name: 'second', version: '9.9.9' } });
    const before = db.all('SELECT name, dir FROM capabilities');
    await create().loadAll();
    assert.deepEqual([await version(), db.all('SELECT name, dir FROM capabilities')], ['own', before]);
  });
});

describe('loadAll', () => {
  test('installs built-ins once, upgrades them, respects the person\'s choices', async (t) => {
    const { root, paths, registry, services, create } = setup(t);
    const target = path.join(paths.builtinCapabilitiesDir, 'greeter');
    const ship = (/** @type {string} */ version) => {
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(greeter(root, version), target, { recursive: true });
    };
    const states = () => registry.list().map((r) => `${r.version} ${r.status}`);
    ship('1.0.0');
    await registry.loadAll();
    assert.deepEqual(registry.get('greeter')?.origin, { builtIn: true });
    const installed = registry.list();
    await registry.loadAll();
    assert.deepEqual(registry.list(), installed);

    ship('1.1.0');
    services.tools.unregister('cap.greeter.greet');
    await create().loadAll();
    assert.deepEqual(states(), ['1.1.0 active', '1.0.0 superseded']);
    assert.deepEqual(toolNames(services), ['cap.greeter.greet']);

    await registry.rollback('greeter');
    await create().loadAll();
    assert.deepEqual(states(), ['1.1.0 superseded', '1.0.0 active'], 'a rollback survives a restart');

    registry.disable('greeter');
    ship('1.2.0');
    await create().loadAll();
    assert.equal(registry.get('greeter')?.status, 'disabled');
    assert.deepEqual(toolNames(services), []);
  });

  test('a built capability does not replace one that comes with AutoForge', async (t) => {
    const { root, paths, registry } = setup(t);
    fs.cpSync(greeter(root, '1.0.0'), path.join(paths.builtinCapabilitiesDir, 'greeter'), { recursive: true });
    await registry.loadAll();
    const install = (/** @type {object} */ options) => registry.installFromDir(greeter(root, '1.0.0', { code: NEW_CODE }), {
      origin: { projectId: 'prj_C', runId: 'run_C' }, ...options,
    });
    await assert.rejects(install({}), { code: 'E_CONFLICT', message: /part of AutoForge.*from the project "prj_C"/ });
    assert.deepEqual(registry.get('greeter')?.origin, { builtIn: true });
    await install({ replace: true });
    assert.deepEqual(await registry.invokeTool('greeter', 'greet', {}), { version: 'new' });
    assert.deepEqual((await registry.rollback('greeter')).origin, { builtIn: true });
  });

  test('one broken capability does not stop the others', async (t) => {
    const { root, paths, registry, services, logs } = setup(t);
    const second = (/** @type {any} */ extra) => ({ manifest: { name: 'second', ...extra } });
    await registry.installFromDir(greeter(root, '1.0.0'));
    const { dir } = await registry.installFromDir(greeter(root, '1.0.0', second({})));
    fs.renameSync(dir, `${dir}-away`);
    writeFiles(path.join(paths.builtinCapabilitiesDir, 'junk'), { 'capability.json': 'junk' });
    fs.cpSync(
      greeter(root, '1.0.0', { ...second({ name: 'third' }), files: { 'test.js': 'process.exit(1);' } }),
      path.join(paths.builtinCapabilitiesDir, 'third'), { recursive: true },
    );
    await registry.loadAll();
    assert.deepEqual(toolNames(services), ['cap.greeter.greet']);
    assert.equal(registry.get('second')?.status, 'failed');
    const third = registry.get('third');
    assert.equal(third?.status, 'failed');
    assert.equal(third?.validation.checks.at(-1)?.name, 'test');
    assert.equal(logs.filter((l) => l.includes('ERROR')).length, 3);
    await assert.rejects(registry.enable('third'), { code: 'E_CONFLICT' });

    fs.renameSync(`${dir}-away`, dir);
    writeFiles(path.join(paths.builtinCapabilitiesDir, 'third'), { 'test.js': '' });
    await registry.loadAll();
    assert.deepEqual(toolNames(services), ['cap.greeter.greet', 'cap.second.greet', 'cap.third.greet']);
    assert.equal(registry.get('second')?.status, 'active');

    registry.remove('third');
    assert.ok(fs.existsSync(path.join(paths.builtinCapabilitiesDir, 'third')), 'shipped files are not deleted');
  });

  test('a failed upgrade of a built-in keeps the old version working', async (t) => {
    const { root, paths, registry, services } = setup(t);
    const target = path.join(paths.builtinCapabilitiesDir, 'greeter');
    fs.cpSync(greeter(root, '1.0.0'), target, { recursive: true });
    await registry.loadAll();
    fs.cpSync(greeter(root, '2.0.0', { files: { 'test.js': 'process.exit(1);' } }), target, { recursive: true });
    await registry.loadAll();
    assert.deepEqual(registry.list().map((r) => `${r.version} ${r.status}`), ['2.0.0 failed', '1.0.0 active']);
    assert.equal(registry.get('greeter')?.version, '1.0.0');
    assert.deepEqual(toolNames(services), ['cap.greeter.greet']);
  });

  test('the shipped capabilities install and work end to end', async (t) => {
    const { root, registry, services } = setup(t, { builtin: path.join(REPO, 'capabilities') });
    await registry.loadAll();
    for (const name of ['secret-scan', 'site-checker']) {
      const record = registry.get(name);
      assert.equal(record?.status, 'active', JSON.stringify(record?.validation));
      assert.equal(record?.validation.checks.every((c) => c.ok && !c.detail.startsWith('skipped')), true);
    }

    const secret = `ghp_${'q7ZtR2mX9vKdL4wNb8YcT1pGh6JsF3eQu5Va'}`; // in two parts, so that it is not a finding here
    const workspace = writeFiles(path.join(root, 'project'), { 'src/a.js': `\nconst t = '${secret}';` });
    const scan = await services.tools.invoke('cap.secret-scan.scan', {}, { workspace, services });
    const [finding, ...others] = scan.findings;
    assert.deepEqual([finding.file, finding.line, finding.kind, others], ['src/a.js', 2, 'github-token', []]);
    assert.ok(!JSON.stringify(scan).includes(secret));

    const server = http.createServer((req, res) => {
      res.writeHead(req.url === '/' ? 200 : 404, { 'content-type': 'text/html' });
      res.end('<title>Home</title><a href="/gone">x</a>');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const baseUrl = `http://127.0.0.1:${port}/`;
    const report = await services.tools.invoke('cap.site-checker.check', { baseUrl }, { workspace: null, services });
    assert.equal(report.ok, false);
    assert.deepEqual(report.problems, [{ url: `${baseUrl}gone`, problem: 'broken link: HTTP 404 (found on /)' }]);
    const remote = registry.invokeTool('site-checker', 'check', { baseUrl: 'http://example.com' });
    await assert.rejects(remote, /this computer/);
  });
});
