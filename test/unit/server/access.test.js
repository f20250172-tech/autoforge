// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createFakeClock } from '../../../src/core/clock.js';
import { ConfigError, ConflictError } from '../../../src/core/errors.js';
import { loadToken } from '../../../src/server/auth.js';
import { createServer } from '../../../src/server/server.js';
import { useTempDir } from '../../helpers/tmp.js';
import { rawRequest, startWorld, until } from './helpers.js';

const DAY = 86_400_000;

/** Open the sign-in link. @param {number} port @param {string} token @returns {Promise<string>} the session id */
async function signIn(port, token) {
  const { headers } = await rawRequest(port, { path: `/?token=${token}` });
  return /^forge_session=([\w-]{43});/.exec(headers['set-cookie']?.[0] ?? '')?.[1] ?? assert.fail('no session cookie');
}

test('requests need the token or a session', async (t) => {
  const { port, token } = await startWorld(t);
  const status = (/** @type {http.OutgoingHttpHeaders} */ headers) =>
    rawRequest(port, { path: '/api/status', headers }).then((r) => r.status);

  const refused = await rawRequest(port, { path: '/api/status' });
  assert.equal(refused.status, 401);
  assert.equal(refused.json.error.code, 'E_AUTH');
  assert.deepEqual(Object.keys(refused.json.error).sort(), ['code', 'details', 'message']);
  assert.equal(await status({ Authorization: `Bearer ${token}x` }), 401);
  assert.equal(await status({ Authorization: `Bearer ${token.slice(1)}` }), 401);
  assert.equal(await status({ Authorization: 'Bearer ' }), 401);
  assert.equal(await status({ Authorization: `Basic ${token}` }), 401);
  assert.equal(await status({ Cookie: 'forge_session=' }), 401);
  assert.equal(await status({ Cookie: `other_forge_session=${token}` }), 401);
  assert.equal(await status({ Authorization: `Bearer ${token}` }), 200);
  assert.equal(await status({ Cookie: `forge_session=${token}` }), 401, 'the token is no session');
  const session = await signIn(port, token);
  assert.equal(await status({ Cookie: `forge_session=${session}` }), 200);
  assert.equal(await status({ Cookie: `a=b; forge_session=from-another-port; forge_session=${session}` }), 200);
  assert.equal(await status({ Authorization: `Bearer ${session}` }), 401, 'a session is no token');
});

test('no unusual spelling of a path gets around the session check', async (t) => {
  const { port } = await startWorld(t);
  const targets = [
    '/%61pi/status', '//api/status', '/api//status', '/hooks/../api/status', '/hooks/%2e%2e/api/status', '/API/status',
    '/ui/js/app.js', '/index.html', '/api', '/hooks%2f..%2fapi/status', '/hooks', '/hooks/a/b',
  ];
  for (const target of targets) {
    const reply = await rawRequest(port, { path: target });
    assert.ok([401, 404].includes(reply.status), `${target}: ${reply.status}`);
    assert.doesNotMatch(reply.text, /Test dashboard|"version"|const ok/, target);
  }
});

test('the link signs a browser in without leaving the token in the address', async (t) => {
  const { port, token, link, url } = await startWorld(t);
  assert.equal(link, `${url}/?token=${token}`);

  const login = await rawRequest(port, { path: `/?token=${token}` });
  assert.equal(login.status, 302);
  assert.equal(login.headers.location, '/');
  assert.equal(login.headers['cache-control'], 'no-store');
  const cookie = login.headers['set-cookie']?.[0] ?? '';
  assert.match(cookie, /^forge_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
  assert.ok(!cookie.includes(token), 'the cookie never carries the permanent token');
  const page = await rawRequest(port, { path: '/', headers: { Cookie: cookie.split(';')[0] } });
  assert.equal(page.status, 200);
  assert.match(page.text, /Test dashboard/);

  for (const target of ['/?token=wrong', '/?token=', '/', '/projects/1']) {
    const reply = await rawRequest(port, { path: target });
    assert.equal(reply.status, 401, target);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.match(reply.text, /open the sign-in link/);
  }
  // Only the start page signs in; elsewhere the parameter means nothing.
  assert.equal((await rawRequest(port, { path: `/api/status?token=${token}` })).status, 401);
});

test('a session ends 30 days after its last use, and the database does not reveal it', async (t) => {
  const { app, services } = await startWorld(t);
  const clock = createFakeClock();
  services.clock = clock;
  const server = createServer(app, { port: 0 });
  t.after(() => server.stop());
  const { port, token } = await server.start();
  const session = await signIn(port, token);
  assert.notEqual(await signIn(port, token), session, 'every sign-in starts its own session');
  assert.ok(!JSON.stringify(services.db.all('SELECT * FROM dashboard_sessions')).includes(session));
  const use = () => rawRequest(port, { path: '/api/status', headers: { Cookie: `forge_session=${session}` } });
  assert.equal((await use()).headers['set-cookie'], undefined, 'not renewed with every request');
  clock.advance(29 * DAY);
  const renewed = await use();
  assert.equal(renewed.status, 200);
  assert.deepEqual(renewed.headers['set-cookie'], [
    `forge_session=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
  ]);
  clock.advance(29 * DAY);
  assert.equal((await use()).status, 200);
  clock.advance(30 * DAY);
  assert.equal((await use()).status, 401);
  await signIn(port, token);
  assert.equal(services.db.all('SELECT * FROM dashboard_sessions').length, 1, 'ended sessions are deleted');
});

test('signing out ends this session everywhere, and only this one', async (t) => {
  const { port, token } = await startWorld(t);
  const [mine, other] = [await signIn(port, token), await signIn(port, token)];
  const status = (/** @type {string} */ id) =>
    rawRequest(port, { path: '/api/status', headers: { Cookie: `forge_session=${id}` } }).then((r) => r.status);
  /** @type {http.IncomingMessage} */
  const stream = await new Promise((resolve, reject) => {
    const headers = { Cookie: `forge_session=${mine}` };
    http.get({ port, host: '127.0.0.1', path: '/api/stream', headers, agent: false }, resolve).on('error', reject);
  });
  let isOpen = true;
  stream.resume().on('error', () => {}).on('close', () => (isOpen = false));

  const logout = (/** @type {http.OutgoingHttpHeaders} */ headers) =>
    rawRequest(port, { method: 'POST', path: '/api/session/logout', headers });
  assert.equal((await logout({})).status, 401);
  assert.equal((await logout({ Cookie: `forge_session=${mine}`, Origin: 'https://evil.example' })).status, 403);
  assert.equal(await status(mine), 200);
  const reply = await logout({ Cookie: `forge_session=${mine}` });
  assert.deepEqual([reply.status, reply.json], [200, { ok: true }]);
  assert.match(reply.headers['set-cookie']?.[0] ?? '', /^forge_session=; .*Max-Age=0$/);
  await until(() => !isOpen, 'the end of the open stream');
  assert.deepEqual([await status(mine), await status(other)], [401, 200]);
  assert.equal((await logout({ Authorization: `Bearer ${token}` })).status, 200, 'nothing to end for a program');
});

test('sessions survive a restart, and end when the token file is deleted', async (t) => {
  const { app, server, home, port, token } = await startWorld(t);
  const session = await signIn(port, token);
  /** @param {number} at */
  const status = (at) => rawRequest(at, { path: '/api/status', headers: { Cookie: `forge_session=${session}` } })
    .then((r) => r.status);
  await server.stop();
  const again = createServer(app, { port: 0 });
  assert.equal(await status((await again.start()).port), 200);
  await again.stop();
  fs.rmSync(path.join(home, 'dashboard.token'));
  const fresh = createServer(app, { port: 0 });
  assert.equal(await status((await fresh.start()).port), 401);
  await fresh.stop();
});

test('only known host names are answered', async (t) => {
  const { port, token, services } = await startWorld(t);
  const status = (/** @type {string} */ host, target = '/api/status') =>
    rawRequest(port, { path: target, headers: { Host: host, Authorization: `Bearer ${token}` } }).then((r) => r.status);

  for (const host of ['127.0.0.1', `localhost:${port}`, 'LOCALHOST:1', '[::1]:4317', '[::1]']) {
    assert.equal(await status(host), 200, host);
  }
  const foreign = [
    'evil.example', `evil.example:${port}`, 'localhost.evil.example', '127.0.0.1.evil.example',
    '127.0.0.1@evil.example',
    'localhost:80:80', '::1', 'localhost.', '0.0.0.0',
  ];
  for (const host of foreign) assert.equal(await status(host), 403, JSON.stringify(host));
  assert.equal(await status('evil.example', `/?token=${token}`), 403);
  // node:http refuses to send these.
  for (const head of ['HTTP/1.0\r\n', 'HTTP/1.1\r\nHost: \r\n', 'HTTP/1.1\r\nHost: a b\r\n']) {
    const socket = net.connect(port, '127.0.0.1');
    socket.end(`GET /api/status ${head}Authorization: Bearer ${token}\r\nConnection: close\r\n\r\n`);
    let text = '';
    for await (const chunk of socket) text += chunk;
    assert.match(text, /^HTTP\/1\.1 403 /, head);
  }

  services.settings.set('server', { allowedHosts: ['Forge.lan', 'proxy.lan:8080', 7, '[fe80::1]'] });
  assert.equal(await status('forge.lan:4317'), 200);
  assert.equal(await status('proxy.lan:8080'), 200);
  assert.equal(await status('[fe80::1]:4317'), 200);
  assert.equal(await status('proxy.lan'), 403);
  assert.equal(await status('evil.example'), 403);
});

test('other websites cannot change anything', async (t) => {
  const { port, token, services } = await startWorld(t);
  const session = await signIn(port, token);
  const send = (
    /** @type {string} */ method, /** @type {http.OutgoingHttpHeaders} */ headers, target = '/api/backlog',
  ) =>
    rawRequest(port, {
      method, path: target, headers: { Cookie: `forge_session=${session}`, ...headers },
      body: method === 'GET' ? undefined : '{"request":"a tool that counts words"}',
    }).then((r) => r.status);

  const own = `127.0.0.1:${port}`;
  const foreign = [
    'https://evil.example', 'null', `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`, `https://${own}`,
    `http://${own}.evil.example`, `http://${own}/`, '',
  ];
  for (const origin of foreign) assert.equal(await send('POST', { Origin: origin }), 403, origin);
  assert.equal(await send('DELETE', { Origin: 'https://evil.example' }, '/api/backlog/x'), 403);
  assert.equal(await send('OPTIONS', { Origin: 'https://evil.example' }), 403);
  assert.equal(services.backlog.list().length, 0);

  assert.equal(await send('POST', { Origin: `http://${own}` }), 200);
  assert.equal(await send('POST', {}), 200);
  assert.equal(services.backlog.list().length, 2);
  // Reading is allowed, but without CORS headers the other website does not get to see the answer.
  const read = await rawRequest(port, {
    path: '/api/backlog', headers: { Cookie: `forge_session=${session}`, Origin: 'https://evil.example' },
  });
  assert.equal(read.status, 200);
  assert.deepEqual(Object.keys(read.headers).filter((name) => name.startsWith('access-control')), []);

  services.settings.set('server', { allowedHosts: ['forge.lan'] });
  assert.equal(await send('POST', { Host: 'forge.lan', Origin: 'https://forge.lan' }), 200);
  assert.equal(await send('POST', { Host: 'forge.lan', Origin: 'https://evil.lan' }), 403);
});

test('every answer carries the security headers', async (t) => {
  const { port, token } = await startWorld(t);
  const headers = { Authorization: `Bearer ${token}` };
  const replies = {
    api: await rawRequest(port, { path: '/api/status', headers }),
    page: await rawRequest(port, { path: '/', headers }),
    unauthorised: await rawRequest(port, { path: '/api/status' }),
    forbidden: await rawRequest(port, { path: '/', headers: { Host: 'evil.example' } }),
    missing: await rawRequest(port, { path: '/api/nothing', headers }),
    hook: await rawRequest(port, { method: 'POST', path: '/hooks/a/b' }),
  };
  for (const [name, reply] of Object.entries(replies)) {
    const csp = String(reply.headers['content-security-policy']);
    assert.match(csp, /default-src 'self'; connect-src 'self'/, name);
    assert.doesNotMatch(csp, /unsafe/, name);
    assert.equal(reply.headers['x-content-type-options'], 'nosniff', name);
    assert.equal(reply.headers['x-frame-options'], 'DENY', name);
    assert.equal(reply.headers['referrer-policy'], 'no-referrer', name);
  }
  assert.equal(replies.api.headers['cache-control'], 'no-store');
  assert.equal(replies.unauthorised.headers['cache-control'], 'no-store');
});

test('the token is kept in a private file and replaced when it is unusable', (t) => {
  const home = useTempDir(t);
  const file = path.join(home, 'dashboard.token');
  const token = loadToken(home);
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.equal(loadToken(home), token);
  assert.deepEqual(fs.readdirSync(home), ['dashboard.token']);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    fs.chmodSync(file, 0o644);
    assert.equal(loadToken(home), token);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  for (const bad of ['', '\n', 'secret', `${token}${token}`, `${token.slice(0, 42)};`]) {
    fs.writeFileSync(file, bad);
    const fresh = loadToken(home);
    assert.match(fresh, /^[\w-]{43}$/);
    assert.notEqual(fresh, token);
    assert.equal(loadToken(home), fresh);
  }
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => loadToken(home), (err) => err instanceof ConfigError && err.message.includes(file));
});

test('a busy port is explained, and the server can be started again', async (t) => {
  const { app, token } = await startWorld(t);
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (blocker.address());
  const second = createServer(app, { port });
  try {
    await assert.rejects(second.start(), (err) => err instanceof ConflictError
      && err.message.includes(String(port)) && err.message.includes('--port') && err.message.includes('setting'));
    await second.stop(); // nothing to stop
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
  const info = await second.start();
  assert.equal(info.port, port);
  assert.equal(info.token, token, 'the token stays the same');
  assert.deepEqual(await second.start(), info, 'starting twice changes nothing');
  await second.stop();
  await second.stop();
  await assert.rejects(rawRequest(port, {}));
  await assert.rejects(createServer(app, { port: 70_000 }).start(), ConfigError);
  await assert.rejects(createServer(app, { port: 0, host: '192.0.2.1' }).start(), ConfigError);
});

test('host and port come from the settings unless given', async (t) => {
  const { app, services } = await startWorld(t);
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (probe.address());
  await new Promise((resolve) => probe.close(resolve));
  services.settings.set('server', { port });
  const server = createServer(app);
  assert.equal((await server.start()).url, `http://127.0.0.1:${port}`);
  await server.stop();
});

test('stop() ends open streams and idle connections and waits for answers', async (t) => {
  const { app, server, port, token, services } = await startWorld(t);
  const agent = new http.Agent({ keepAlive: true });
  const headers = { Authorization: `Bearer ${token}` };
  /** @type {http.IncomingMessage} */
  const stream = await new Promise((resolve, reject) => {
    http.get({ port, host: '127.0.0.1', path: '/api/stream', headers, agent }, resolve).on('error', reject);
  });
  const ended = new Promise((resolve) => stream.on('close', resolve));
  stream.resume();
  await new Promise((resolve, reject) => {
    http.get({ port, host: '127.0.0.1', path: '/api/status', headers, agent }, (res) => {
      res.resume().on('end', resolve);
    }).on('error', reject);
  });
  // A request that is still being worked on when the server stops.
  let release = () => {};
  /** @type {any} */ (services.capabilities).rollback = () => new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  /** @type {any} */ (services.capabilities).get = () => ({ name: 'late' });
  let isWaiting = false;
  const original = services.capabilities.rollback;
  services.capabilities.rollback = (name) => {
    isWaiting = true;
    return original(name);
  };
  const late = rawRequest(port, { method: 'POST', path: '/api/capabilities/late/rollback', headers });
  await until(() => isWaiting, 'the slow request');

  const stopped = server.stop();
  await ended;
  release();
  assert.deepEqual((await late).json, { capability: { name: 'late' } });
  await stopped;
  agent.destroy();
  await assert.rejects(rawRequest(port, {}));
  const again = createServer(app, { port: 0 });
  await again.start();
  await again.stop();
});

test('stop() does not wait for ever', async (t) => {
  const { app, services } = await startWorld(t);
  const server = createServer(app, { port: 0, stopGraceMs: 50 });
  const { port, token } = await server.start();
  let isWaiting = false;
  services.capabilities.rollback = () => {
    isWaiting = true;
    return new Promise(() => {});
  };
  const stuck = rawRequest(port, {
    method: 'POST', path: '/api/capabilities/x/rollback', headers: { Authorization: `Bearer ${token}` },
  });
  const cut = assert.rejects(stuck);
  await until(() => isWaiting, 'the stuck request');
  await server.stop();
  await cut;
});
