// @ts-check
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findSecrets, looksRandom, randomValuesIn, valuesInRequest } from '../detect.js';
import { tools } from '../index.js';

// Every sample is put together at run time: complete ones in this file would be findings of this and other scanners.
const RANDOM = [
  'q7Zt', 'R2mX', '9vKd', 'L4wN', 'b8Yc', 'T1pG', 'h6Js', 'F3eQ', 'u5Va', 'M0rB', 'x9Co', 'W2iD',
].join('');
const HEX = ['3f9a', '1c7e', 'b204', 'd85f', '6e1b', '90ac', '47d2', 'f38e'].join('');
const r = (/** @type {number} */ n) => RANDOM.repeat(2).slice(0, n);

/** @param {import('node:test').TestContext} t @param {Record<string, string | Buffer>} files */
function workspace(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

test('recognises well-known key formats and never shows a whole secret', () => {
  /** @type {Array<[string, string]>} */
  const samples = [
    ['aws-access-key', `AKIA${'Q7ZTR2MX9VKDL4WN'}`],
    ['github-token', `ghp_${r(36)}`],
    ['github-token', `github_pat_${r(22)}_${r(48)}`],
    ['gitlab-token', `glpat-${r(20)}`],
    ['slack-token', `xoxb-${'8264019375'}-${r(24)}`],
    ['slack-webhook', `https://hooks.slack.com/services/T${'0A1B2C3D4'}/B${'5E6F7G8H9'}/${r(24)}`],
    ['stripe-key', `sk_live_${r(24)}`],
    ['stripe-webhook-secret', `whsec_${r(32)}`],
    ['google-api-key', `AIza${r(35)}`],
    ['anthropic-key', `sk-ant-api03-${r(40)}`],
    ['openrouter-key', `sk-or-v1-${HEX}${HEX}`],
    ['openai-key', `sk-proj-${r(48)}`],
    ['openai-key', `sk-${r(48)}`],
    ['groq-key', `gsk_${r(52)}`],
    ['huggingface-token', `hf_${r(34)}`],
    ['npm-token', `npm_${r(36)}`],
    ['sendgrid-key', `SG.${r(22)}.${r(43)}`],
    ['telegram-bot-token', `${'829104637'}:AA${r(33)}`],
    ['meta-access-token', `EAA${r(80)}`],
    ['hard-coded-secret', HEX],
    ['hard-coded-secret', r(24)],
  ];
  for (const [kind, secret] of samples) {
    for (const text of [`const apiKey = '${secret}';`, `{ "client_secret": "${secret}" }`]) {
      const hits = findSecrets(text, 'a.js');
      assert.deepEqual(hits.map((h) => h.kind), [kind], text);
      assert.ok(!hits[0].preview.includes(secret.slice(0, 12)), hits[0].preview);
    }
  }
});

test('finds private keys, passwords in URLs and unquoted values in settings files', () => {
  const header = `-----BEGIN RSA ${'PRIVATE'} KEY-----`;
  const pem = findSecrets(`${header}\nMII${r(60)}\n`, 'key.pem');
  assert.deepEqual(pem, [{ index: 0, kind: 'private-key', preview: header, certain: true }]);
  assert.equal(findSecrets(`{"private_key": "${header}\\nMII${r(60)}\\n"}`, 'account.json')[0].kind, 'private-key');
  assert.deepEqual(findSecrets(`if (text.startsWith('${header}')) return;`, 'a.js'), []);

  const [url] = findSecrets(`postgres://app:${r(12)}@db.internal/x`, 'a.js');
  assert.deepEqual(url, { index: 0, kind: 'password-in-url', preview: 'postgres://app:••••@', certain: false });

  assert.equal(findSecrets(`SMTP_PASSWORD=${r(20)}`, '.env').length, 1);
  assert.equal(findSecrets(`x:\n  auth-token: ${r(20)} # note`, 'ci/deploy.yml').length, 1);
  assert.equal(findSecrets(`token = ${r(20)}`, 'a.js').length, 0, 'an identifier in code is not a value');
});

test('ignores placeholders, references and ordinary text', () => {
  const lines = [
    "apiKey: 'your-key-here-0a1b2c3d4e'", `const token = 'sk-${'x'.repeat(40)}'`, `AKIA${'IOSFODNN7EXAMPLE'}`,
    "secret: 'EXAMPLE7f3a9c1e5b2d8f4a'", "password = '${DB_PASSWORD_9f3a1c}'", 'api_key: "{{ secrets.API_KEY_1a2b }}"',
    "token: 'process.env.TOKEN_1A2B3C4D'", "apiKey = '<api-key-1a2b3c4d5e6f>'", "secret = 'changeme-1a2b3c4d5e6f7a'",
    "class: 'sk-loading-spinner-container-large-2'", "tokenUrl: 'https://auth.test/a1B2c3D4e5F6g7'",
    "passwordField: 'login-password-input-2'", "const password = 'Secret-pass-12345';",
    'postgres://user:password@localhost/db',
    `sk-${'1234567890'}abcdefABCDEF1234`, "tokenType: 'application/x-www-form'", 'http://localhost:3000/@user',
    `"integrity": "sha512-${r(40)}"`, "secretFile: './config/a1B2c3D4e5F6'", `sha = '${HEX}'`,
  ];
  for (const line of lines) {
    assert.deepEqual(findSecrets(line, 'a.js'), [], line);
    assert.deepEqual(findSecrets(line, 'a.yml'), [], line);
  }
});

test('generated values count as random, names do not', () => {
  for (const value of [HEX, r(16), r(40), '5d41402abc4b2a76b9719d911017c592']) {
    assert.equal(looksRandom(value), true, value);
  }
  for (const value of [
    'MyVerySecretPassword2024', 'abcdefghijklmnopqrst', '2024120112301530', 'session-cookie-name-v2',
  ]) {
    assert.equal(looksRandom(value), false, value);
  }
});

/** @param {unknown} value */
const base64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

test('finds keys by the end of their name, web tokens and Authorization headers', () => {
  const kinds = (/** @type {string} */ line) => findSecrets(line, 'a.js').map((h) => h.kind);
  for (const line of [`const OPENWEATHER_KEY = '${HEX}';`, `{ mapsKey: "${r(24)}" }`, `{ 'x-weather-key': '${HEX}' }`]) {
    assert.deepEqual(kinds(line), ['hard-coded-secret'], line);
  }
  const token = [base64url({ alg: 'HS256' }), base64url({ sub: 'u-77', role: 'admin' }), r(43)].join('.');
  assert.deepEqual(kinds(`headers.Authorization = 'Bearer ${token}'`), ['json-web-token']);
  assert.deepEqual(kinds(`fetch(url, { headers: { Authorization: 'Bearer ${r(32)}' } })`), ['authorization-header']);
  const [basic] = findSecrets(`{ Authorization: 'Basic ${Buffer.from('admin:hunter2-real').toString('base64')}' }`, 'a.js');
  assert.equal(basic.kind, 'authorization-header');
  assert.ok(!basic.preview.includes('hunter'));
});

test('harmless values are not taken for credentials', () => {
  const sample = [base64url({ alg: 'HS256' }), 'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0', r(43)].join('.');
  for (const line of [
    "sessionToken: '550e8400-e29b-41d4-a716-446655440000'", `const PASSWORD_HASH = '${HEX}${HEX}';`, `passwordDigest: 'sha256:${HEX}${HEX}'`,
    `publicKey: '${r(40)}'`, `siteKey = '${r(40)}'`, `cacheKey: '${HEX}'`, `const monkey = '${r(24)}';`, `jwt = '${sample}'`,
    "Authorization: 'Bearer test-token'", "Authorization: 'Bearer ${token}'", "'Bearer secret-token-for-tests'",
    `'Basic ${Buffer.from('user:password').toString('base64')}'`, "'Basic realm-of-the-shop'", `"Basic information about tokens"`,
  ]) assert.deepEqual(findSecrets(line, 'a.js'), [], line);
});

test('random values in a request are credentials, unless they are links or named as something public', () => {
  assert.deepEqual(randomValuesIn(`Use my weather code ${HEX}. MAPS=${r(24)}, "token":"${r(20)}!"`), [HEX, r(24), r(20)]);
  assert.deepEqual(randomValuesIn(`see https://api.test/v1?api_key=${r(20)}&page=2`), [r(20)]);
  for (const text of [
    `https://docs.test/d/${r(30)}/edit`, 'Wallet address: 1BoatSLRHtKNngkdXEeobR76b53LETtpyT', 'donate to wallet 0x52908400098527886E0F7030069857D2E4169EE7',
    'our place id ChIJN1t_tDeuEmsRUsoyG83frY4', 'IBAN DE89370400440532013000', 'order number A1B2C3D4E5F6G7H8', 'id 550e8400-e29b-41d4-a716-446655440000',
    'call +49 30 12345678901234', 'mail anna.b1c2d3e4f5g6@example.com', 'a-perfectly-normal-long-word-with-2-numbers-4-you',
  ]) assert.deepEqual(randomValuesIn(text), [], text);
});

test('only a format that identifies itself makes a finding certain', () => {
  const certain = (/** @type {string} */ line, file = 'a.js') => findSecrets(line, file).map((h) => h.certain);
  const token = (/** @type {object} */ head, /** @type {string} */ signature) => [base64url(head), base64url({ sub: 'u-77', role: 'admin' }), signature].join('.');
  const signed = token({ alg: 'HS256' }, r(43));
  assert.deepEqual(certain(`const a = 'sk_live_${r(24)}';`), [true]);
  assert.deepEqual(certain(`const jwt = '${signed}';`), [true]);
  assert.deepEqual(certain(`Send ${signed} with each call.`, 'docs/api.md'), [false], 'documentation shows tokens');
  assert.deepEqual(certain(`const jwt = '${token({ alg: 'HS256' }, r(20))}';`), [false], 'no signature of this algorithm is that short');
  assert.deepEqual(certain(`const jwt = '${token({ alg: 'none' }, r(43))}';`), [false]);
  const [head, body] = [base64url({ alg: 'HS256' }), base64url({ sub: 'u-77' })];
  const tutorial = `${head}.${body}.${createHmac('sha256', 'your-256-bit-secret').update(`${head}.${body}`).digest('base64url')}`;
  assert.deepEqual(certain(`const jwt = '${tutorial}';`), [false], 'signed with the word of a tutorial');
  for (const line of [
    `const publishableKey = 'pk_test_${r(30)}';`, `const applicationServerKey = 'B${r(48)}${r(38)}';`, `const VAPID_PUBLIC_KEY = 'B${r(48)}${r(38)}';`,
    `const usdc = { tokenAddress: '0x${'A0b86991c6218b36c1d1'}${'9D4a2e9Eb0cE3606eB48'}' };`, `const apiKey = '${HEX}';`, `Authorization: 'Bearer ${r(32)}'`,
  ]) assert.ok(certain(line).every((c) => !c), line);
});

test('a value of a request is a credential only directly beside a word that says so', () => {
  const key = r(24);
  for (const text of [
    `My key is ${key}.`, `my OpenAI key: ${key}`, `WEATHER_KEY=${key}`, `mapsKey: "${key}"`, `"token":"${key}"`, `The key for the weather service is ${key}`, `password\n${key}`,
    `${key} is my maps key`, `log in with ${key} (password)`, `https://api.test/v1?api_key=${key}&page=2`, `It returns prices. My API key: ${key}`, `I would like to use my key ${key}`,
  ]) assert.deepEqual(valuesInRequest(text), { credentials: [key], doubtful: [], examples: [] }, text);
  for (const text of [`Use my weather code ${key}.`, `my public key is ${key}`, `the monkey ${key}`, `my key is ${r(15)}`]) {
    const { credentials, doubtful } = valuesInRequest(text);
    assert.deepEqual([credentials.length, doubtful.length], [0, 1], text);
  }
  // Public by their form, although the word in front of them says "token" or "key"; a private key is longer.
  const hex = 'A0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
  for (const text of [`Show the USDC token 0x${hex} on a page`, `The key pk_live_${r(24).replace(/[^A-Za-z\d]/g, '7')} goes into the page`]) {
    assert.deepEqual(valuesInRequest(text).credentials, [], text);
  }
  assert.equal(valuesInRequest(`my private key 0x${hex}1c2d3e4f5a6b7c8d9e0f1a2b`).credentials.length, 1);
  for (const text of [
    '"Hello, World 2026!" gives SGVsbG8sIFdvcmxkIDIwMjYh', 'a duration such as "1d2h30m15s500ms"', 'licence keys in the form AB12C-DE34F-GH56I-JK78L', `a token like ${key} is refused`,
    'vehicle numbers, for example 1HGCM82633A004352', `For example, the token ${key} is refused`,
  ]) {
    const { credentials, doubtful, examples } = valuesInRequest(text);
    assert.deepEqual([credentials.length, doubtful.length, examples.length], [0, 0, 1], text);
  }
});

test('scans a workspace: locations, skipped files and folders', async (t) => {
  const key = `ghp_${r(36)}`;
  const dir = workspace(t, {
    'src/a.js': `// one\r\n// two\r\nconst t = '${key}';\nconst u = 'fine';\n\nconst v = '${key}';\n`,
    'utf16.txt': Buffer.from(`\uFEFFtoken ${key}`, 'utf16le'),
    'node_modules/x/index.js': key,
    '.git/config': key,
    '.env.example': `API_KEY=${r(24)}`,
    'config.example.json': `{"token":"${key}"}`,
    '.env': `API_KEY=${key}\n`,
    'image.png': Buffer.concat([Buffer.from([0x89, 0x50, 0, 0]), Buffer.from(key)]),
    'huge.txt': `${key}\n${'a'.repeat(1024 * 1024)}`,
  });
  const result = await tools.scan({}, { workspace: dir });
  const places = result.findings.map((f) => `${f.file}:${f.line}`);
  assert.deepEqual(places, ['.env:1', 'config.example.json:1', 'src/a.js:3', 'src/a.js:6', 'utf16.txt:1'], 'a made-up value in a template is an example, a real key is not');
  assert.ok(result.findings.every((f) => f.certain));
  assert.equal(result.filesScanned, 5);
  assert.equal(result.filesSkipped, 2);
  assert.equal(result.complete, true);
  assert.ok(!JSON.stringify(result).includes(key));

  const part = await tools.scan({ dir: 'src' }, { workspace: dir });
  assert.deepEqual(part.findings.map((f) => f.file), ['src/a.js', 'src/a.js'], 'paths stay relative to the project');
  const limited = await tools.scan({ maxFiles: 1 }, { workspace: dir });
  assert.equal(limited.complete, false);
  assert.equal(limited.filesScanned + limited.filesSkipped, 1);
});

test('stays inside the workspace', async (t) => {
  const dir = workspace(t, { 'a.txt': 'x' });
  for (const bad of ['..', '../..', '/', 'a/../../b', '..\\..']) {
    await assert.rejects(tools.scan({ dir: bad }, { workspace: dir }), /inside the project/, bad);
  }
  await assert.rejects(tools.scan({ dir: 'missing' }, { workspace: dir }), /no folder/);
  await assert.rejects(tools.scan({ dir: 'a.txt' }, { workspace: dir }), /no folder/);
  await assert.rejects(tools.scan({}, { workspace: null }), /needs a workspace/);
  if (process.platform === 'win32') return; // creating links needs a privilege there
  fs.symlinkSync(os.tmpdir(), path.join(dir, 'link'));
  await assert.rejects(tools.scan({ dir: 'link' }, { workspace: dir }), /inside the project/);
  assert.equal((await tools.scan({}, { workspace: dir })).filesScanned, 1);
});

test('stays fast on long lines', () => {
  const started = performance.now();
  for (const piece of ['a', 'token', 'token=', 'sk-', 'a://b:', '-----BEGIN ', 'secret_', '"api_key":"']) {
    findSecrets(piece.repeat(Math.ceil(1_000_000 / piece.length)), '.env');
  }
  assert.ok(performance.now() - started < 20_000, `${performance.now() - started} ms`);
});
