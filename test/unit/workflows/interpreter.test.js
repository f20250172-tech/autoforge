// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import path from 'node:path';
import { CancelledError, ForgeError, LlmUnavailableError, PolicyError } from '../../../src/core/errors.js';
import { registerBuiltinTools } from '../../../src/tools/builtin.js';
import { START, createWorld } from './helpers.js';

const NODE = process.execPath;
/** Allows this Node binary whatever its file name is. */
const anyCommand = { assertCommandAllowed: () => {} };

/* ── scope, control flow ───────────────────────────────────────────────────────────────────── */

test('set, templates and the run output', async (t) => {
  const w = createWorld(t);
  const run = await w.run(
    [
      { id: 'one', type: 'set', values: { list: [1, 2], who: '{{ inputs.name }}' } },
      { id: 'two', type: 'set', values: { copy: '{{ vars.list }}', text: 'for {{ vars.who }} at {{ now }} in {{ run.id }}' } },
    ],
    { inputs: { type: 'object', properties: { name: { type: 'string', default: 'Ada' } } }, output: { vars: '{{ vars }}', first: '{{ steps.one.output.list.0 }}' } },
  );
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  assert.deepEqual(run.output, {
    vars: { list: [1, 2], who: 'Ada', copy: [1, 2], text: `for Ada at ${new Date(START).toISOString()} in ${run.id}` },
    first: 1,
  });
  assert.deepEqual(w.trace(run.id), ['one started', 'one finished', 'two started', 'two finished']);
});

test('"if" skips a step and its output is null; the default output maps every step', async (t) => {
  const w = createWorld(t);
  const run = await w.run([
    { id: 'no', type: 'set', values: { a: 1 }, if: { eq: ['{{ inputs.x }}', 2] } },
    { id: 'yes', type: 'set', values: { a: '{{ vars.a }}!' }, if: { eq: ['{{ inputs.x }}', 1] } },
  ], {}, { x: 1 });
  assert.deepEqual(run.output, { no: null, yes: { a: '!' } });
  assert.deepEqual(w.trace(run.id), ['no skipped', 'yes started', 'yes finished']);
});

test('branch runs one side and yields the output of its last step', async (t) => {
  const w = createWorld(t);
  const steps = [
    {
      id: 'b', type: 'branch', condition: { gt: ['{{ inputs.n }}', 5] },
      then: [{ id: 'big', type: 'set', values: { size: 'big' } }],
      else: [{ id: 'small', type: 'set', values: { size: 'small' } }],
    },
    { id: 'after', type: 'set', values: { seen: '{{ vars.size }}/{{ steps.big.output }}' } },
  ];
  const big = await w.run(steps, {}, { n: 9 });
  assert.deepEqual(big.output, { b: { size: 'big' }, big: { size: 'big' }, after: { seen: 'big/{"size":"big"}' } });
  const small = await w.run(steps, {}, { n: 1 });
  assert.deepEqual(small.output, { b: { size: 'small' }, small: { size: 'small' }, after: { seen: 'small/' } });
  const without = await w.run([{ ...steps[0], else: undefined }].map((s) => JSON.parse(JSON.stringify(s))), {}, { n: 1 });
  assert.deepEqual(without.output, { b: null });
});

test('foreach scopes its variable, nests, and collects the last output of every item', async (t) => {
  const w = createWorld(t);
  const run = await w.run(
    [
      { id: 'init', type: 'set', values: { log: '' } },
      {
        id: 'outer', type: 'foreach', items: '{{ inputs.groups }}', as: 'group',
        steps: [
          {
            id: 'inner', type: 'foreach', items: '{{ group.list }}',
            steps: [{ id: 'add', type: 'set', values: { log: '{{ vars.log }}{{ group.name }}{{ index }}{{ item }} ' } }],
          },
          { id: 'sum', type: 'set', values: { last: '{{ group.name }}:{{ index }}' } },
        ],
      },
    ],
    { output: { log: '{{ vars.log }}', outer: '{{ steps.outer.output }}', inner: '{{ steps.inner.output }}' } },
    { groups: [{ name: 'a', list: ['x', 'y'] }, { name: 'b', list: ['z'] }, { name: 'c', list: [] }] },
  );
  assert.deepEqual(run.output, {
    log: 'a0x a1y b0z ', outer: [{ last: 'a:0' }, { last: 'b:1' }, { last: 'c:2' }], inner: [],
  });
  const keys = w.engine.listSteps(run.id).map((s) => s.key);
  assert.ok(keys.includes('steps/outer/0/inner/1/add'), keys.join('\n'));
});

test('an output from the previous item is not visible to the next one', async (t) => {
  const w = createWorld(t);
  const run = await w.run(
    [{
      id: 'loop', type: 'foreach', items: [1, 2],
      steps: [
        { id: 'b', type: 'branch', condition: { eq: ['{{ item }}', 1] }, then: [{ id: 'only_first', type: 'set', values: { x: 'first' } }] },
        { id: 'look', type: 'set', values: { saw: '{{ steps.only_first.output.x }}' } },
      ],
    }],
    { output: '{{ steps.loop.output }}' },
  );
  assert.deepEqual(run.output, [{ saw: 'first' }, {}]);
});

test('foreach refuses anything but a list of acceptable length', async (t) => {
  const w = createWorld(t);
  const loop = { id: 'l', type: 'foreach', items: '{{ inputs.x }}', steps: [{ id: 'w', type: 'wait', ms: 0 }] };
  assert.match((await w.run([loop], {}, { x: 'text' })).error?.message ?? '', /must be a list, but it is a value of type string/);
  assert.match((await w.run([loop], {}, {})).error?.message ?? '', /it is nothing/);
  const tooMany = await w.run([loop], {}, { x: Array(51).fill(0) });
  assert.equal(tooMany.error?.code, 'E_VALIDATION');
  assert.match(tooMany.error?.message ?? '', /51 items are more than the limit of 50/);
  assert.equal((await w.run([{ ...loop, maxItems: 51 }], {}, { x: Array(51).fill(0) })).status, 'succeeded');
});

/* ── step types ────────────────────────────────────────────────────────────────────────────── */

test('llm: text, JSON, roles and a cache salt per run', async (t) => {
  const w = createWorld(t);
  w.llm.on({ purpose: 'workflow.text' }, 'hello').on({ purpose: 'workflow.data' }, '{"n": 3}');
  const steps = [
    { id: 'text', type: 'llm', system: 'Be {{ inputs.mood }}', prompt: 'Say {{ inputs.what }}' },
    { id: 'data', type: 'llm', role: 'plan', prompt: 'count {{ steps.text.output }}', json: { type: 'object', required: ['n'] } },
  ];
  const run = await w.run(steps, {}, { mood: 'nice', what: 'hi {{ now }}' });
  assert.deepEqual(run.output, { text: 'hello', data: { n: 3 } });
  const [first, second] = w.llm.calls;
  assert.equal(first.role, 'fast');
  assert.deepEqual(first.messages, [{ role: 'system', content: 'Be nice' }, { role: 'user', content: 'Say hi {{ now }}' }], 'inserted text is not a template');
  assert.equal(first.runId, run.id);
  assert.ok(first.signal instanceof AbortSignal);
  assert.equal(second.role, 'plan');
  await w.run(steps, {}, { mood: 'nice', what: 'hi' });
  assert.notEqual(w.llm.calls[2].cacheSalt, first.cacheSalt);
});

test('tool: resolved input, project workspace and context', async (t) => {
  const w = createWorld(t);
  /** @type {any[]} */
  const seen = [];
  w.tool('t.echo', (input, ctx) => {
    seen.push({ input, workspace: ctx.workspace, runId: ctx.runId, signal: ctx.signal instanceof AbortSignal, services: ctx.services === w.services });
    return { got: input };
  });
  const run = await w.run([
    { id: 'a', type: 'tool', tool: 't.echo', input: { list: '{{ inputs.l }}', s: 'n={{ inputs.l.0 }}' }, workspace: 'project:{{ inputs.p }}' },
    { id: 'b', type: 'tool', tool: 't.echo' },
  ], {}, { l: [7], p: 'demo' });
  assert.deepEqual(run.output, { a: { got: { list: [7], s: 'n=7' } }, b: { got: {} } });
  const common = { runId: run.id, signal: true, services: true };
  assert.deepEqual(seen, [{ input: { list: [7], s: 'n=7' }, workspace: w.dir, ...common }, { input: {}, workspace: null, ...common }]);
});

test('a project reference cannot be turned into a path', async (t) => {
  const w = createWorld(t);
  w.tool('t.any', () => 1);
  const steps = [{ id: 'a', type: 'tool', tool: 't.any', workspace: 'project:{{ inputs.p }}' }];
  for (const p of ['../..', '/etc', 'demo/..', '', 'C:\\']) {
    assert.equal((await w.run(steps, {}, { p })).error?.code, 'E_POLICY', p);
  }
  assert.equal((await w.run(steps, {}, { p: 'missing' })).error?.code, 'E_NOT_FOUND');
});

test('agent: result, options and safe tools by default', async (t) => {
  /** @type {any[]} */
  const calls = [];
  /** @type {any} */
  let reply = { status: 'done', result: 'found it', steps: [] };
  const w = createWorld(t, { runAgent: /** @type {any} */ (async (/** @type {any} */ o) => (calls.push(o), reply)) });
  w.tool('t.look', () => 1);
  w.tools.register({ name: 't.change', description: 'x', inputSchema: {}, risk: 'write', source: 'builtin', handler: async () => 1 });
  const run = await w.run([
    { id: 'a', type: 'agent', goal: 'find {{ inputs.x }}' },
    { id: 'b', type: 'agent', goal: 'g', tools: ['t.change'], role: 'code', maxSteps: 3, workspace: 'project:demo' },
  ], {}, { x: 'keys' });
  assert.deepEqual(run.output, { a: 'found it', b: 'found it' });
  assert.equal(calls[0].goal, 'find keys');
  assert.deepEqual(calls[0].toolNames, ['t.look']);
  assert.equal(calls[0].toolCtx.workspace, null);
  assert.deepEqual([calls[1].toolNames, calls[1].role, calls[1].maxSteps, calls[1].toolCtx.workspace], [['t.change'], 'code', 3, w.dir]);
  reply = { status: 'max_steps', result: 'half', steps: [1, 2] };
  const unfinished = await w.run([{ id: 'a', type: 'agent', goal: 'g' }]);
  assert.equal(unfinished.error?.code, 'E_AGENT_FAILED');
  assert.match(unfinished.error?.message ?? '', /step limit.*half/);
});

test('shell: runs in the project or in a private directory shared by the steps of the run', async (t) => {
  const w = createWorld(t, anyCommand);
  const print = 'process.stdout.write(process.cwd())';
  const run = await w.run([
    { id: 'project', type: 'shell', cmd: NODE, args: ['-e', print], cwd: 'project:demo' },
    { id: 'write', type: 'shell', cmd: NODE, args: ['-e', 'fs.writeFileSync("f.txt", process.argv[1])', '{{ inputs.text }}'] },
    { id: 'read', type: 'shell', cmd: NODE, args: ['-e', 'process.stdout.write(fs.readFileSync("f.txt", "utf8") + process.cwd())'] },
  ], {}, { text: 'a "b" $HOME ; rm' });
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  const output = /** @type {any} */ (run.output);
  assert.deepEqual(output.project, { code: 0, output: w.dir });
  const own = path.join(w.dir, 'tmp', `workflow-${run.id}`);
  assert.equal(output.read.output, `a "b" $HOME ; rm${own}`);
  assert.equal(fs.existsSync(own), false, 'removed after success');
});

test('shell: exit codes, failOnNonZero, timeouts and missing programs', async (t) => {
  const w = createWorld(t, anyCommand);
  const fail = { id: 'a', type: 'shell', cmd: NODE, args: ['-e', 'console.log("why"); process.exit(3)'] };
  const strict = await w.run([fail]);
  assert.equal(strict.error?.code, 'E_COMMAND');
  assert.match(strict.error?.message ?? '', /exit code 3\.\nwhy/);
  const lenient = await w.run([{ ...fail, failOnNonZero: false }]);
  assert.deepEqual(lenient.output, { a: { code: 3, output: 'why\n' } });
  const slow = await w.run([{ id: 'a', type: 'shell', cmd: NODE, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 200, failOnNonZero: false }]);
  assert.equal(slow.error?.code, 'E_TIMEOUT');
  const missing = await w.run([{ id: 'a', type: 'shell', cmd: 'forge-no-such-program', failOnNonZero: false }]);
  assert.match(missing.error?.message ?? '', /Could not start/);
});

test('shell: the real command policy applies to the rendered command', async (t) => {
  const w = createWorld(t, { runCommand: async () => assert.fail('must not run') });
  const run = await w.run([{ id: 'a', type: 'shell', cmd: '{{ inputs.c }}', args: ['x'] }], {}, { c: 'curl' });
  assert.equal(run.error?.code, 'E_POLICY');
});

test('leftover directories of finished runs are removed, those of waiting runs are kept', async (t) => {
  const w = createWorld(t, anyCommand);
  const shell = { id: 'a', type: 'shell', cmd: NODE, args: ['-e', '0'] };
  const failed = await w.run([{ ...shell, args: ['-e', 'process.exit(1)'] }]);
  const waiting = await w.run([shell, { id: 'h', type: 'human', kind: 'approval', title: 'x' }]);
  /** @param {{ id: string }} run */
  const exists = (run) => fs.existsSync(path.join(w.dir, 'tmp', `workflow-${run.id}`));
  await w.run([shell]);
  assert.deepEqual([exists(failed), exists(waiting)], [true, true], 'a failed run may still be retried');
  w.clock.advance(8 * 86_400_000);
  await w.run([shell]);
  assert.deepEqual([exists(failed), exists(waiting)], [false, true]);
});

/** @param {import('node:test').TestContext} t @param {http.RequestListener} listener */
async function serve(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
}
/** Local test servers are allowed, everything else keeps being checked by the caller. */
const allowAll = { assertSafeUrl: async (/** @type {string} */ url) => new URL(url) };

test('http: JSON in and out, text, status handling', async (t) => {
  /** @type {any[]} */
  const seen = [];
  const base = await serve(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, type: req.headers['content-type'], key: req.headers['x-key'], body });
    if (req.url === '/json') res.writeHead(200, { 'content-type': 'application/problem+json; charset=utf-8', 'set-cookie': 'sid=1' }).end('{"ok":[1]}');
    else if (req.url === '/bad-json') res.writeHead(200, { 'content-type': 'application/json' }).end('{oops');
    else if (req.url === '/big') res.writeHead(200, { 'content-type': 'text/plain' }).end('\u00e9'.repeat(150_000));
    else res.writeHead(404, { 'content-type': 'text/plain' }).end('nothing here');
  });
  const w = createWorld(t, allowAll);
  const run = await w.run([
    { id: 'json', type: 'http', url: '{{ inputs.base }}/json', headers: { 'X-Key': '{{ inputs.key }}' }, body: { a: '{{ inputs.list }}' } },
    { id: 'bad', type: 'http', url: '{{ inputs.base }}/bad-json' },
    { id: 'big', type: 'http', url: '{{ inputs.base }}/big' },
    { id: 'gone', type: 'http', method: 'put', url: '{{ inputs.base }}/x', body: 'plain', failOnHttpError: false },
  ], {}, { base, key: 'k', list: [1, 2] });
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  const out = /** @type {any} */ (run.output);
  assert.equal(out.json.status, 200);
  assert.deepEqual(out.json.body, { ok: [1] });
  assert.equal(out.json.headers['set-cookie'], undefined);
  assert.equal(out.bad.body, '{oops');
  assert.equal(out.big.body, '\u00e9'.repeat(100_000));
  assert.deepEqual([out.gone.status, out.gone.body], [404, 'nothing here']);
  assert.deepEqual(seen[0], { method: 'POST', url: '/json', type: 'application/json', key: 'k', body: '{"a":[1,2]}' });
  assert.equal(seen[1].method, 'GET');
  assert.deepEqual([seen[3].method, seen[3].body], ['PUT', 'plain']);
  const failed = await w.run([{ id: 'x', type: 'http', url: `${base}/x?token=hunter2` }]);
  assert.equal(failed.error?.code, 'E_HTTP_STATUS');
  assert.match(failed.error?.message ?? '', /answered 404: nothing here/);
  assert.ok(!JSON.stringify(failed.error).includes('hunter2'), 'query strings stay out of errors');
});

test('http: a request that was carried out does not fail because of an empty compressed answer', async (t) => {
  let orders = 0;
  const base = await serve(t, (req, res) => {
    if (req.method === 'POST') orders++;
    req.resume();
    if (req.url === '/damaged') res.writeHead(201, { 'content-encoding': 'gzip' }).end('this is not gzip');
    else res.writeHead(202, { 'content-encoding': 'gzip', 'content-length': 0 }).end();
  });
  const w = createWorld(t, allowAll);
  const run = /** @type {any} */ (await w.run([{ id: 'a', type: 'http', method: 'POST', url: `${base}/order`, body: { n: 1 } }]));
  assert.equal(run.status, 'succeeded', run.error?.message);
  assert.deepEqual([run.output.a.status, run.output.a.body, orders], [202, '', 1]);
  const damaged = await w.run([{ id: 'a', type: 'http', method: 'POST', url: `${base}/damaged`, body: { n: 1 } }]);
  assert.match(damaged.error?.message ?? '', /was answered with status 201, but the answer cannot be read/);
  assert.deepEqual([damaged.error?.details.status, damaged.error?.retryable], [201, false]);
});

test('http: local addresses are blocked, also behind a redirect', async (t) => {
  const w = createWorld(t);
  for (const url of ['http://127.0.0.1:1/', 'http://localhost:1/', 'http://[::1]:1/', 'http://[::ffff:127.0.0.1]:1/']) {
    assert.equal((await w.run([{ id: 'a', type: 'http', url }])).error?.code, 'E_POLICY', url);
  }
  /** @type {string[]} */
  const fetched = [];
  const w2 = createWorld(t, {
    fetchImpl: async (url) => {
      fetched.push(String(url));
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
    },
  });
  const redirected = await w2.run([{ id: 'a', type: 'http', url: 'http://93.184.216.34/' }]);
  assert.equal(redirected.error?.code, 'E_POLICY');
  assert.deepEqual(fetched, ['http://93.184.216.34/']);
  w2.services.settings.set('research', { allowLocal: true });
  assert.match((await w2.run([{ id: 'a', type: 'http', url: 'http://127.0.0.1/' }])).error?.message ?? '', /redirects more than 5 times/);
});

test('http: the address that is connected to is the address that was checked', async (t) => {
  const w = createWorld(t);
  let hits = 0;
  const base = await serve(t, (_req, res) => {
    hits++;
    res.end('INTERNAL');
  });
  // A hostile DNS server: a public address for the check, this computer for the connection.
  t.mock.method(dnsPromises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(dns, 'lookup', (/** @type {string} */ _host, /** @type {any} */ _options, /** @type {any} */ done) => {
    done(null, [{ address: '127.0.0.1', family: 4 }]);
  });
  const url = base.replace('127.0.0.1', 'rebind.example');
  const refused = await w.run([{ id: 'a', type: 'http', url }]);
  assert.equal(refused.error?.code, 'E_POLICY');
  assert.equal(hits, 0);
  w.services.settings.set('research', { allowLocal: true });
  const allowed = /** @type {any} */ (await w.run([{ id: 'a', type: 'http', url }]));
  assert.equal(allowed.output.a.body, 'INTERNAL');
});

test('http: a redirect to another site drops the headers, a POST becomes a GET', async (t) => {
  /** @type {any[]} */
  const seen = [];
  const other = await serve(t, (req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, key: req.headers['x-api-key'] });
    res.end('done');
  });
  const base = await serve(t, (req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, key: req.headers['x-api-key'] });
    res.writeHead(req.url === '/a' ? 307 : 302, { location: req.url === '/a' ? '/b' : `${other}/c` }).end();
  });
  const w = createWorld(t, allowAll);
  const run = await w.run([{ id: 'a', type: 'http', url: `${base}/a`, headers: { Authorization: 'Bearer s', 'X-Api-Key': 's' }, body: {} }]);
  assert.equal(/** @type {any} */ (run.output).a.body, 'done');
  assert.deepEqual(seen, [
    { method: 'POST', url: '/a', auth: 'Bearer s', key: 's' },
    { method: 'POST', url: '/b', auth: 'Bearer s', key: 's' },
    { method: 'GET', url: '/c', auth: undefined, key: undefined },
  ]);
});

test('http: timeouts cover a stalled body; bad headers do not leak their value', async (t) => {
  const base = await serve(t, (_req, res) => void res.writeHead(200, { 'content-type': 'text/plain' }).write('start'));
  const w = createWorld(t, allowAll);
  const slow = await w.run([{ id: 'a', type: 'http', url: base, timeoutMs: 100 }]);
  assert.equal(slow.error?.code, 'E_TIMEOUT');
  const header = await w.run([{ id: 'a', type: 'http', url: base, headers: { 'X-Key': '{{ inputs.k }}' } }], {}, { k: 'secret\r\nX-Evil: 1' });
  assert.equal(header.error?.code, 'E_VALIDATION');
  assert.ok(!JSON.stringify(header.error).includes('secret'));
  const refused = await w.run([{ id: 'a', type: 'http', url: 'http://127.0.0.1:1/' }]);
  assert.equal(refused.error?.code, 'E_HTTP');
});

test('build, research and workflow run as children', async (t) => {
  const w = createWorld(t);
  /** @type {any[]} */
  const inputs = [];
  w.engine.registerKind('build', async (_ctx, input) => (inputs.push(input), { projectId: 'p9', status: 'verified' }));
  w.engine.registerKind('research', async (_ctx, input) => (inputs.push(input), { answerMd: 'A' }));
  w.workflows.save({
    id: 'child', name: 'Child', steps: [{ id: 's', type: 'set', values: { v: 1 } }],
    inputs: { type: 'object', properties: { x: { type: 'number' }, y: { default: 5 } } }, output: ['{{ inputs.x }}', '{{ inputs.y }}'],
  });
  const steps = [
    { id: 'b', type: 'build', request: 'a {{ inputs.what }}\nsecond line', mode: 'auto', gates: { spec: true } },
    { id: 'r', type: 'research', question: 'why {{ steps.b.output.projectId }}', depth: 'quick' },
    { id: 'c', type: 'workflow', workflow: 'child', input: { x: '{{ inputs.n }}' } },
    { id: 'd', type: 'research', question: 'all of it', depth: 'deep', size: 'small' },
  ];
  const run = await w.run(steps, {}, { what: 'shop', n: 4 });
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  assert.deepEqual(run.output, { b: { projectId: 'p9', status: 'verified' }, r: { answerMd: 'A' }, c: [4, 5], d: { answerMd: 'A' } });
  assert.deepEqual(inputs, [
    { request: 'a shop\nsecond line', mode: 'auto', gates: { spec: true } }, { question: 'why p9', depth: 'quick' },
    { question: 'all of it', depth: 'deep', size: 'small' },
  ]);
  const children = w.engine.listRuns({ parentRunId: run.id });
  assert.deepEqual(children.map((c) => [c.kind, c.title, c.workflowId]).sort(), [
    ['build', 'Build: a shop', null], ['research', 'Research: all of it', null], ['research', 'Research: why p9', null], ['workflow', 'Child', 'child'],
  ]);
  assert.match((await w.run(steps, {}, { what: 'x', n: 'text' })).error?.message ?? '', /Invalid input for the workflow "child"/);
  w.workflows.setEnabled('child', false);
  assert.equal((await w.run(steps, {}, { what: 'x', n: 1 })).error?.code, 'E_CONFLICT');
  w.workflows.remove('child');
  assert.equal((await w.run(steps, {}, { what: 'x', n: 1 })).error?.code, 'E_NOT_FOUND');
});

test('a workflow that keeps starting itself is stopped', async (t) => {
  const w = createWorld(t);
  const run = await w.run([{ id: 'again', type: 'workflow', workflow: 'flow' }]);
  assert.equal(run.status, 'failed');
  assert.match(run.error?.message ?? '', /nested more than 10 runs deep/);
  assert.equal(w.engine.listRuns({ workflowId: 'flow' }).length, 12);
});

test('wait keeps its deadline and human answers become the output', async (t) => {
  const w = createWorld(t);
  const run = await w.run([
    { id: 'w', type: 'wait', ms: 5000 },
    { id: 'form', type: 'human', kind: 'input', title: 'Hi {{ inputs.n }}', body: 'b {{ now }}', schema: { type: 'object', required: ['age'] } },
    { id: 'pick', type: 'human', kind: 'choice', title: 'Pick', options: [{ value: '{{ steps.form.output.age }}', label: 'Age' }, { value: 'x', label: 'X' }] },
  ], {}, { n: 'Bo' });
  assert.equal(run.status, 'waiting_human');
  assert.equal(w.clock.now(), START + 5000);
  const [task] = w.engine.listHumanTasks({ runId: run.id });
  assert.deepEqual([task.title, task.body], ['Hi Bo', `b ${new Date(START).toISOString()}`]);
  await w.answer(run.id, { age: 41 });
  const done = await w.answer(run.id, { value: '41' });
  assert.deepEqual(done.output, { w: null, form: { age: 41 }, pick: { value: '41' } });
  assert.deepEqual(w.trace(run.id), ['w', 'form', 'pick'].flatMap((id) => [`${id} started`, `${id} finished`]), 'logged once in spite of the replays');
});

test('a choice whose options collapse into the same value fails instead of confusing the person', async (t) => {
  const w = createWorld(t);
  const options = ['a', 'b'].map((k) => ({ value: `{{ inputs.${k} }}`, label: k }));
  const step = { id: 'c', type: 'human', kind: 'choice', title: 't', options };
  assert.equal((await w.run([step], {}, { a: '1', b: '1' })).error?.code, 'E_VALIDATION');
  assert.equal((await w.run([step], {}, { a: '1' })).error?.code, 'E_VALIDATION');
});

/* ── durability and errors ─────────────────────────────────────────────────────────────────── */

test('nothing runs twice when the run resumes, also inside foreach and branch', async (t) => {
  const w = createWorld(t);
  /** @type {string[]} */
  const calls = [];
  w.tool('t.count', (input) => (calls.push(input.n), `${input.n}#${calls.length}`));
  const steps = [
    { id: 'before', type: 'tool', tool: 't.count', input: { n: 'before' } },
    {
      id: 'loop', type: 'foreach', items: ['x', 'y'],
      steps: [
        { id: 'pre', type: 'tool', tool: 't.count', input: { n: 'pre-{{ item }}' } },
        { id: 'keep', type: 'set', values: { acc: '{{ steps.pre.output }}' } },
        { id: 'ask', type: 'human', kind: 'approval', title: 'ok {{ item }} {{ vars.acc }}?' },
        { id: 'b', type: 'branch', condition: { truthy: '{{ steps.ask.output.approved }}' }, then: [{ id: 'act', type: 'tool', tool: 't.count', input: { n: 'act-{{ item }}' } }] },
      ],
    },
  ];
  const first = await w.run(steps, { output: '{{ steps.loop.output }}' });
  assert.equal(first.status, 'waiting_human');
  const second = await w.answer(first.id, { approved: true });
  assert.equal(second.status, 'waiting_human');
  assert.equal(w.engine.listHumanTasks({ runId: first.id, status: 'pending' })[0].title, 'ok y pre-y#4?');
  const done = await w.answer(first.id, { approved: false });
  assert.deepEqual(done.output, ['act-x#3', null]);
  assert.deepEqual(calls, ['before', 'pre-x', 'act-x', 'pre-y']);
});

test('a running run keeps the definition, input and time it started with', async (t) => {
  const w = createWorld(t);
  const run = await w.run([{ id: 'h', type: 'human', kind: 'approval', title: 'x' }, { id: 's', type: 'set', values: { v: 'old {{ now }}' } }]);
  w.workflows.save(w.define([{ id: 's', type: 'set', values: { v: 'new' } }]));
  w.workflows.remove('flow');
  w.clock.advance(1000);
  const done = await w.answer(run.id, { approved: true });
  assert.deepEqual(done.output, { h: { approved: true }, s: { v: `old ${new Date(START).toISOString()}` } });
});

test('continueOnError turns an error into data, for good', async (t) => {
  const w = createWorld(t);
  let calls = 0;
  w.tool('t.flaky', () => {
    if (++calls === 1) throw new ForgeError('broken pipe', { code: 'E_X' });
    return 'fine';
  });
  const run = await w.run([
    { id: 'a', type: 'tool', tool: 't.flaky', continueOnError: true },
    { id: 'h', type: 'human', kind: 'approval', title: '{{ steps.a.output.error }}' },
    { id: 's', type: 'set', values: { saw: '{{ steps.a.output.error }}' } },
  ]);
  assert.equal(w.engine.listHumanTasks({ runId: run.id })[0].title, 'broken pipe');
  const done = await w.answer(run.id, { approved: true });
  assert.deepEqual(done.output, { a: { error: 'broken pipe' }, h: { approved: true }, s: { saw: 'broken pipe' } });
  assert.equal(calls, 1, 'the failed step was not tried again after the pause');
  assert.ok(w.trace(run.id).includes('a failed'));
});

test('continueOnError on a foreach covers its body and stays stable across a resume', async (t) => {
  const w = createWorld(t);
  /** @type {number[]} */
  const calls = [];
  w.tool('t.second', (input) => {
    calls.push(input.n);
    if (input.n === 2 && calls.length <= 2) throw new ForgeError('no two');
    return input.n;
  });
  const run = await w.run([
    { id: 'l', type: 'foreach', items: [1, 2, 3], continueOnError: true, steps: [{ id: 'k', type: 'set', values: { last: '{{ item }}' } }, { id: 't', type: 'tool', tool: 't.second', input: { n: '{{ item }}' } }] },
    { id: 'bad', type: 'foreach', items: '{{ inputs.none }}', continueOnError: true, steps: [{ id: 'z', type: 'wait', ms: 0 }] },
    { id: 'h', type: 'human', kind: 'approval', title: 'x' },
    { id: 's', type: 'set', values: { last: '{{ vars.last }}' } },
  ], { output: ['{{ steps.l.output }}', '{{ steps.s.output.last }}', '{{ steps.bad.output.error }}'] });
  const done = await w.answer(run.id, { approved: true });
  assert.deepEqual(done.output, [{ error: 'no two' }, 2, 'Step "bad": "items" must be a list, but it is nothing']);
  assert.deepEqual(calls, [1, 2]);
  assert.equal(w.trace(run.id).filter((line) => line === 'bad started').length, 1);
});

test('a failed child run can be caught, and its later retry does not change the outcome', async (t) => {
  const w = createWorld(t);
  let broken = true;
  w.engine.registerKind('build', async () => {
    if (broken) throw new ForgeError('tests fail');
    return 'built';
  });
  const run = await w.run([
    { id: 'b', type: 'build', request: 'x', continueOnError: true },
    { id: 'h', type: 'human', kind: 'approval', title: 'x' },
  ]);
  assert.equal(run.status, 'waiting_human');
  broken = false;
  const [child] = w.engine.listRuns({ parentRunId: run.id });
  w.engine.retryRun(child.id);
  const done = await w.answer(run.id, { approved: true });
  assert.equal(done.status, 'succeeded');
  assert.match(/** @type {any} */ (done.output).b.error, /failed: tests fail/);
});

test('retrying a run retries its failed child, which continues where it stopped', async (t) => {
  const w = createWorld(t);
  let failures = 2;
  let specs = 0;
  w.engine.registerKind('build', async (ctx) => {
    await ctx.step('spec', () => ++specs);
    if (failures-- > 0) throw new ForgeError('tests fail');
    return 'built';
  });
  let run = await w.run([{ id: 'l', type: 'foreach', items: [1], steps: [{ id: 'b', type: 'build', request: 'x' }] }]);
  assert.equal(run.error?.code, 'E_CHILD_FAILED');
  w.engine.retryRun(run.id);
  run = await w.engine.runToCompletion(run.id);
  assert.equal(run.status, 'failed', 'the second failure is reported, not retried without end');
  assert.equal(failures, 0);
  w.engine.retryRun(run.id);
  run = await w.engine.runToCompletion(run.id);
  assert.deepEqual(run.output, { b: 'built', l: ['built'] });
  assert.equal(w.engine.listRuns({ parentRunId: run.id }).length, 1);
  assert.equal(specs, 1);
});

test('without continueOnError the run fails, and a retry continues at the failed step', async (t) => {
  const w = createWorld(t);
  /** @type {string[]} */
  const calls = [];
  let broken = true;
  w.tool('t.step', (input) => {
    calls.push(input);
    if (input === 'two' && broken) throw new ForgeError('later', { code: 'E_LATER' });
    return input;
  });
  const steps = ['one', 'two'].map((id) => ({ id, type: 'tool', tool: 't.step', input: id }));
  const failed = await w.run([{ id: 'b', type: 'branch', condition: { truthy: 1 }, then: steps }]);
  assert.equal(failed.error?.code, 'E_LATER');
  broken = false;
  w.engine.retryRun(failed.id);
  const done = await w.engine.runToCompletion(failed.id);
  assert.deepEqual(done.output, { one: 'one', two: 'two', b: 'two' });
  assert.deepEqual(calls, ['one', 'two', 'two']);
});

test('an exhausted model quota suspends the run even under continueOnError', async (t) => {
  const w = createWorld(t);
  w.llm.on({}, 'ok').fail({}, new LlmUnavailableError('none', { retryAt: START + 60_000 }));
  w.workflows.save(w.define([
    { id: 'l', type: 'foreach', items: [1], continueOnError: true, steps: [{ id: 'a', type: 'llm', prompt: 'x', continueOnError: true }] },
  ]));
  const { id } = w.workflows.start('flow');
  const waiting = await w.engine.runToCompletion(id, { waitForTimers: false });
  assert.deepEqual([waiting.status, waiting.wakeAt], ['waiting_quota', START + 60_000]);
  assert.deepEqual((await w.engine.runToCompletion(id)).output, { a: 'ok', l: ['ok'] });
});

test('cancelling wins over continueOnError, whatever error the abort causes', async (t) => {
  const w = createWorld(t);
  let after = 0;
  w.tool('t.after', () => void after++);
  for (const makeError of [() => new Error('socket closed'), () => new CancelledError()]) {
    w.tools.unregister('t.hang');
    /** @type {() => void} */
    let entered = () => {};
    const running = new Promise((resolve) => { entered = () => resolve(undefined); });
    w.tool('t.hang', (_input, ctx) => new Promise((_resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(makeError()));
      entered();
    }));
    w.workflows.save(w.define([
      { id: 'a', type: 'tool', tool: 't.hang', continueOnError: true },
      { id: 'b', type: 'tool', tool: 't.after' },
    ]));
    const { id } = w.workflows.start('flow');
    w.engine.tick();
    await running;
    w.engine.cancelRun(id);
    await w.engine.idle();
    assert.equal(w.engine.getRun(id).status, 'cancelled');
  }
  assert.equal(after, 0);
});

test('an AbortError that nobody asked for is an ordinary failure, not an endless restart', async (t) => {
  const w = createWorld(t, {
    runCommand: async () => {
      throw new DOMException('aborted by the library', 'AbortError');
    },
    assertCommandAllowed: () => {},
  });
  const run = await w.run([{ id: 'a', type: 'shell', cmd: 'node' }]);
  assert.deepEqual([run.status, run.attempt, run.error?.code], ['failed', 1, 'E_ABORTED']);
});

test('results that are not JSON are caught like any other error', async (t) => {
  const w = createWorld(t, { runAgent: /** @type {any} */ (async () => ({ status: 'done', result: 10n, steps: [] })) });
  const run = await w.run([{ id: 'a', type: 'agent', goal: 'x', continueOnError: true }]);
  assert.match(/** @type {any} */ (run.output).a.error, /cannot be stored as JSON/);
});

test('the real agent loop, tools and policy work together', async (t) => {
  const w = createWorld(t);
  registerBuiltinTools(w.tools);
  fs.writeFileSync(path.join(w.dir, 'note.txt'), 'the answer is 42');
  w.llm
    .on({ purpose: 'agent.step' }, '{"thought": "look", "tool": "fs.read", "input": {"path": "note.txt"}}', 1)
    .on({ purpose: 'agent.step', match: /the answer is 42/ }, '{"thought": "found", "final": {"answer": 42}}');
  const run = await w.run([
    { id: 'a', type: 'agent', goal: 'Find the answer.', workspace: 'project:demo' },
    { id: 's', type: 'shell', cmd: 'node', args: ['-e', 'console.log(6 * 7)'] },
  ]);
  assert.deepEqual(run.output, { a: { answer: 42 }, s: { code: 0, output: '42\n' } }, JSON.stringify(run.error));
  assert.ok(w.engine.listEvents(run.id).some((e) => e.message === 'Agent "a", step 1: fs.read'));
});

test('a refused command under continueOnError keeps its message', async (t) => {
  const w = createWorld(t, { assertCommandAllowed: () => { throw new PolicyError('not allowed here'); } });
  const run = await w.run([{ id: 'a', type: 'shell', cmd: 'node', continueOnError: true }]);
  assert.deepEqual(run.output, { a: { error: 'not allowed here' } });
});

test('a run whose workflow is gone, or whose input no longer fits, fails clearly', async (t) => {
  const w = createWorld(t);
  const gone = w.engine.createRun({ kind: 'workflow', title: 'x', input: { workflowId: 'nope' } });
  assert.equal((await w.engine.runToCompletion(gone.id)).error?.code, 'E_NOT_FOUND');
  const empty = w.engine.createRun({ kind: 'workflow', title: 'x' });
  assert.equal((await w.engine.runToCompletion(empty.id)).error?.code, 'E_NOT_FOUND');
});
