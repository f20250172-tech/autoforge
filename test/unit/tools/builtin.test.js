// @ts-check
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mock, test } from 'node:test';
import zlib from 'node:zlib';
import {
  CancelledError, ForgeError, NotFoundError, PolicyError, ValidationError,
} from '../../../src/core/errors.js';
import { deepMerge } from '../../../src/core/util.js';
import { registerBuiltinTools } from '../../../src/tools/builtin.js';
import { createToolRegistry } from '../../../src/tools/registry.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @param {Record<string, any>} [stored] @returns {any} read-only settings */
const fakeSettings = (stored = {}) => ({
  get: (/** @type {string} */ key, /** @type {any} */ fallback) => deepMerge(fallback, stored[key]),
});

/** @param {import('node:test').TestContext} t @param {{ settings?: any, services?: any, signal?: AbortSignal }} [o] */
function setup(t, o = {}) {
  const workspace = useTempDir(t);
  const registry = createToolRegistry();
  registerBuiltinTools(registry);
  /** @type {any} */
  const ctx = { workspace, signal: o.signal, services: { settings: fakeSettings(o.settings), ...o.services } };
  return {
    workspace,
    registry,
    ctx,
    /** @param {string} name @param {unknown} input @returns {Promise<any>} */
    run: (name, input) => registry.invoke(name, input, ctx),
    /** @param {string} rel @param {string | Uint8Array} data */
    put(rel, data) {
      const file = path.join(workspace, ...rel.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      return file;
    },
    /** @param {string} rel */
    text: (rel) => fs.readFileSync(path.join(workspace, ...rel.split('/')), 'utf8'),
  };
}

test('registers exactly the documented tools with their risks', (t) => {
  const { registry } = setup(t);
  assert.deepEqual(Object.fromEntries(registry.list().map((x) => [x.name, x.risk])), {
    'fs.list': 'safe', 'fs.read': 'safe', 'fs.search': 'safe', 'fs.write': 'write', 'fs.patch': 'write',
    'fs.delete': 'write', 'shell.run': 'exec', 'http.fetch': 'network', 'web.search': 'network', 'web.read': 'network',
    'kb.search': 'safe', 'kb.add': 'write',
  });
  assert.ok(registry.list().every((x) => x.source === 'builtin' && x.inputSchema.additionalProperties === false));
});

test('file and command tools need a workspace and stay inside it', async (t) => {
  const { registry, ctx, run, workspace } = setup(t);
  const outside = useTempDir(t);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  fs.symlinkSync(outside, path.join(workspace, 'link'), 'junction');
  /** @type {Array<[string, (p: string) => any]>} */
  const tools = [
    ['fs.list', (dir) => ({ dir })],
    ['fs.read', (p) => ({ path: p })],
    ['fs.write', (p) => ({ path: p, content: 'x' })],
    ['fs.patch', (p) => ({ path: p, search: 'secret', replace: 'x' })],
    ['fs.delete', (p) => ({ path: p })],
  ];
  for (const [name, input] of tools) {
    for (const bad of ['../x', '/etc/passwd', 'C:\\x', '..\\x', 'a/../../x', 'link/secret.txt', 'a\0b']) {
      await assert.rejects(run(name, input(bad)), PolicyError, `${name} ${JSON.stringify(bad)}`);
    }
    await assert.rejects(registry.invoke(name, input('a'), { ...ctx, workspace: null }), PolicyError, name);
  }
  await assert.rejects(registry.invoke('fs.search', { pattern: 'x' }, { ...ctx, workspace: null }), PolicyError);
  await assert.rejects(registry.invoke('shell.run', { cmd: 'node' }, { ...ctx, workspace: null }), PolicyError);
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'secret');
  assert.deepEqual((await run('fs.search', { pattern: 'secret' })).matches, []);
});

test('fs.list gives project-relative paths and reports truncation', async (t) => {
  const { run, put } = setup(t);
  for (const f of ['b.js', 'src/a.js', 'src/deep/c.js', 'node_modules/x/index.js']) put(f, '');
  assert.deepEqual(await run('fs.list', {}), { files: ['b.js', 'src/a.js', 'src/deep/c.js'], truncated: false });
  assert.deepEqual(await run('fs.list', { dir: './src/' }), { files: ['src/a.js', 'src/deep/c.js'], truncated: false });
  assert.deepEqual(await run('fs.list', { maxFiles: 2 }), { files: ['b.js', 'src/a.js'], truncated: true });
  assert.deepEqual(await run('fs.list', { maxFiles: 3, dir: '' }), {
    files: ['b.js', 'src/a.js', 'src/deep/c.js'], truncated: false,
  });
  await assert.rejects(run('fs.list', { dir: 'nope' }), NotFoundError);
  await assert.rejects(run('fs.list', { dir: 'b.js' }), ValidationError);
});

test('fs.read caps bytes, keeps characters whole and refuses binaries and folders', async (t) => {
  const { run, put, workspace } = setup(t);
  put('a.txt', 'héllo');
  put('empty', '');
  put('img.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  put('big.txt', 'x'.repeat(200_001));
  assert.deepEqual(await run('fs.read', { path: 'a.txt' }), { path: 'a.txt', content: 'héllo', truncated: false });
  assert.deepEqual(await run('fs.read', { path: 'a.txt', maxBytes: 2 }), { path: 'a.txt', content: 'h', truncated: true });
  assert.deepEqual(await run('fs.read', { path: 'empty' }), { path: 'empty', content: '', truncated: false });
  const big = await run('fs.read', { path: 'big.txt' });
  assert.equal(big.content.length, 200_000);
  assert.equal(big.truncated, true);
  await assert.rejects(run('fs.read', { path: 'img.png' }), /binary/);
  await assert.rejects(run('fs.read', { path: '.' }), /folder/);
  await assert.rejects(run('fs.read', { path: 'nope.txt' }), (err) => (
    err instanceof NotFoundError && err.message.includes('nope.txt') && !err.message.includes(workspace)
  ));
  await assert.rejects(run('fs.read', { path: 'a.txt/b' }), ValidationError);
});

test('fs.search finds plain text and regular expressions', async (t) => {
  const { run, put } = setup(t);
  put('a.js', 'const a = 1;\r\n  // a.b (x)\r\nconst b = 2;\n');
  put('sub/b.js', 'axb\nconst c = 3;\n');
  put('bin.dat', Buffer.from('const\0'));
  assert.deepEqual(await run('fs.search', { pattern: 'a.b (' }), { matches: [{ path: 'a.js', line: 2, text: '// a.b (x)' }] });
  assert.deepEqual((await run('fs.search', { pattern: '^const \\w = [23];$', regex: true })).matches, [
    { path: 'a.js', line: 3, text: 'const b = 2;' }, { path: 'sub/b.js', line: 2, text: 'const c = 3;' },
  ]);
  assert.equal((await run('fs.search', { pattern: 'const', maxResults: 2 })).matches.length, 2);
  assert.equal((await run('fs.search', { pattern: 'const', regex: true, maxResults: 1 })).matches.length, 1);
  assert.deepEqual(await run('fs.search', { pattern: 'CONST' }), { matches: [] });
  await assert.rejects(run('fs.search', { pattern: '(', regex: true }), ValidationError);
  await assert.rejects(run('fs.search', { pattern: '' }), ValidationError);
});

test('a catastrophic regular expression neither blocks the process nor survives cancellation', async (t) => {
  const controller = new AbortController();
  const { run, put } = setup(t, { signal: controller.signal });
  put('a.txt', `${'a'.repeat(60)}!`);
  const pending = run('fs.search', { pattern: '^(a+)+$', regex: true });
  setTimeout(() => controller.abort(), 100); // only fires if the event loop is free
  await assert.rejects(pending, CancelledError);
});

test('fs.write creates folders, replaces content and counts bytes', async (t) => {
  const { run, text, workspace } = setup(t);
  assert.deepEqual(await run('fs.write', { path: 'x/y.txt', content: 'é\n' }), { path: 'x/y.txt', bytes: 3 });
  await run('fs.write', { path: 'x/y.txt', content: '' });
  assert.equal(text('x/y.txt'), '');
  await assert.rejects(run('fs.write', { path: 'x', content: 'a' }), /folder/);
  await assert.rejects(run('fs.write', { path: 'x/y.txt/z', content: 'a' }), ValidationError);
  assert.deepEqual(fs.readdirSync(path.join(workspace, 'x')), ['y.txt'], 'no temporary files are left');
});

test('fs.patch needs exactly one match and leaves the file alone otherwise', async (t) => {
  const { run, put, text } = setup(t);
  put('a.js', '\uFEFFone\r\ntwo\r\ntwo\r\nthree\r\n');
  assert.deepEqual(await run('fs.patch', { path: 'a.js', search: 'three', replace: '$& 3\nfour' }), {
    path: 'a.js', replaced: true,
  });
  const patched = '\uFEFFone\r\ntwo\r\ntwo\r\n$& 3\r\nfour\r\n';
  assert.equal(text('a.js'), patched);
  await assert.rejects(run('fs.patch', { path: 'a.js', search: 'two', replace: 'x' }), /matches 2 places/);
  await assert.rejects(run('fs.patch', { path: 'a.js', search: 'zwei', replace: 'x' }), /does not match/);
  await assert.rejects(run('fs.patch', { path: 'a.js', search: '', replace: 'x' }), /empty SEARCH/);
  await assert.rejects(run('fs.patch', { path: 'b.js', search: 'a', replace: 'x' }), NotFoundError);
  assert.equal(text('a.js'), patched);
  const latin1 = put('latin1.txt', Buffer.from('caf\xe9 is a word here\nline two of the text\n', 'latin1'));
  await assert.rejects(run('fs.patch', { path: 'latin1.txt', search: 'line two of the text', replace: 'x' }), /UTF-8/);
  assert.equal(fs.readFileSync(latin1).includes(0xe9), true);
});

test('fs.delete removes files and folders but never the project', async (t) => {
  const { run, put, workspace } = setup(t);
  put('a.txt', '');
  put('dir/sub/b.txt', '');
  assert.deepEqual(await run('fs.delete', { path: 'a.txt' }), { deleted: true });
  assert.deepEqual(await run('fs.delete', { path: 'a.txt' }), { deleted: false });
  assert.deepEqual(await run('fs.delete', { path: 'dir' }), { deleted: true });
  assert.deepEqual(fs.readdirSync(workspace), []);
  for (const p of ['.', './', 'x/..']) await assert.rejects(run('fs.delete', { path: p }), PolicyError, p);
  assert.ok(fs.existsSync(workspace));
});

test('shell.run runs allowed commands in the workspace and reports the outcome', async (t) => {
  const { run, workspace } = setup(t);
  const ok = await run('shell.run', { cmd: 'node', args: ['-e', 'console.log(process.cwd()); process.exitCode = 3'] });
  assert.deepEqual(ok, { code: 3, output: workspace, timedOut: false });
  await assert.rejects(run('shell.run', { cmd: 'git', args: ['push'] }), PolicyError);
  await assert.rejects(run('shell.run', { cmd: 'bash', args: ['-c', 'ls'] }), PolicyError);
  await assert.rejects(run('shell.run', { cmd: 'node', args: 'x' }), ValidationError);
});

test('shell.run honours the configured time limit, which input can only shorten', async (t) => {
  const { run } = setup(t, { settings: { safety: { commandTimeoutMs: 400 } } });
  const args = ['-e', 'setInterval(() => {}, 1000)'];
  const started = performance.now();
  assert.equal((await run('shell.run', { cmd: 'node', args, timeoutMs: 600_000 })).timedOut, true);
  assert.equal((await run('shell.run', { cmd: 'node', args, timeoutMs: 100 })).timedOut, true);
  assert.ok(performance.now() - started < 20_000);
});

test('cancelling shell.run kills the command', async (t) => {
  const controller = new AbortController();
  const { run, workspace } = setup(t, { signal: controller.signal });
  const pidFile = path.join(workspace, 'pid');
  const code = 'require("fs").writeFileSync("pid", String(process.pid)); setInterval(() => {}, 1000)';
  const pending = run('shell.run', { cmd: 'node', args: ['-e', code] });
  pending.catch(() => {});
  for (let i = 0; i < 500 && !(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  controller.abort();
  await assert.rejects(pending, CancelledError);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

/**
 * @param {import('node:test').TestContext} t @param {http.RequestListener} listener
 * @returns {Promise<string>} origin
 */
async function serve(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
}
const LOCAL = { settings: { research: { allowLocal: true } } };

test('http.fetch sends method, headers and body and returns the response', async (t) => {
  const { run } = setup(t, LOCAL);
  const origin = await serve(t, (req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      res.setHeader('set-cookie', ['a=1', 'b=2']);
      res.statusCode = 201;
      res.end(JSON.stringify({ method: req.method, type: req.headers['content-type'], key: req.headers['x-key'], body }));
    });
  });
  const res = await run('http.fetch', { url: origin, method: 'POST', headers: { 'X-Key': 'k' }, body: { a: 'é' } });
  assert.equal(res.status, 201);
  assert.equal(res.truncated, false);
  assert.equal(res.headers['set-cookie'], 'a=1, b=2');
  assert.deepEqual(JSON.parse(res.text), { method: 'POST', type: 'application/json', key: 'k', body: '{"a":"é"}' });
  assert.equal(JSON.parse((await run('http.fetch', { url: origin })).text).method, 'GET');
  assert.equal((await run('http.fetch', { url: origin, method: 'HEAD' })).text, '');
  await assert.rejects(run('http.fetch', { url: origin, body: 'x' }), /cannot have a body/);
  await assert.rejects(run('http.fetch', { url: origin, headers: { Host: 'evil' } }), ValidationError);
  await assert.rejects(run('http.fetch', { url: origin, headers: { 'x-a': 'a\r\nb: c' } }), ForgeError);
  await assert.rejects(run('http.fetch', { url: origin, method: 'TRACE' }), ValidationError);
});

test('http.fetch caps the size, also of compressed answers, and decodes charsets', async (t) => {
  const { run } = setup(t, LOCAL);
  const origin = await serve(t, (req, res) => {
    if (req.url === '/big') res.end('x'.repeat(1_500_000));
    else if (req.url === '/exact') res.end('x'.repeat(1_000_000));
    else if (req.url === '/bomb') {
      res.setHeader('content-encoding', 'gzip');
      res.end(zlib.gzipSync(Buffer.alloc(20_000_000, 'y')));
    } else if (req.url === '/broken') {
      res.setHeader('content-encoding', 'gzip');
      res.end('not gzip');
    } else if (req.url === '/latin1') {
      res.setHeader('content-type', 'text/plain; charset=iso-8859-1');
      res.end(Buffer.from('caf\xe9', 'latin1'));
    } else if (req.url === '/bin') {
      res.setHeader('content-type', 'image/png');
      res.end(Buffer.from([0, 1, 2, 3]));
    } else {
      res.setHeader('content-length', '100');
      res.write('partial');
      setImmediate(() => res.destroy());
    }
  });
  const big = await run('http.fetch', { url: `${origin}/big` });
  assert.deepEqual([big.text.length, big.truncated], [1_000_000, true]);
  assert.equal((await run('http.fetch', { url: `${origin}/exact` })).truncated, false);
  const bomb = await run('http.fetch', { url: `${origin}/bomb` });
  assert.deepEqual([bomb.text.length, bomb.truncated], [1_000_000, true]);
  assert.equal((await run('http.fetch', { url: `${origin}/latin1` })).text, 'café');
  assert.match((await run('http.fetch', { url: `${origin}/bin` })).text, /binary content of type image\/png/);
  await assert.rejects(run('http.fetch', { url: `${origin}/broken` }), ForgeError);
  await assert.rejects(run('http.fetch', { url: `${origin}/cut` }), /answered with status 200, but the answer cannot be read/);
});

test('http.fetch follows at most five redirects and does not carry credentials to another origin', async (t) => {
  const { run } = setup(t, LOCAL);
  /** @type {http.RequestListener} */
  const echo = (req, res) => res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers }));
  const other = await serve(t, echo);
  const origin = await serve(t, (req, res) => {
    const hop = /^\/hop\/(\d+)$/.exec(req.url ?? '');
    /** @type {Record<string, [number, string]>} */
    const redirects = {
      '/other': [302, `${other}/landed`], '/same': [303, '/landed'], '/keep': [307, 'landed'], '/file': [302, 'file:///etc/passwd'],
    };
    const [status, location] = hop && Number(hop[1]) > 0 ? [302, `/hop/${Number(hop[1]) - 1}`] : redirects[req.url ?? ''] ?? [];
    if (status) res.writeHead(status, { location }).end();
    else echo(req, res);
  });
  const headers = { authorization: 'Bearer t', 'x-api-key': 'k', accept: 'text/x' };
  const post = { method: 'POST', body: 'b', headers };
  /** @param {string} p @param {object} [extra] */
  const get = async (p, extra) => JSON.parse((await run('http.fetch', { url: origin + p, ...extra })).text);
  const crossed = await get('/other', post);
  assert.deepEqual([crossed.url, crossed.method, crossed.headers.accept], ['/landed', 'GET', 'text/x']);
  assert.equal(crossed.headers.authorization, undefined);
  assert.equal(crossed.headers['x-api-key'], undefined);
  assert.equal((await get('/same', post)).headers.authorization, 'Bearer t');
  assert.equal((await get('/keep', post)).method, 'POST');
  assert.equal((await get('/hop/5')).url, '/hop/0');
  await assert.rejects(run('http.fetch', { url: `${origin}/hop/6` }), /redirects more than 5/);
  await assert.rejects(run('http.fetch', { url: `${origin}/file` }), PolicyError);
});

test('http.fetch refuses local addresses, also behind redirects, odd notations and changing DNS', async (t) => {
  let hits = 0;
  const origin = await serve(t, (_req, res) => { hits++; res.end('internal'); });
  const { port } = new URL(origin);
  const { run } = setup(t);
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '[::ffff:127.0.0.1]', '[::127.0.0.1]', '2130706433', '0', '169.254.169.254']) {
    await assert.rejects(run('http.fetch', { url: `http://${host}:${port}/` }), PolicyError, host);
  }
  await assert.rejects(run('http.fetch', { url: 'file:///etc/passwd' }), PolicyError);

  // The name is public when it is checked and private when the socket connects.
  t.after(() => mock.restoreAll());
  mock.method(dns.promises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const connect = mock.method(dns, 'lookup', (/** @type {any} */ _h, /** @type {any} */ _o, /** @type {any} */ cb) => {
    cb(null, [{ address: '127.0.0.1', family: 4 }]);
  });
  await assert.rejects(run('http.fetch', { url: `http://rebind.example:${port}/` }), PolicyError);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(hits, 0);
});

test('http.fetch can be cancelled and explains connection failures', async (t) => {
  const controller = new AbortController();
  const { run } = setup(t, { ...LOCAL, signal: controller.signal });
  const origin = await serve(t, (req) => { if (req.url === '/hang') controller.abort(); else req.socket.destroy(); });
  await assert.rejects(run('http.fetch', { url: `${origin}/drop` }), (err) => (
    err instanceof ForgeError && err.code === 'E_HTTP' && err.message.includes(origin)
  ));
  await assert.rejects(run('http.fetch', { url: `${origin}/hang` }), CancelledError);
});

test('web and research-base tools pass through to their services', async (t) => {
  /** @type {any[]} */
  const calls = [];
  const services = {
    web: {
      search: async (/** @type {any[]} */ ...a) => { calls.push(a); return [{ title: 'T', url: 'u', snippet: 's', engine: 'e' }]; },
      fetchPage: async (/** @type {string} */ url) => ({
        url: `${url}/final`, title: 'P', text: 'x'.repeat(url === 'http://long' ? 100_001 : 5), contentType: '', bytes: 5,
      }),
    },
    research: {
      search: (/** @type {any[]} */ ...a) => {
        calls.push(a);
        return [{ chunkId: 1, sourceId: 's', title: 'T', uri: 'u', collection: 'c', snippet: 'sn', text: 'tx', score: 1 }];
      },
      addText: (/** @type {any} */ input) => { calls.push(input); return { id: 'src_1' }; },
    },
  };
  const { run } = setup(t, { services });
  assert.deepEqual(await run('web.search', { query: 'q', limit: 3 }), {
    results: [{ title: 'T', url: 'u', snippet: 's', engine: 'e' }],
  });
  assert.equal(calls[0][0], 'q');
  assert.equal(calls[0][1].limit, 3);
  assert.ok(calls[0][1].signal instanceof AbortSignal);
  assert.deepEqual(await run('web.read', { url: 'http://a' }), {
    url: 'http://a/final', title: 'P', text: 'xxxxx', truncated: false,
  });
  const long = await run('web.read', { url: 'http://long' });
  assert.deepEqual([long.text.length, long.truncated], [100_000, true]);
  assert.deepEqual(await run('kb.search', { query: 'k', collection: 'c' }), {
    hits: [{ title: 'T', uri: 'u', snippet: 'sn', text: 'tx' }],
  });
  assert.deepEqual(calls[1], ['k', { limit: 8, collection: 'c' }]);
  assert.deepEqual(await run('kb.add', { title: 'T', text: 'x', uri: 'http://a' }), { sourceId: 'src_1' });
  assert.deepEqual(calls[2], { title: 'T', text: 'x', uri: 'http://a' });
  await assert.rejects(run('kb.add', { title: 'T' }), ValidationError);
});
