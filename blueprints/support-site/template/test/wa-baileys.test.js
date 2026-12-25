// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createBaileysDriver, extractText } from '../src/whatsapp/baileys.js';
import { installFakeServices } from './fake-graph-api.js';
import { createCollectingLogger, createFakeClock, removeDir, startTestApp, tempDir, waitUntil } from './helpers.js';

const ME = { id: '15550001111:7@s.whatsapp.net', lid: '99887766:7@lid', name: 'Shop' };
const ANN = '4915123456789';
const HOUR = 60 * 60_000;

/** @param {string} message @param {number} statusCode */
const boom = (message, statusCode) => Object.assign(new Error(message), { output: { statusCode } });

/**
 * Stand-in for the part of baileys 7.3.0 that the driver uses, written after its type definitions and sources.
 * `pause()` shows the reconnect delays instead of waiting for them.
 */
function fakeBaileys() {
  /** @type {any[]} */
  const sockets = [];
  const world = {
    sockets,
    last: () => sockets[sockets.length - 1],
    /** @type {any} */ creds: {},
    /** @type {any[]} */ sent: [],
    /** @type {string[]} */ lookups: [],
    /** @type {Map<string, string>} */ numbers: new Map(),
    /** @type {Map<string, string>} */ lids: new Map(),
    /** @type {any} */ pairingAnswer: 'ABCD1234',
    saves: 0,
    ids: 0,
  };
  const jidDecode = (/** @type {any} */ jid) => {
    const match = /^([^:@]+)(?::(\d+))?@(.+)$/.exec(jid ?? '');
    return match ? { user: match[1], device: match[2], server: match[3] } : undefined;
  };
  const ends = (/** @type {string} */ end) => (/** @type {any} */ jid) => jid?.endsWith(end);

  /** @param {any} config */
  const makeWASocket = (config) => {
    /** @type {Map<string, Set<(arg: any) => void>>} */
    const listeners = new Map();
    const { creds } = config.auth;
    let status = 'idle';
    let attempt = 0;
    const emit = (/** @type {string} */ name, /** @type {any} */ arg) => {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(arg);
    };
    const sock = {
      config,
      /** @type {(number | false)[]} */ delays: [],
      connects: 0,
      destroyed: false,
      ev: {
        on: (/** @type {string} */ name, /** @type {(arg: any) => void} */ fn) => {
          listeners.set(name, (listeners.get(name) ?? new Set()).add(fn));
        },
      },
      signalRepository: {
        lidMapping: {
          getPNForLID: async (/** @type {string} */ lid) => {
            const phone = world.lids.get(jidDecode(lid)?.user ?? '');
            return phone ? `${phone}:0@s.whatsapp.net` : null;
          },
        },
      },
      get user() {
        return creds.me;
      },
      async connect() {
        sock.connects++;
        status = 'connecting';
        process.nextTick(() => emit('connection.update', { connection: 'connecting' }));
      },
      async destroy() {
        sock.destroyed = true;
        listeners.clear();
      },
      async logout() {
        sock.close(401, 'local');
      },
      async requestPairingCode(/** @type {string} */ phone) {
        assert.match(phone, /^\d+$/);
        if (world.pairingAnswer instanceof Error) throw world.pairingAnswer;
        creds.me = { id: `${phone}@s.whatsapp.net`, name: '~' };
        creds.pairingCode = world.pairingAnswer;
        emit('creds.update', creds);
        return world.pairingAnswer;
      },
      async onWhatsApp(/** @type {string} */ phone) {
        world.lookups.push(phone);
        const jid = world.numbers.get(phone);
        return jid ? [{ jid, exists: true }] : [];
      },
      async sendMessage(/** @type {string} */ jid, /** @type {any} */ content, /** @type {any} */ options) {
        if (status !== 'open') throw boom('Connection Closed', 428);
        const key = { remoteJid: jid, fromMe: true, id: options.messageId };
        world.sent.push({ jid, content, id: key.id });
        // The real one shows us our own message again.
        emit('messages.upsert', { type: 'append', messages: [{ key, message: { conversation: content.text } }] });
        return { key };
      },
      // ---- what the WhatsApp server does
      emit,
      open() {
        status = 'open';
        attempt = 0;
        emit('connection.update', { connection: 'open' });
      },
      paired(/** @type {any} */ me) {
        Object.assign(creds, { me, account: {} });
        emit('creds.update', creds);
        emit('connection.update', { isNewLogin: true, qr: undefined });
        sock.close(515);
      },
      close(/** @type {number} */ statusCode, initiatedBy = 'server') {
        status = 'closed';
        const error = boom('Stream Errored', statusCode);
        emit('connection.update', { connection: 'close', lastDisconnect: { error } });
        const delay = config.reconnect({
          error, statusCode, initiatedBy, attempt: ++attempt, isLoggedIn: Boolean(creds.me?.id),
        });
        sock.delays.push(delay);
        if (delay !== false) void sock.connect();
      },
    };
    sockets.push(sock);
    return sock;
  };

  const wrappers = ['ephemeralMessage', 'viewOnceMessage', 'documentWithCaptionMessage', 'editedMessage'];
  const mod = {
    makeWASocket,
    async useMultiFileAuthState(/** @type {string} */ dir) {
      const creds = structuredClone(world.creds);
      return {
        state: { creds, keys: {} },
        async saveCreds() {
          world.saves++;
          fs.writeFileSync(path.join(dir, 'creds.json'), JSON.stringify(creds));
        },
      };
    },
    makeCacheableSignalKeyStore: (/** @type {any} */ store) => store,
    generateMessageIDV2: () => `3EB0${++world.ids}`,
    DisconnectReason: {
      connectionReplaced: 440, timedOut: 408, loggedOut: 401, restartRequired: 515, multideviceMismatch: 411,
      forbidden: 403,
    },
    jidDecode,
    jidNormalizedUser: (/** @type {string} */ jid) => `${jidDecode(jid)?.user}@${jidDecode(jid)?.server}`,
    isPnUser: ends('@s.whatsapp.net'),
    isLidUser: ends('@lid'),
    isJidGroup: ends('@g.us'),
    isJidBroadcast: ends('@broadcast'),
    isJidNewsletter: ends('@newsletter'),
    getContentType: (/** @type {any} */ content) => Object.keys(content ?? {}).find(
      (key) => (key === 'conversation' || key.includes('Message')) && key !== 'senderKeyDistributionMessage',
    ),
    /** @param {any} content @returns {any} */
    normalizeMessageContent(content) {
      const wrapper = wrappers.find((name) => content?.[name]);
      return wrapper ? mod.normalizeMessageContent(content[wrapper].message) : content;
    },
  };
  return { mod, world };
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ linked?: boolean, version?: string | null, missing?: boolean, broken?: boolean,
 *   pairTimeoutMs?: number }} [options]
 */
async function setup(t, { linked = true, version = '7.3.0', missing, broken, pairTimeoutMs } = {}) {
  const { mod, world } = fakeBaileys();
  if (linked) world.creds = { me: ME, account: {} };
  const root = tempDir();
  const sessionDir = path.join(root, 'whatsapp-session');
  const clock = createFakeClock();
  /** @type {any[]} */
  const inbound = [];
  /** @type {any[]} */
  const statuses = [];
  /** @type {import('./helpers.js').LogEntry[]} */
  const logs = [];
  const loads = { count: 0 };
  const driver = createBaileysDriver({
    sessionDir,
    log: createCollectingLogger(logs),
    clock,
    isOwnMessage: (id) => id === 'STORED-EARLIER',
    pairTimeoutMs,
    importer: async () => (missing ? null : {
      version,
      async load() {
        loads.count++;
        if (broken) throw new Error('Cannot find module libsignal');
        return mod;
      },
    }),
  });
  t.after(async () => {
    await driver.stop();
    removeDir(root);
  });
  await driver.start({ onInbound: (m) => void inbound.push(m), onStatus: (s) => void statuses.push(s) });
  if (linked && world.last()) {
    await waitUntil(() => driver.status().state === 'connecting');
    await new Promise((resolve) => setImmediate(resolve));
    world.last().open();
  }
  let ids = 0;
  /** @param {any} key @param {any} [message] @param {object} [rest] */
  const incoming = (key, message = { conversation: 'Hello' }, rest = {}) => ({
    key: { remoteJid: `${ANN}@s.whatsapp.net`, fromMe: false, id: `M${++ids}`, ...key },
    message, messageTimestamp: Math.floor(clock.now() / 1000), pushName: 'Ann', ...rest,
  });
  /** @param {any[]} messages @param {string} [type] */
  const upsert = async (messages, type = 'notify') => {
    world.last().emit('messages.upsert', { messages, type });
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  return { driver, world, clock, inbound, statuses, logs, loads, sessionDir, incoming, upsert };
}

/** @param {object} extra */
const outgoing = (extra) => ({
  to: ANN, userId: null, text: 'Hi', template: null, purpose: /** @type {const} */ ('chat_reply'), ...extra,
});

test('baileys: the package is missing, too old or broken', async (t) => {
  const missing = await setup(t, { missing: true });
  assert.equal(missing.driver.status().state, 'unconfigured');
  assert.match(missing.driver.status().detail, /npm install baileys/);
  await assert.rejects(missing.driver.pair({ phone: ANN }), { status: 409, message: /npm install baileys/ });
  await missing.driver.logout();
  assert.equal(missing.driver.status().state, 'unconfigured');

  for (const version of ['7.2.1', '6.7.21', '7.1.99', '7.2.2-rc.1', null, 'latest']) {
    const old = await setup(t, { version });
    assert.equal(old.driver.status().state, 'unconfigured', String(version));
    assert.match(old.driver.status().detail, /security problems.*npm install baileys@latest/);
    assert.equal(old.loads.count, 0, 'no code of a vulnerable version runs');
  }
  for (const version of ['7.2.2', '7.2.10', '7.10.0', '8.0.0', '7.3.0-beta.1']) {
    assert.equal((await setup(t, { version })).driver.status().state, 'ready', version);
  }
  const broken = await setup(t, { broken: true });
  assert.equal(broken.driver.status().state, 'error');
  assert.match(broken.driver.status().detail, /cannot be loaded: Cannot find module libsignal/);
});

test('baileys: without the real package the site explains what to do', async (t) => {
  const site = await startTestApp({ env: { WHATSAPP_DRIVER: 'baileys' } });
  t.after(site.close);
  const { whatsapp } = site.app.services;
  await waitUntil(() => whatsapp.status().state === 'unconfigured');
  assert.match(whatsapp.status().detail, /npm install baileys/);
  assert.equal(whatsapp.status().canReceive, false);
  await assert.rejects(whatsapp.pair({ phone: '12' }), { status: 400 });
  await assert.rejects(whatsapp.pair({ phone: `+${ANN}` }), { status: 409 });
  assert.deepEqual(site.errors(), []);
});

test('baileys: linking with a pairing code', async (t) => {
  const { driver, world, sessionDir } = await setup(t, { linked: false });
  assert.deepEqual([driver.status().state, world.sockets.length], ['disconnected', 0], 'no connection before linking');
  assert.match(driver.status().detail, /pairing code/);
  const pairing = driver.pair({ phone: '15550001111' });
  await waitUntil(() => world.last()?.connects === 1);
  const sock = world.last();
  sock.emit('connection.update', { qr: 'QR1' });
  sock.emit('connection.update', { qr: 'QR2' });
  assert.deepEqual(await pairing, { code: 'ABCD-1234' });
  assert.match(driver.status().detail, /ABCD-1234/);
  sock.paired(ME);
  assert.deepEqual(sock.delays, [0], 'the restart after pairing happens at once');
  sock.open();
  assert.deepEqual([driver.status().state, driver.status().canReceive], ['ready', true]);
  assert.match(driver.status().detail, /\+15550001111/);
  assert.equal(world.sockets.length, 1);
  await waitUntil(() => fs.existsSync(path.join(sessionDir, 'creds.json')));
  await assert.rejects(driver.pair({ phone: '15550001111' }), { status: 409 });
  assert.deepEqual(
    [sock.config.autoConnect, sock.config.markOnlineOnConnect, sock.config.shouldIgnoreJid('1@g.us'),
      sock.config.shouldIgnoreJid('status@broadcast'), sock.config.shouldIgnoreJid(`${ANN}@s.whatsapp.net`)],
    [false, false, true, true, false],
  );
});

test('baileys: linking that fails can be repeated', async (t) => {
  const { driver, world, sessionDir } = await setup(t, { linked: false, pairTimeoutMs: 30 });
  await assert.rejects(driver.pair({ phone: ANN }), { status: 503, message: /did not answer/ });
  assert.equal(world.last().destroyed, true);
  assert.equal(driver.status().state, 'disconnected');

  const { driver: second, world: w2 } = await setup(t, { linked: false });
  w2.pairingAnswer = boom('rate-overlimit', 429);
  let pairing = second.pair({ phone: ANN });
  pairing.catch(() => {});
  await waitUntil(() => w2.last()?.connects === 1);
  w2.last().emit('connection.update', { qr: 'QR1' });
  await assert.rejects(pairing, { status: 503, message: /rate-overlimit/ });

  // Code shown but never typed: WhatsApp ends the attempt after a few minutes.
  w2.pairingAnswer = 'WXYZ5678';
  pairing = second.pair({ phone: ANN });
  await waitUntil(() => w2.sockets.length === 2 && w2.last().connects === 1);
  w2.last().emit('connection.update', { qr: 'QR1' });
  await pairing;
  w2.last().close(408, 'local');
  assert.deepEqual(w2.last().delays, [false]);
  assert.match(second.status().detail, /new pairing code/);
  await waitUntil(() => w2.last().destroyed);

  // A second request replaces the first.
  const first = second.pair({ phone: ANN });
  first.catch(() => {});
  await waitUntil(() => w2.sockets.length === 3 && w2.last().connects === 1);
  pairing = second.pair({ phone: ANN });
  await assert.rejects(first, { status: 409 });
  await waitUntil(() => w2.sockets.length === 4 && w2.last().connects === 1);
  w2.last().emit('connection.update', { qr: 'QR1' });
  assert.deepEqual(await pairing, { code: 'WXYZ-5678' });
  assert.ok(sessionDir);
});

test('baileys: incoming messages', async (t) => {
  const { incoming, upsert, inbound, world, clock } = await setup(t);
  world.lids.set('222', '447911123456');
  await upsert([
    incoming({ id: 'A' }),
    incoming({ id: 'B', remoteJid: '111@lid', remoteJidAlt: '5511988887777@s.whatsapp.net' },
      { extendedTextMessage: { text: 'Oi' } }),
    incoming({ id: 'C', remoteJid: '222@lid' }, { ephemeralMessage: { message: { conversation: 'Hi' } } }),
    incoming({ id: 'D', remoteJid: '333@lid' }),
    incoming({ id: 'E' }, { imageMessage: { caption: 'Like this' } }),
    // Baileys delivers some times as Long objects.
    incoming({ id: 'F' }, { audioMessage: {} }, { messageTimestamp: { valueOf: () => 1_700_000_000 } }),
  ]);
  assert.deepEqual(inbound[0], {
    from: ANN, userId: null, text: 'Hello', name: 'Ann', providerId: 'A', kind: 'text', timestamp: clock.now(),
    fromOwnerDevice: false, selfChat: false,
  });
  assert.deepEqual(inbound.map((m) => [m.providerId, m.from, m.userId, m.kind, m.text]), [
    ['A', ANN, null, 'text', 'Hello'],
    ['B', '5511988887777', '111@lid', 'text', 'Oi'],
    ['C', '447911123456', '222@lid', 'text', 'Hi'],
    ['D', null, '333@lid', 'text', 'Hello'],
    ['E', ANN, null, 'image', 'Like this'],
    ['F', ANN, null, 'audio', ''],
  ]);
});

test('baileys: what is never read', async (t) => {
  const { incoming, upsert, inbound, clock } = await setup(t);
  const old = Math.floor((clock.now() - 7 * HOUR) / 1000);
  await upsert([
    incoming({ remoteJid: '120363000000000000@g.us', participant: `${ANN}@s.whatsapp.net` }),
    incoming({ remoteJid: '120363000000000000@g.us', fromMe: true }),
    incoming({ remoteJid: 'status@broadcast', participant: `${ANN}@s.whatsapp.net` }),
    incoming({ remoteJid: '123@newsletter' }),
    incoming({}, undefined, { message: null }),
    incoming({}, { reactionMessage: { text: '👍' } }),
    incoming({}, { protocolMessage: { type: 0 } }),
    incoming({}, { pollUpdateMessage: {} }),
    incoming({ id: undefined }),
    { key: null },
    null,
  ]);
  await upsert([incoming({}, undefined, { messageTimestamp: old })], 'append');
  assert.equal(inbound.length, 0);
  await upsert([incoming({ id: 'waited' })], 'append');
  assert.deepEqual(inbound.map((m) => m.providerId), ['waited'], 'recent messages that waited are read');
});

test('baileys: history from before the link is ignored', async (t) => {
  const { driver, world, incoming, upsert, inbound, clock } = await setup(t, { linked: false });
  const pairing = driver.pair({ phone: '15550001111' });
  await waitUntil(() => world.last()?.connects === 1);
  world.last().emit('connection.update', { qr: 'QR1' });
  await pairing;
  world.last().paired(ME);
  world.last().open();
  const before = Math.floor((clock.now() - HOUR) / 1000);
  await upsert([incoming({ id: 'old' }, undefined, { messageTimestamp: before }), incoming({ id: 'new' })], 'append');
  assert.deepEqual(inbound.map((m) => m.providerId), ['new']);
});

test('baileys: messages of the account itself', async (t) => {
  const { driver, world, incoming, upsert, inbound } = await setup(t);
  world.numbers.set(ANN, `${ANN}@s.whatsapp.net`);
  const { providerId } = await driver.send(outgoing({ text: 'From the site' }));
  await upsert([
    incoming({ id: providerId, fromMe: true }),
    incoming({ id: 'STORED-EARLIER', fromMe: true }),
    incoming({ id: 'phone', fromMe: true }, { conversation: 'Typed on the phone' }),
    incoming({ id: 'cmd1', fromMe: true, remoteJid: '15550001111@s.whatsapp.net' }, { conversation: 'orders' }),
    incoming({ id: 'cmd2', fromMe: true, remoteJid: '99887766@lid' }, { conversation: 'leads' }),
  ]);
  assert.deepEqual(inbound.map((m) => [m.providerId, m.from, m.fromOwnerDevice, m.selfChat, m.name]), [
    ['phone', ANN, true, false, null],
    ['cmd1', '15550001111', false, true, null],
    ['cmd2', null, false, true, null],
  ]);
});

test('baileys: sending', async (t) => {
  const { driver, world } = await setup(t);
  world.numbers.set('5511988887777', '551188887777@s.whatsapp.net');
  const first = await driver.send(outgoing({ to: '5511988887777', text: 'See https://example.com' }));
  await driver.send(outgoing({ to: '5511988887777' }));
  assert.deepEqual(world.sent[0], {
    jid: '551188887777@s.whatsapp.net', id: first.providerId,
    content: { text: 'See https://example.com', linkPreview: null },
  });
  assert.equal(world.lookups.length, 1, 'the address is remembered');
  await driver.send(outgoing({ to: null, userId: '333@lid' }));
  assert.equal(world.sent[2].jid, '333@lid');
  await assert.rejects(driver.send(outgoing({})), { permanent: true, message: /\+4915123456789 is not on WhatsApp/ });
  await assert.rejects(driver.send(outgoing({ to: null, userId: 'US.123' })), { permanent: true });
  world.last().onWhatsApp = async () => undefined;
  await assert.rejects(driver.send(outgoing({})), { permanent: false });
  world.last().sendMessage = async () => {
    throw boom('Timed Out', 408);
  };
  await assert.rejects(driver.send(outgoing({ to: '5511988887777' })), { permanent: false, message: /Timed Out/ });
  await driver.stop();
  await assert.rejects(driver.send(outgoing({})), { permanent: false, message: /not connected/ });
});

test('baileys: delivery reports', async (t) => {
  const { world, statuses } = await setup(t);
  const key = { remoteJid: `${ANN}@s.whatsapp.net`, fromMe: true, id: 'X' };
  world.last().emit('messages.update', [
    { key, update: { status: 1 } }, { key, update: { status: 2 } }, { key, update: { status: 3 } },
    { key, update: { status: 4 } }, { key, update: { status: 0, messageStubParameters: ['463'] } },
    { key: { ...key, fromMe: false }, update: { status: 4 } }, { key, update: { message: {} } }, { key: null },
  ]);
  assert.deepEqual(statuses.map((s) => s.status), ['sent', 'delivered', 'read', 'failed']);
  assert.match(statuses[3].error, /code 463/);
});

test('baileys: lost connections come back with growing pauses', async (t) => {
  const { driver, world } = await setup(t);
  const sock = world.last();
  for (let i = 0; i < 8; i++) sock.close(428);
  const seconds = sock.delays.map((/** @type {number} */ ms) => Math.floor(ms / 1000));
  assert.deepEqual(seconds, [1, 2, 4, 8, 16, 30, 30, 30]);
  assert.equal(driver.status().state, 'connecting');
  await new Promise((resolve) => setImmediate(resolve));
  sock.open();
  assert.equal(driver.status().state, 'ready');
  sock.close(503);
  assert.equal(Math.floor(sock.delays.at(-1) / 1000), 1, 'starts again after a good connection');
  assert.equal(world.sockets.length, 1);
});

test('baileys: situations that need a person', async (t) => {
  /** @type {[number, RegExp][]} */
  const cases = [[440, /Another program/], [403, /refuses this account/], [411, /refuses this account/]];
  for (const [code, detail] of cases) {
    const { driver, world, sessionDir } = await setup(t);
    world.last().close(code);
    assert.deepEqual(world.last().delays, [false]);
    assert.equal(driver.status().state, 'error');
    assert.match(driver.status().detail, detail);
    assert.ok(fs.existsSync(sessionDir), 'the login is kept');
  }
  const { driver, world } = await setup(t);
  for (let i = 0; i < 3; i++) world.last().close(405);
  assert.equal(world.last().delays.at(-1), false);
  assert.match(driver.status().detail, /npm install baileys@latest/);
});

test('baileys: when the phone removes the device the session is deleted', async (t) => {
  const { driver, world, sessionDir, incoming, inbound } = await setup(t);
  const sock = world.last();
  sock.emit('creds.update', {});
  await waitUntil(() => fs.existsSync(path.join(sessionDir, 'creds.json')));
  sock.emit('creds.update', {}); // still being written when the session is deleted
  sock.close(401);
  await waitUntil(() => !fs.existsSync(sessionDir));
  assert.deepEqual([driver.status().state, sock.destroyed], ['disconnected', true]);
  assert.match(driver.status().detail, /Link it again/);
  sock.emit('messages.upsert', { type: 'notify', messages: [incoming({})] });
  assert.deepEqual(inbound, []);

  world.creds = {};
  const pairing = driver.pair({ phone: ANN });
  await waitUntil(() => world.sockets.length === 2 && world.last().connects === 1);
  world.last().emit('connection.update', { qr: 'QR' });
  assert.deepEqual(await pairing, { code: 'ABCD-1234' });
});

test('baileys: log out, stop and start again', async (t) => {
  const { driver, world, sessionDir } = await setup(t);
  await driver.stop();
  assert.deepEqual([driver.status().state, world.last().destroyed, fs.existsSync(sessionDir)],
    ['disconnected', true, true]);
  await driver.start({ onInbound() {}, onStatus() {} });
  assert.equal(world.sockets.length, 2, 'the stored login is used again');
  await new Promise((resolve) => setImmediate(resolve));
  world.last().open();
  world.last().logout = async () => {
    throw boom('Connection Closed', 428);
  };
  await driver.logout();
  assert.deepEqual([driver.status().state, fs.existsSync(sessionDir), world.last().destroyed],
    ['disconnected', false, true]);
  await driver.stop();
});

test('baileys: in the site, from the phone’s message to the stored conversation', async (t) => {
  const { mod, world } = fakeBaileys();
  world.creds = { me: ME, account: {} };
  const site = await startTestApp({ env: { WHATSAPP_DRIVER: 'baileys', OWNER_WHATSAPP: '+447911123456' } });
  t.after(site.close);
  const { app } = site;
  const fakes = installFakeServices(app);
  const { whatsapp } = app.services;
  whatsapp.drivers.baileys = () => createBaileysDriver({
    sessionDir: path.join(site.dataDir, 'whatsapp-session'), log: app.log, clock: app.clock, isOwnMessage: () => false,
    importer: async () => ({ version: '7.3.0', load: async () => mod }),
  });
  await whatsapp.restart();
  await waitUntil(() => world.last()?.connects === 1);
  // The driver begins to listen a moment after it has connected.
  await waitUntil(() => {
    world.last().open();
    return whatsapp.status().state === 'ready';
  });
  fakes.addCustomer({ phone: ANN });
  fakes.answer = () => 'Hello Ann';
  world.numbers.set(ANN, `${ANN}@s.whatsapp.net`);
  world.numbers.set('15550001111', '15550001111@s.whatsapp.net');
  /** @param {string} id @param {string} text @param {object} [key] */
  const message = (id, text, key = {}) => world.last().emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: { remoteJid: `${ANN}@s.whatsapp.net`, fromMe: false, id, ...key }, message: { conversation: text },
      messageTimestamp: Math.floor(Date.now() / 1000),
    }],
  });
  message('IN1', 'Hi');
  await waitUntil(() => world.sent.length === 1);
  await waitUntil(() => whatsapp.listMessages({ direction: 'out', status: 'sent' }).total === 1);
  assert.equal(world.sent[0].content.text, 'Hello Ann');

  message('PHONE1', 'I will call you', { fromMe: true });
  await waitUntil(() => fakes.calls.admin.length === 1);
  assert.equal(fakes.conversations()[0].mode, 'human');

  fakes.command = () => 'No open orders';
  message('CMD1', 'orders', { fromMe: true, remoteJid: '15550001111@s.whatsapp.net' });
  await waitUntil(() => fakes.calls.commands.length === 1);
  await waitUntil(() => world.sent.length === 2, { what: 'the answer to the command' });
  assert.deepEqual([world.sent[1].jid, world.sent[1].content.text], ['15550001111@s.whatsapp.net', 'No open orders']);
  assert.equal(fakes.calls.commands.length, 1, 'our own answer is not a command');
  assert.deepEqual(site.errors(), []);
});

test('baileys: text of the different message types', () => {
  assert.equal(extractText({ conversation: '', extendedTextMessage: { text: 'b' } }), 'b');
  assert.equal(extractText({ buttonsResponseMessage: { selectedButtonId: 'yes', selectedDisplayText: 'Yes' } }), 'Yes');
  assert.equal(extractText({ templateButtonReplyMessage: { selectedDisplayText: 'No' } }), 'No');
  assert.equal(extractText({ listResponseMessage: { title: 'Row 1' } }), 'Row 1');
  assert.equal(extractText({ audioMessage: {} }), '');
  assert.equal(extractText(undefined), '');
});
