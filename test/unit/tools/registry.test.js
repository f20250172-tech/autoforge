// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CancelledError, ConflictError, ForgeError, NotFoundError, SuspendSignal, TimeoutError, ValidationError,
} from '../../../src/core/errors.js';
import { MAX_RESULT_CHARS, createToolRegistry } from '../../../src/tools/registry.js';

/** @type {any} */
const ctx = { workspace: null, services: {} };
/** @param {Record<string, unknown>} [patch] @returns {any} */
const tool = (patch = {}) => ({
  name: 'demo.echo',
  description: 'Echo a text.',
  risk: 'safe',
  source: 'builtin',
  inputSchema: {
    type: 'object', required: ['text'], additionalProperties: false,
    properties: { text: { type: 'string' }, times: { type: 'integer', default: 1 } },
  },
  handler: async (/** @type {any} */ input) => input,
  ...patch,
});
/** @param {any} handler @param {Record<string, unknown>} [patch] @param {object} [options] */
function registryWith(handler, patch = {}, options) {
  const registry = createToolRegistry(options);
  registry.register(tool({ inputSchema: { type: 'object' }, handler, ...patch }));
  return registry;
}

test('registers, finds, filters and unregisters tools', () => {
  const registry = createToolRegistry();
  registry.register(tool());
  registry.register(tool({ name: 'cap.zip-it.pack', risk: 'write', source: 'capability:zip-it' }));
  assert.equal(registry.get('demo.echo')?.risk, 'safe');
  assert.deepEqual(registry.list().map((t) => t.name), ['cap.zip-it.pack', 'demo.echo']);
  assert.deepEqual(registry.list({ source: 'builtin' }).map((t) => t.name), ['demo.echo']);
  assert.deepEqual(registry.list({ risk: ['write', 'exec'] }).map((t) => t.name), ['cap.zip-it.pack']);
  assert.throws(() => registry.register(tool()), ConflictError);
  registry.unregister('demo.echo');
  registry.unregister('demo.echo');
  assert.equal(registry.get('demo.echo'), undefined);
  registry.register(tool());
});

test('refuses incomplete definitions', () => {
  const registry = createToolRegistry();
  for (const patch of [
    { name: 'Bad Name' }, { name: '' }, { name: '__proto__' }, { description: ' ' }, { risk: 'high' }, { handler: null },
    { inputSchema: null },
  ]) {
    assert.throws(() => registry.register(tool(patch)), ValidationError, JSON.stringify(patch));
  }
  assert.equal(registry.list().length, 0);
});

test('invoke validates input, names the tool and fills in defaults without touching the caller\'s object', async () => {
  const registry = createToolRegistry();
  registry.register(tool());
  const input = { text: 'a' };
  assert.deepEqual(await registry.invoke('demo.echo', input, ctx), { text: 'a', times: 1 });
  assert.deepEqual(input, { text: 'a' });
  for (const bad of [undefined, null, 'x', [], { text: 1 }, { text: 'a', extra: 1 }]) {
    await assert.rejects(registry.invoke('demo.echo', bad, ctx), (err) => (
      err instanceof ValidationError && err.message.includes('demo.echo') && err.errors.length > 0
    ), JSON.stringify(bad));
  }
  await assert.rejects(registry.invoke('demo.nope', {}, ctx), NotFoundError);
  await assert.rejects(registry.invoke('constructor', {}, ctx), NotFoundError);
});

test('results are plain JSON', async () => {
  /** @param {unknown} value */
  const result = (value) => registryWith(async () => value).invoke('demo.echo', {}, ctx);
  assert.equal(await result(undefined), null);
  assert.equal(await result(() => {}), null);
  assert.deepEqual(await result({ a: undefined, d: new Date(0), n: NaN }), { d: '1970-01-01T00:00:00.000Z', n: null });
  /** @type {any} */
  const circular = {};
  circular.self = circular;
  await assert.rejects(result(circular), /demo\.echo.*not JSON/s);
  await assert.rejects(result(10n), ForgeError);
  const long = /** @type {string} */ (await result(`start${'x'.repeat(MAX_RESULT_CHARS)}end`));
  assert.ok(long.length <= MAX_RESULT_CHARS);
  assert.match(long, /^start.*omitted.*end$/s);
});

test('errors: ForgeErrors and signals pass through, others are wrapped with the tool name', async () => {
  /** @param {unknown} err */
  const failing = (err) => registryWith(() => { throw err; }).invoke('demo.echo', {}, ctx);
  for (const err of [new ValidationError('x'), new CancelledError(), new SuspendSignal('paused')]) {
    await assert.rejects(failing(err), (thrown) => thrown === err);
  }
  await assert.rejects(failing(new TypeError('boom')), (err) => (
    err instanceof ForgeError && err.code === 'E_TOOL' && /demo\.echo.*boom/.test(err.message)
  ));
  await assert.rejects(failing(new DOMException('inner timeout', 'AbortError')), (err) => (
    err instanceof ForgeError && err.code === 'E_TOOL'
  ), 'an AbortError nobody asked for must not look like a cancelled run');
});

test('a slow tool is stopped at its deadline and told to stop', async () => {
  let aborted = false;
  /** @param {any} _input @param {any} c */
  const slow = (_input, c) => new Promise((_, reject) => {
    c.signal.addEventListener('abort', () => {
      aborted = true;
      reject(new CancelledError());
    });
  });
  await assert.rejects(registryWith(slow, { timeoutMs: 20 }).invoke('demo.echo', {}, ctx), TimeoutError);
  assert.equal(aborted, true);
  await assert.rejects(registryWith(slow, {}, { defaultTimeoutMs: 20 }).invoke('demo.echo', {}, ctx), TimeoutError);
  const dynamic = registryWith(slow, { timeoutMs: (/** @type {any} */ input) => input.ms });
  await assert.rejects(dynamic.invoke('demo.echo', { ms: 15 }, ctx), /15 ms/);
});

test('a tool that ignores its signal is abandoned; its late failure harms nobody', async () => {
  /** @type {(err: Error) => void} */
  let rejectLate = () => {};
  const deaf = () => new Promise((_, reject) => { rejectLate = reject; });
  const registry = registryWith(deaf, { timeoutMs: 10 }, { settleGraceMs: 10 });
  await assert.rejects(registry.invoke('demo.echo', {}, ctx), TimeoutError);
  rejectLate(new Error('late'));
  await new Promise((resolve) => setImmediate(resolve)); // an unhandled rejection would fail this test
});

test('cancelling rejects with CancelledError after the tool has cleaned up, and leaves no listener behind', async () => {
  const controller = new AbortController();
  let cleaned = false;
  let calls = 0;
  /** @param {any} _input @param {any} c */
  const handler = async (_input, c) => {
    calls++;
    await new Promise((resolve) => c.signal.addEventListener('abort', resolve));
    await new Promise((resolve) => setImmediate(resolve));
    cleaned = true;
    return 'too late';
  };
  const registry = registryWith(handler);
  const pending = registry.invoke('demo.echo', {}, { ...ctx, signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(pending, CancelledError);
  assert.equal(cleaned, true);
  await assert.rejects(registry.invoke('demo.echo', {}, { ...ctx, signal: controller.signal }), CancelledError);
  assert.equal(calls, 1, 'an already cancelled call must not start the tool');

  let listeners = 0;
  const signal = new AbortController().signal;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (/** @type {any[]} */ ...a) => { listeners++; Reflect.apply(add, signal, a); };
  signal.removeEventListener = (/** @type {any[]} */ ...a) => { listeners--; Reflect.apply(remove, signal, a); };
  await registryWith(async () => 1).invoke('demo.echo', {}, { ...ctx, signal });
  assert.equal(listeners, 0);
});

test('describe gives one block per tool', () => {
  const registry = createToolRegistry();
  registry.register(tool());
  registry.register(tool({ name: 'demo.other', description: 'Other.' }));
  const text = registry.describe(['demo.echo', 'demo.echo']);
  assert.equal(text, `### demo.echo\nEcho a text.\nInput schema: ${JSON.stringify(tool().inputSchema)}`);
  assert.match(registry.describe(), /### demo\.echo[\s\S]*\n\n### demo\.other/);
  assert.equal(registry.describe([]), '');
  assert.throws(() => registry.describe(['nope']), NotFoundError);
});
