// @ts-check
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import tls from 'node:tls';
import { createSmtpClient, encodeHeaderText, SmtpError } from '../src/email/smtp.js';
import { removeDir, startTestApp, tempDir, waitUntil } from './helpers.js';

const MAIL = Object.freeze({ from: 'shop@example.com', to: 'jane@example.org', subject: 'Hello', text: 'Hi Jane' });

/**
 * A scripted mail server. `answers` replaces the reply to a command (first word, or `greeting`, `message`, `user`,
 * `pass`); null = stay silent, 'close' = hang up.
 * @param {import('node:test').TestContext} t
 * @param {{ features?: string[], secureFeatures?: string[], answers?: Record<string, string | null>,
 *   cert?: { key: string, cert: string }, implicitTls?: boolean, bytewise?: boolean,
 *   onConnection?: (socket: net.Socket) => void }} [options]
 */
async function fakeServer(t, options = {}) {
  const { features = ['8BITMIME', 'AUTH PLAIN LOGIN'], answers = {}, cert, implicitTls, bytewise } = options;
  const seen = {
    /** @type {string[]} */ commands: [],
    /** @type {string[]} */ messages: [],
    /** commands that arrived encrypted @type {string[]} */ encrypted: [],
    connections: 0,
    closed: 0,
  };
  /** @type {Set<net.Socket>} */
  const sockets = new Set();

  /** @param {net.Socket} socket @param {boolean} secure @param {boolean} greet */
  const converse = (socket, secure, greet) => {
    sockets.add(socket);
    socket.on('error', () => {});
    let buffer = '';
    let state = 'command';
    /** @param {string} name @param {string} normal */
    const answer = (name, normal) => {
      const text = Object.hasOwn(answers, name) ? answers[name] : normal;
      if (text === null) return;
      if (text === 'close') return void socket.destroy();
      if (!bytewise) return void socket.write(`${text}\r\n`);
      for (const byte of Buffer.from(`${text}\r\n`)) socket.write(Buffer.of(byte));
    };
    /** @param {string} line */
    const command = (line) => {
      seen.commands.push(line);
      if (secure) seen.encrypted.push(line);
      if (state === 'user' || state === 'pass') {
        const now = state;
        state = now === 'user' ? 'pass' : 'command';
        return answer(now, now === 'user' ? '334 UGFzc3dvcmQ6' : '235 welcome');
      }
      const verb = line.split(' ')[0].toUpperCase();
      if (verb === 'EHLO') {
        const list = ['fake.example', ...(secure && options.secureFeatures ? options.secureFeatures : features)];
        return answer('EHLO', list.map((f, i) => `250${i === list.length - 1 ? ' ' : '-'}${f}`).join('\r\n'));
      }
      if (verb === 'STARTTLS') {
        answer('STARTTLS', '220 go ahead');
        if (cert && !Object.hasOwn(answers, 'STARTTLS')) {
          socket.removeAllListeners('data');
          const secured = new tls.TLSSocket(socket, { isServer: true, ...cert });
          converse(secured, true, false);
        }
        return undefined;
      }
      if (line === 'AUTH LOGIN') {
        state = 'user';
        return answer('AUTH', '334 VXNlcm5hbWU6');
      }
      if (verb === 'DATA') {
        if ((answers.DATA ?? '354').startsWith('354')) state = 'data';
        return answer('DATA', '354 go on');
      }
      if (verb === 'QUIT') {
        answer('QUIT', '221 bye');
        return void socket.end();
      }
      if (verb === 'AUTH' && answers.AUTH?.startsWith('334')) state = 'pass';
      return answer(verb, verb === 'AUTH' ? '235 welcome' : '250 ok');
    };
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        const marker = state === 'data' ? '\r\n.\r\n' : '\r\n';
        const end = buffer.indexOf(marker);
        if (end < 0) return;
        const part = Buffer.from(buffer.slice(0, end), 'latin1').toString('utf8');
        buffer = buffer.slice(end + marker.length);
        if (state === 'data') {
          state = 'command';
          seen.messages.push(part);
          answer('message', '250 queued as 42');
        } else command(part);
      }
    });
    if (greet) answer('greeting', '220 fake.example ready');
  };

  const listener = (/** @type {net.Socket} */ socket) => {
    seen.connections++;
    socket.on('close', () => seen.closed++);
    options.onConnection?.(socket);
    converse(socket, implicitTls === true, true);
  };
  const server = implicitTls && cert ? tls.createServer(cert, listener) : net.createServer(listener);
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  return { ...seen, seen, port, options: { host: '127.0.0.1', port, timeoutMs: 2000, name: 'client.example' } };
}

/** @param {string} message @returns {{ headers: Map<string, string>, body: string }} */
function parseMessage(message) {
  const split = message.indexOf('\r\n\r\n');
  const lines = message.slice(0, split).replace(/\r\n[ \t]/g, ' ').split('\r\n');
  return {
    headers: new Map(lines.map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(),
      line.slice(line.indexOf(':') + 2)])),
    body: message.slice(split + 4),
  };
}

/** @param {string} text @returns {string} */
const decodeWords = (text) => text.replace(/\?=\s+=\?/g, '?==?')
  .replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, data) => Buffer.from(data, 'base64').toString('utf8'));

/** @param {string} code @param {Partial<SmtpError>} [more] */
const smtpError = (code, more = {}) => (/** @type {any} */ err) => {
  assert.ok(err instanceof SmtpError, `expected an SmtpError, got ${err}`);
  assert.equal(err.code, code, err.message);
  for (const [key, value] of Object.entries(more)) assert.equal(/** @type {any} */ (err)[key], value, key);
  return true;
};

test('sends a complete message without login', async (t) => {
  const server = await fakeServer(t);
  const clock = { now: () => Date.UTC(2026, 0, 5, 9, 8, 7) };
  const receipt = await createSmtpClient({ ...server.options, clock }).send(MAIL);
  assert.equal(receipt.response, '250 queued as 42');
  assert.deepEqual(server.seen.commands, [
    'EHLO client.example', 'MAIL FROM:<shop@example.com> BODY=8BITMIME', 'RCPT TO:<jane@example.org>', 'DATA', 'QUIT',
  ]);
  const { headers, body } = parseMessage(server.seen.messages[0]);
  assert.equal(headers.get('date'), 'Mon, 05 Jan 2026 09:08:07 +0000');
  assert.equal(headers.get('from'), 'shop@example.com');
  assert.equal(headers.get('to'), 'jane@example.org');
  assert.equal(headers.get('subject'), 'Hello');
  assert.equal(headers.get('message-id'), receipt.messageId);
  assert.match(receipt.messageId, /^<[0-9a-f-]{36}@example\.com>$/);
  assert.equal(headers.get('mime-version'), '1.0');
  assert.equal(headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(headers.get('content-transfer-encoding'), '7bit');
  assert.equal(body, 'Hi Jane');
  await waitUntil(() => server.seen.closed === 1, { what: 'the connection to close' });
});

test('AUTH PLAIN is preferred and carries user and password', async (t) => {
  const server = await fakeServer(t);
  await createSmtpClient({ ...server.options, user: 'shöp', pass: 'pä ss' }).send(MAIL);
  const line = server.seen.commands.find((c) => c.startsWith('AUTH'));
  assert.equal(Buffer.from(String(line).replace('AUTH PLAIN ', ''), 'base64').toString(), '\0shöp\0pä ss');
});

test('AUTH PLAIN with a server that asks for the token separately', async (t) => {
  const server = await fakeServer(t, { answers: { AUTH: '334 ' } });
  await createSmtpClient({ ...server.options, user: 'u', pass: 'p' }).send(MAIL);
  const at = server.seen.commands.findIndex((c) => c.startsWith('AUTH PLAIN'));
  assert.equal(server.seen.commands[at + 1], server.seen.commands[at].split(' ')[2]);
});

test('AUTH LOGIN is used when PLAIN is not offered, also with the old "AUTH=" notation', async (t) => {
  for (const feature of ['AUTH LOGIN CRAM-MD5', 'auth=login']) {
    const server = await fakeServer(t, { features: [feature] });
    await createSmtpClient({ ...server.options, user: 'user', pass: 'secret' }).send(MAIL);
    const at = server.seen.commands.indexOf('AUTH LOGIN');
    assert.deepEqual(server.seen.commands.slice(at + 1, at + 3).map((c) => Buffer.from(c, 'base64').toString()),
      ['user', 'secret']);
    assert.equal(server.seen.messages.length, 1);
  }
});

test('no usable login method is an error, not a message without login', async (t) => {
  for (const [feature, text] of /** @type {const} */ ([['AUTH CRAM-MD5', /CRAM-MD5/], ['SIZE 1000', /no login/]])) {
    const server = await fakeServer(t, { features: [feature] });
    await assert.rejects(createSmtpClient({ ...server.options, user: 'u', pass: 'p' }).send(MAIL), (err) => {
      assert.match(err.message, text);
      return smtpError('E_AUTH')(err);
    });
    assert.equal(server.seen.commands.at(-1), 'QUIT');
    assert.ok(!server.seen.commands.some((c) => c.startsWith('MAIL')));
  }
});

test('a refused login reports the answer of the server but never the password', async (t) => {
  const pass = 'super-secret-1';
  const token = Buffer.from(`\0user\0${pass}`).toString('base64');
  const server = await fakeServer(t, { answers: { AUTH: `535-5.7.8 bad ${pass}\r\n535 5.7.8 (${token})` } });
  await assert.rejects(createSmtpClient({ ...server.options, user: 'user', pass }).send(MAIL), (err) => {
    assert.match(err.message, /refused the login: 535 5\.7\.8 bad/);
    const all = JSON.stringify(err, Object.getOwnPropertyNames(err));
    assert.ok(!all.includes(pass) && !all.includes(token), all);
    return smtpError('E_AUTH', { responseCode: 535, permanent: false })(err);
  });
});

test('replies split into single bytes and over many lines are understood', async (t) => {
  const server = await fakeServer(t, {
    bytewise: true,
    answers: { greeting: '220-welcome\r\n220-to\r\n220 fake', message: '250-first\r\n250' },
  });
  const receipt = await createSmtpClient(server.options).send(MAIL);
  assert.equal(receipt.response, '250 first');
});

test('4xx answers are temporary, 5xx answers to the message are permanent', async (t) => {
  const cases = /** @type {const} */ ([
    ['MAIL', '451 try later', false, /sender shop@example\.com: 451 try later/],
    ['RCPT', '550-no such\r\n550 user', true, /recipient jane@example\.org: 550 no such user/],
    ['RCPT', '450 mailbox busy', false, /450/],
    ['DATA', '554 no valid recipients', true, /554/],
    ['message', '552 too big', true, /552 too big/],
    ['message', '452 disk full', false, /452/],
  ]);
  for (const [command, answer, permanent, text] of cases) {
    const server = await fakeServer(t, { answers: { [command]: answer } });
    await assert.rejects(createSmtpClient(server.options).send(MAIL), (err) => {
      assert.match(err.message, text);
      return smtpError('E_REFUSED', { permanent, responseCode: Number(answer.slice(0, 3)) })(err);
    });
    assert.equal(server.seen.commands.at(-1), 'QUIT', `after ${command}`);
    await waitUntil(() => server.seen.closed === 1, { what: 'the connection to close' });
  }
});

test('an unfriendly greeting is reported', async (t) => {
  const server = await fakeServer(t, { answers: { greeting: '554 go away' } });
  await assert.rejects(createSmtpClient(server.options).send(MAIL), smtpError('E_HELLO', { responseCode: 554 }));
});

test('falls back to HELO for servers without extensions, and then avoids 8-bit data', async (t) => {
  const server = await fakeServer(t, { answers: { EHLO: '502 what?' } });
  await createSmtpClient(server.options).send({ ...MAIL, text: 'Grüße' });
  assert.deepEqual(server.seen.commands.slice(0, 3),
    ['EHLO client.example', 'HELO client.example', 'MAIL FROM:<shop@example.com>']);
  const { headers, body } = parseMessage(server.seen.messages[0]);
  assert.equal(headers.get('content-transfer-encoding'), 'base64');
  assert.equal(Buffer.from(body, 'base64').toString(), 'Grüße');
});

test('a silent server runs into the timeout at every step, and the connection is closed', async (t) => {
  for (const step of ['greeting', 'EHLO', 'MAIL', 'RCPT', 'DATA', 'message']) {
    const server = await fakeServer(t, { answers: { [step]: null } });
    const timeoutMs = 60;
    await assert.rejects(createSmtpClient({ ...server.options, timeoutMs }).send(MAIL), smtpError('E_TIMEOUT'), step);
    await waitUntil(() => server.seen.closed === 1, { what: `the connection to close after ${step}` });
  }
});

test('a server that hangs up is reported at every step', async (t) => {
  for (const step of ['greeting', 'EHLO', 'RCPT', 'message']) {
    const server = await fakeServer(t, { answers: { [step]: 'close' } });
    await assert.rejects(createSmtpClient(server.options).send(MAIL), smtpError('E_CONNECTION'), step);
  }
});

test('problems with QUIT do not turn a sent message into a failure', async (t) => {
  for (const answer of ['close', '500 what?', null]) {
    const server = await fakeServer(t, { answers: { QUIT: answer } });
    const receipt = await createSmtpClient({ ...server.options, timeoutMs: 200 }).send(MAIL);
    assert.equal(receipt.response, '250 queued as 42');
  }
});

test('nobody listening, garbage and floods end in clear errors', async (t) => {
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (closed.address());
  await new Promise((resolve) => closed.close(resolve));
  await assert.rejects(createSmtpClient({ host: '127.0.0.1', port, timeoutMs: 2000 }).send(MAIL), (err) => {
    assert.match(err.message, new RegExp(`127\\.0\\.0\\.1:${port} failed`));
    return smtpError('E_CONNECTION')(err);
  });

  const web = await fakeServer(t, { answers: { greeting: 'HTTP/1.1 400 Bad Request' } });
  await assert.rejects(createSmtpClient(web.options).send(MAIL), smtpError('E_PROTOCOL'));

  for (const flood of ['x'.repeat(100_000), `220-${'y'.repeat(900)}\r\n`.repeat(100)]) {
    const server = await fakeServer(t, {
      answers: { greeting: null }, onConnection: (socket) => void socket.write(flood),
    });
    await assert.rejects(createSmtpClient(server.options).send(MAIL), smtpError('E_PROTOCOL'));
  }
});

test('lines that begin with a dot survive, and text cannot end the message early', async (t) => {
  const server = await fakeServer(t);
  const text = '.first\n..two\r\n.\nRCPT TO:<evil@example.com>\r.\r\nlast\n';
  await createSmtpClient(server.options).send({ ...MAIL, text });
  assert.equal(server.seen.messages.length, 1);
  assert.equal(server.seen.commands.filter((c) => c.startsWith('RCPT')).length, 1);
  const { body } = parseMessage(server.seen.messages[0]);
  assert.equal(body, '..first\r\n...two\r\n..\r\nRCPT TO:<evil@example.com>\r\n..\r\nlast');
  assert.equal(body.replace(/^\./gm, ''), '.first\r\n..two\r\n.\r\nRCPT TO:<evil@example.com>\r\n.\r\nlast');
});

test('UTF-8 text, subject and names arrive intact', async (t) => {
  const server = await fakeServer(t);
  const subject = 'Ihre Bestellung ist fertig – schöne Grüße aus der Werkstatt 🪑🪑🪑 und bis bald, Größe XL';
  await createSmtpClient(server.options).send({
    from: 'Möbel & Co <shop@bücher.example>', to: '"Doe, \\"J\\"" <jane@example.org>', subject, text: 'Grüße 🪑',
  });
  assert.ok(server.seen.commands.includes('MAIL FROM:<shop@xn--bcher-kva.example> BODY=8BITMIME'));
  const raw = server.seen.messages[0];
  assert.ok(raw.split('\r\n\r\n')[0].split('\r\n').every((line) => line.length <= 78 && /^[\x20-\x7e]*$/.test(line)));
  const { headers, body } = parseMessage(raw);
  assert.equal(decodeWords(String(headers.get('subject'))), subject);
  assert.equal(decodeWords(String(headers.get('from'))), 'Möbel & Co <shop@xn--bcher-kva.example>');
  assert.equal(headers.get('to'), '"Doe, \\"J\\"" <jane@example.org>');
  assert.equal(headers.get('content-transfer-encoding'), '8bit');
  assert.equal(body, 'Grüße 🪑');
});

test('lines longer than SMTP allows are sent as base64', async (t) => {
  const server = await fakeServer(t);
  const text = `${'ж'.repeat(700)}\nend`;
  await createSmtpClient(server.options).send({ ...MAIL, text });
  const { headers, body } = parseMessage(server.seen.messages[0]);
  assert.equal(headers.get('content-transfer-encoding'), 'base64');
  assert.ok(body.split('\r\n').every((line) => line.length <= 76));
  assert.equal(Buffer.from(body, 'base64').toString(), text.replace('\n', '\r\n'));
});

test('encodeHeaderText', () => {
  assert.equal(encodeHeaderText('Plain (text), ok?'), 'Plain (text), ok?');
  assert.equal(decodeWords(encodeHeaderText('=?UTF-8?B?SGk=?=')), '=?UTF-8?B?SGk=?=');
  const long = 'x'.repeat(2000);
  assert.ok(encodeHeaderText(long).split('\r\n').every((line) => line.length <= 76));
  assert.equal(decodeWords(encodeHeaderText(long).replace(/\r\n /g, ' ')), long);
});

test('header injection and unusable addresses are refused before anything is sent', async (t) => {
  const server = await fakeServer(t);
  const client = createSmtpClient(server.options);
  const evil = ['a@b.example\r\nBcc: x@y.example', 'a@b.example\nX: 1', 'a@b.example\rX', 'a@b.example\0', 'x\u2028y'];
  for (const value of evil) {
    for (const key of ['from', 'to', 'subject']) {
      await assert.rejects(client.send({ ...MAIL, [key]: value }), smtpError('E_MESSAGE', { permanent: true }),
        `${key} ${JSON.stringify(value)}`);
    }
  }
  const unusable = ['', 'jane', '@example.org', 'jane@', 'a b@example.org', 'a@b.example>, <c@d.example',
    'a@@b.example', 'a@b.example, c@d.example',
    'x <a@b.example> y', 'a@b.example/c', '<a@b.example', `${'a'.repeat(260)}@b.example`,
    'a@b.example> SIZE=1', 'a@b c.example'];
  for (const to of unusable) await assert.rejects(client.send({ ...MAIL, to }), smtpError('E_MESSAGE'), to);
  // @ts-expect-error wrong type on purpose
  await assert.rejects(client.send({ ...MAIL, to: null }), smtpError('E_MESSAGE'));
  // @ts-expect-error wrong type on purpose
  await assert.rejects(client.send({ ...MAIL, text: undefined }), smtpError('E_MESSAGE'));
  assert.equal(server.seen.connections, 0);
});

test('addresses with special characters need a server that supports them', async (t) => {
  const plain = await fakeServer(t);
  await assert.rejects(createSmtpClient(plain.options).send({ ...MAIL, to: 'jörg@example.org' }),
    smtpError('E_MESSAGE'));
  const modern = await fakeServer(t, { features: ['8BITMIME', 'SMTPUTF8'] });
  await createSmtpClient(modern.options).send({ ...MAIL, to: 'jörg@example.org' });
  assert.ok(modern.seen.commands.includes('MAIL FROM:<shop@example.com> BODY=8BITMIME SMTPUTF8'));
  assert.ok(modern.seen.commands.includes('RCPT TO:<jörg@example.org>'));
});

test('the abort signal ends a running and prevents a new conversation', async (t) => {
  const server = await fakeServer(t, { answers: { MAIL: null } });
  const abort = new AbortController();
  const sending = createSmtpClient(server.options).send({ ...MAIL, signal: abort.signal });
  const failed = assert.rejects(sending, smtpError('E_ABORTED'));
  await waitUntil(() => server.seen.commands.some((c) => c.startsWith('MAIL')));
  abort.abort();
  await failed;
  await waitUntil(() => server.seen.closed === 1, { what: 'the connection to close' });
  const late = createSmtpClient(server.options).send({ ...MAIL, signal: abort.signal });
  await assert.rejects(late, smtpError('E_ABORTED'));
  assert.equal(server.seen.connections, 1);
});

/* --------------------------------------------------------------------------------------------- TLS */

const hasOpenssl = spawnSync('openssl', ['version']).status === 0;
const skip = hasOpenssl ? false : 'the openssl command is not installed, so no test certificate can be made';

/** Throw-away certificate for 127.0.0.1. @param {import('node:test').TestContext} t */
function makeCertificate(t) {
  const dir = tempDir('site-cert-');
  t.after(() => removeDir(dir));
  const files = { key: path.join(dir, 'key.pem'), cert: path.join(dir, 'cert.pem'), config: path.join(dir, 'c.cnf') };
  fs.writeFileSync(files.config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=test\n'
    + '[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', files.config,
    '-keyout', files.key, '-out', files.cert], { stdio: 'ignore' });
  return { key: fs.readFileSync(files.key, 'utf8'), cert: fs.readFileSync(files.cert, 'utf8') };
}

test('TLS from the first byte (port 465)', { skip }, async (t) => {
  const cert = makeCertificate(t);
  const server = await fakeServer(t, { cert, implicitTls: true });
  const options = { ...server.options, secure: true, user: 'u', pass: 'p' };
  await createSmtpClient({ ...options, tls: { ca: cert.cert } }).send(MAIL);
  assert.equal(server.seen.messages.length, 1);
  assert.deepEqual(server.seen.encrypted, server.seen.commands);

  // A certificate that nobody vouches for: no login, no message.
  const before = server.seen.commands.length;
  await assert.rejects(createSmtpClient(options).send(MAIL), smtpError('E_CONNECTION'));
  assert.equal(server.seen.commands.length, before);

  const plain = await fakeServer(t);
  await assert.rejects(createSmtpClient({ ...plain.options, secure: true }).send(MAIL), smtpError('E_CONNECTION'));
});

test('STARTTLS upgrades before the login and forgets what was said before', { skip }, async (t) => {
  const cert = makeCertificate(t);
  const server = await fakeServer(t, { cert, features: ['STARTTLS'], secureFeatures: ['8BITMIME', 'AUTH LOGIN'] });
  const options = { ...server.options, user: 'u', pass: 'p' };
  await createSmtpClient({ ...options, tls: { ca: cert.cert } }).send(MAIL);
  assert.deepEqual(server.seen.commands.slice(0, 2), ['EHLO client.example', 'STARTTLS']);
  assert.deepEqual(server.seen.encrypted, server.seen.commands.slice(2));
  assert.equal(server.seen.encrypted[0], 'EHLO client.example');
  assert.equal(server.seen.messages.length, 1);
  await waitUntil(() => server.seen.closed === 1, { what: 'the connection to close' });

  await assert.rejects(createSmtpClient(options).send(MAIL), smtpError('E_CONNECTION'));
  assert.equal(server.seen.messages.length, 1);
});

test('STARTTLS: refusal and data slipped in before the encryption end the conversation', async (t) => {
  const refusing = await fakeServer(t, { features: ['STARTTLS', 'AUTH PLAIN'], answers: { STARTTLS: '454 not now' } });
  await assert.rejects(createSmtpClient({ ...refusing.options, user: 'u', pass: 'p' }).send(MAIL), smtpError('E_TLS'));
  assert.ok(!refusing.seen.commands.some((c) => c.startsWith('AUTH')));

  const injected = await fakeServer(t, { features: ['STARTTLS'], answers: { STARTTLS: '220 go\r\n250 injected' } });
  await assert.rejects(createSmtpClient(injected.options).send(MAIL), smtpError('E_PROTOCOL'));
});

/* ----------------------------------------------------------------------------------------- service */

test('service: off without SMTP_HOST, reads the settings for every message', async (t) => {
  const server = await fakeServer(t);
  const site = await startTestApp();
  t.after(site.close);
  const { email } = site.app.services;
  assert.equal(email.enabled(), false);
  await assert.rejects(email.send(MAIL), smtpError('E_CONFIG'));

  site.app.settings.setMany({ 'email.host': '127.0.0.1', 'email.port': server.port });
  assert.equal(email.enabled(), true);
  const { from: _, ...mail } = MAIL;
  await assert.rejects(email.send(mail), smtpError('E_CONFIG'));
  site.app.settings.set('email.user', 'login@example.com');
  site.app.settings.set('email.pass', 'secret');
  await email.send(mail);
  site.app.settings.set('email.from', 'Test Shop <shop@example.com>');
  await email.send(mail);
  assert.deepEqual(server.seen.messages.map((m) => parseMessage(m).headers.get('from')),
    ['login@example.com', '"Test Shop" <shop@example.com>']);
});

test('a password is never sent unencrypted to another machine', async (t) => {
  const server = await fakeServer(t);
  // 0.0.0.0 leads to this machine on Linux and macOS but is not a loopback name.
  const client = createSmtpClient({ ...server.options, host: '0.0.0.0', user: 'u', pass: 'p' });
  if (process.platform === 'win32') return t.skip('0.0.0.0 cannot be connected to on Windows');
  await assert.rejects(client.send(MAIL), smtpError('E_TLS'));
  assert.ok(!server.seen.commands.some((c) => c.startsWith('AUTH')));
  return undefined;
});
