// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ENV_VARS, loadEnv, parseEnv } from '../src/env.js';
import { ConfigError } from '../src/util.js';
import { removeDir, tempDir } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseEnv: comments, quotes, export, spaces and line endings', () => {
  const text = [
    '\uFEFF# comment', 'A=1', '', '  B = two words  ', 'export C=3 # note', "D='# not a comment' # note",
    'E="say \'hi\'"', 'F=', 'G=a#b', 'H="C:\\new\\data"', 'I=x=y=z', 'J=#only a comment', 'A=again', 'K=$A ${A}',
  ].join('\r\n');
  assert.deepEqual(parseEnv(text), {
    A: 'again', B: 'two words', C: '3', D: '# not a comment', E: "say 'hi'", F: '', G: 'a#b', H: 'C:\\new\\data',
    I: 'x=y=z', J: '', K: '$A ${A}',
  });
});

test('parseEnv: mistakes name the line, never the content', () => {
  for (const [text, message] of [
    ['A=1\nhunter2 secret', /line 2: expected NAME=value/],
    ['PASS="hunter2', /line 1: the value of PASS has no closing "/],
    ["PASS='hunter2' hunter2", /line 1: unexpected text after the quoted value of PASS/],
    ['1A=hunter2', /line 1/],
  ]) {
    assert.throws(() => parseEnv(String(text)), (/** @type {Error} */ err) => {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /** @type {RegExp} */ (message));
      assert.ok(!err.message.includes('hunter2'));
      return true;
    });
  }
});

test('loadEnv: defaults of SPEC §2.2, typed and frozen', () => {
  const env = loadEnv({ cwd: ROOT, env: {}, file: false });
  assert.equal(env.PORT, 8080);
  assert.equal(env.HOST, '127.0.0.1');
  assert.equal(env.PUBLIC_URL, 'http://localhost:8080');
  assert.equal(env.DATA_DIR, path.join(ROOT, 'data'));
  assert.equal(env.TRUST_PROXY, false);
  assert.equal(env.ADMIN_USERNAME, 'admin');
  assert.equal(env.AI_MODEL, 'auto');
  assert.equal(env.WHATSAPP_DRIVER, 'mock');
  assert.equal(env.WA_AUTOREPLY, 'customers_only');
  assert.equal(env.WA_CLOUD_API_VERSION, 'v27.0');
  assert.equal(env.WA_CLOUD_API_BASE, 'https://graph.facebook.com');
  assert.equal(env.WA_CLOUD_TEMPLATE_LANG, 'en');
  assert.deepEqual(env.explicit, []);
  assert.throws(() => { /** @type {any} */ (env).PORT = 1; }, TypeError);
});

test('loadEnv: the real environment wins over .env, even when it is empty', (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\nSMTP_HOST=mail.test\nAI_MODEL=from-file\nTRUST_PROXY=yes\nDATA_DIR=store\n');
  const real = { PORT: '4000', SMTP_HOST: '' };
  const env = loadEnv({ cwd: dir, env: real });
  assert.equal(env.PORT, 4000);
  assert.equal(env.SMTP_HOST, '');
  assert.equal(env.AI_MODEL, 'from-file');
  assert.equal(env.TRUST_PROXY, 1);
  assert.equal(env.DATA_DIR, path.join(dir, 'store'));
  assert.deepEqual([...env.explicit].sort(), ['AI_MODEL', 'DATA_DIR', 'PORT', 'TRUST_PROXY']);
  assert.deepEqual(real, { PORT: '4000', SMTP_HOST: '' }, 'the environment is not modified');
});

test('loadEnv: values are normalised', () => {
  const env = loadEnv({ file: false, env: {
    PUBLIC_URL: 'https://Shop.example/', AI_BASE_URL: 'http://localhost:3001/v1/', WHATSAPP_DRIVER: 'Cloud', WA_DEFAULT_COUNTRY: '+44',
    SMTP_PORT: '465', SMTP_PASS: ' keep my spaces ', AI_API_KEY: ' pasted \n'.trimEnd(), PORT: '0',
  } });
  assert.equal(env.PUBLIC_URL, 'https://shop.example');
  assert.equal(env.AI_BASE_URL, 'http://localhost:3001/v1');
  assert.equal(env.WHATSAPP_DRIVER, 'cloud');
  assert.equal(env.WA_DEFAULT_COUNTRY, '44');
  assert.equal(env.SMTP_SECURE, true, 'port 465 means TLS');
  assert.equal(env.SMTP_PASS, ' keep my spaces ');
  assert.equal(env.AI_API_KEY, 'pasted');
  assert.equal(env.PORT, 0);
  assert.equal(loadEnv({ file: false, env: { SMTP_PORT: '465', SMTP_SECURE: '0' } }).SMTP_SECURE, false);
});

test('loadEnv: every invalid value is rejected by name', () => {
  /** @type {[string, string][]} */
  const bad = [
    ['PORT', '65536'], ['PORT', '-1'], ['PORT', '80.5'], ['PORT', 'abc'], ['PORT', '0x50'], ['HOST', 'http://x'],
    ['PUBLIC_URL', 'example.com'], ['PUBLIC_URL', 'ftp://example.com'], ['PUBLIC_URL', 'https://u:p@example.com'],
    ['PUBLIC_URL', 'https://example.com/?a=1'], ['PUBLIC_URL', 'javascript:alert(1)'], ['TRUST_PROXY', 'maybe'],
    ['TRUST_PROXY', 'X-Forwarded-For'], ['TRUST_PROXY', 'forwarded'],
    ['ADMIN_USERNAME', 'a b'], ['ADMIN_PASSWORD', 'short'], ['AI_BASE_URL', 'localhost'], ['WHATSAPP_DRIVER', 'twilio'],
    ['OWNER_WHATSAPP', 'call me'], ['OWNER_WHATSAPP', '123'], ['WA_DEFAULT_COUNTRY', 'UK'], ['WA_AUTOREPLY', 'yes'],
    ['WA_CLOUD_PHONE_NUMBER_ID', '../1'], ['WA_CLOUD_API_VERSION', '27'], ['WA_CLOUD_API_BASE', 'x'],
    ['WA_CLOUD_TEMPLATE_OWNER', 'has space'], ['WA_CLOUD_TEMPLATE_LANG', 'english please'], ['SMTP_HOST', 'smtp://x'],
    ['SMTP_PORT', '0'], ['SMTP_SECURE', 'tls'], ['SMTP_FROM', 'nobody'], ['OWNER_EMAIL', 'nobody'],
    ['SMTP_FROM', 'a@b.test\r\nBcc: c@d.test'], ['AI_API_KEY', 'a\nb'],
  ];
  for (const [name, value] of bad) {
    assert.throws(() => loadEnv({ file: false, env: { [name]: value } }), (/** @type {any} */ err) => {
      assert.ok(err instanceof ConfigError, `${name}=${value}`);
      assert.equal(err.problems.length, 1);
      assert.ok(err.problems[0].startsWith(`${name} `), err.message);
      return true;
    }, `${name}=${value} must be refused`);
  }
});

test('TRUST_PROXY: a header visitors can write into is refused with the way out, one of the host is accepted', () => {
  for (const name of ['X-Forwarded-For', 'x-forwarded-for', 'Forwarded']) {
    assert.throws(() => loadEnv({ file: false, env: { TRUST_PROXY: name } }), /TRUST_PROXY must be the number of proxies/);
  }
  for (const name of ['CF-Connecting-IP', 'Fly-Client-IP', 'X-Real-IP', 'True-Client-Ip']) {
    assert.equal(loadEnv({ file: false, env: { TRUST_PROXY: name } }).TRUST_PROXY, name.toLowerCase());
  }
  assert.equal(loadEnv({ file: false, env: { TRUST_PROXY: '1' } }).TRUST_PROXY, 1);
});

test('loadEnv: all problems are reported together and secrets are not repeated', () => {
  assert.throws(() => loadEnv({ file: false, env: { PORT: 'x', ADMIN_PASSWORD: 'hunter2', WA_AUTOREPLY: 'z' } }),
    (/** @type {any} */ err) => {
      assert.equal(err.problems.length, 3);
      assert.ok(!err.message.includes('hunter2'));
      assert.ok(err.message.includes('(got "x")'));
      return true;
    });
});

test('.env.example documents every variable, is valid as it stands and leaves the admin UI in charge', () => {
  const values = parseEnv(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8'));
  assert.deepEqual(Object.keys(values).sort(), Object.keys(ENV_VARS).sort());
  const env = loadEnv({ file: false, env: values });
  // A ★ variable with a value here would lock its field in the admin UI for everyone who copies the file.
  assert.deepEqual([...env.explicit].sort(), ['ADMIN_USERNAME', 'DATA_DIR', 'HOST', 'PORT', 'TRUST_PROXY']);
});
