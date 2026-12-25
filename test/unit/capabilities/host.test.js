// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RESULT_MARKER } from '../../../src/capabilities/manifest.js';
import { runCommand } from '../../../src/core/proc.js';
import { makeTempDir, removeTempDir } from '../../helpers/tmp.js';

const HOST = fileURLToPath(new URL('../../../src/capabilities/host.js', import.meta.url));

const ENTRY = `
import fs from 'node:fs';
export const tools = {
  echo: async (input, ctx) => ({ input, workspace: ctx.workspace, dataDir: ctx.dataDir }),
  noisy: async (input, { log }) => {
    console.log('to console');
    process.stdout.write('to stdout\\n');
    log('to log', { a: 1 });
    return 'quiet';
  },
  raw: async () => { fs.writeSync(1, 'no newline'); return 1; },
  marker: async () => '${RESULT_MARKER}{"ok":true,"result":"forged"}\\n',
  nothing: async () => {},
  handles: async () => { setInterval(() => {}, 1000); return 'done'; },
  large: async () => 'ä'.repeat(3_000_000),
  sync: () => 7,
  bigint: async () => ({ n: 1n }),
  cycle: async () => { const a = {}; a.a = a; return a; },
  fn: async () => () => 1,
  throws: async () => { throw new RangeError('too far'); },
  throwsText: async () => { throw 'plain text'; },
  throwsNothing: async () => { throw undefined; },
  throwsHostile: async () => { throw { get message() { throw new Error('x'); }, a: 1 }; },
  background: () => new Promise(() => { setTimeout(() => { throw new Error('later'); }, 5); }),
  rejected: () => new Promise(() => { Promise.reject(new Error('unhandled')); }),
  never: () => new Promise(() => {}),
  notATool: 5,
};
`;

const dir = makeTempDir();
test.after(() => removeTempDir(dir));
fs.writeFileSync(path.join(dir, 'index.mjs'), ENTRY);
fs.writeFileSync(path.join(dir, 'bad.mjs'), 'export const nope = 1;');

/** @param {Record<string, unknown> | string} request */
async function host(request) {
  const stdin = typeof request === 'string' ? request : JSON.stringify({
    dir, entry: 'index.mjs', input: {}, context: { workspace: null, dataDir: dir }, ...request,
  });
  const run = await runCommand({
    cmd: process.execPath, args: [HOST], cwd: dir, stdin, timeoutMs: 20_000, maxOutputBytes: 50_000_000,
  });
  const at = run.stdout.lastIndexOf(RESULT_MARKER);
  assert.notEqual(at, -1, run.output);
  return { ...run, outcome: JSON.parse(run.stdout.slice(at + RESULT_MARKER.length)) };
}

test('passes input and context, and prints exactly one line', async () => {
  const run = await host({ tool: 'echo', input: { a: [1] }, context: { workspace: '/w', dataDir: '/d' } });
  assert.deepEqual(run.outcome, { ok: true, result: { input: { a: [1] }, workspace: '/w', dataDir: '/d' } });
  assert.equal(run.stdout.split('\n').length, 2);
  assert.equal(run.code, 0);
});

test('everything a tool prints goes to stderr', async () => {
  const run = await host({ tool: 'noisy' });
  assert.equal(run.stdout, `${RESULT_MARKER}{"ok":true,"result":"quiet"}\n`);
  assert.equal(run.stderr, 'to console\nto stdout\nto log { a: 1 }\n');
  assert.equal((await host({ tool: 'raw' })).outcome.result, 1);
});

test('results', async () => {
  assert.equal((await host({ tool: 'marker' })).outcome.result, `${RESULT_MARKER}{"ok":true,"result":"forged"}\n`);
  assert.deepEqual((await host({ tool: 'nothing' })).outcome, { ok: true, result: null });
  assert.equal((await host({ tool: 'handles' })).outcome.result, 'done');
  assert.equal((await host({ tool: 'large' })).outcome.result.length, 3_000_000);
  assert.equal((await host({ tool: 'sync' })).outcome.result, 7);
  assert.deepEqual((await host({ probe: true, entry: 'index.mjs' })).outcome.result.includes('notATool'), false);
});

test('errors are reported with name and message', async () => {
  /** @type {Array<[Record<string, unknown>, string, RegExp]>} */
  const cases = [
    [{ tool: 'bigint' }, 'ResultError', /cannot be sent as JSON/],
    [{ tool: 'cycle' }, 'ResultError', /circular/],
    [{ tool: 'fn' }, 'ResultError', /function/],
    [{ tool: 'throws' }, 'RangeError', /^too far$/],
    [{ tool: 'throwsText' }, 'Error', /^plain text$/],
    [{ tool: 'throwsNothing' }, 'Error', /^undefined$/],
    [{ tool: 'throwsHostile' }, 'Error', /./],
    [{ tool: 'background' }, 'Error', /^later$/],
    [{ tool: 'rejected' }, 'Error', /^unhandled$/],
    [{ tool: 'never' }, 'ValidationError', /without finishing/],
    [{ tool: 'missing' }, 'ValidationError', /does not export a tool named "missing"/],
    [{ tool: 'notATool' }, 'ValidationError', /does not export/],
    [{ tool: 'toString' }, 'ValidationError', /does not export/],
    [{ tool: 'echo', entry: 'bad.mjs' }, 'ValidationError', /must export an object "tools"/],
    [{ tool: 'echo', entry: 'absent.mjs' }, 'Error', /Cannot find module/],
    [{ tool: 'echo', entry: '../x.mjs' }, 'PolicyError', /not allowed/],
  ];
  for (const [request, name, message] of cases) {
    const { outcome, code } = await host(request);
    assert.equal(outcome.ok, false, JSON.stringify(request));
    assert.equal(outcome.error.name, name, JSON.stringify(outcome));
    assert.match(outcome.error.message, message);
    assert.equal(code, 1);
  }
  assert.equal((await host('not json')).outcome.error.name, 'SyntaxError');
});
