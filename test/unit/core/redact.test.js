// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForgeError } from '../../../src/core/errors.js';
import { HIDDEN, createRedactor, hideHeaders, redactData, redactError, revealHeaders } from '../../../src/core/redact.js';

const KEY = 'sk-a/b+c&d"e-1234567890';

test('a secret is masked in every spelling a server may use', () => {
  const redact = createRedactor([undefined, '', KEY]);
  const lower = encodeURIComponent(KEY).replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase());
  for (const spelling of [
    KEY, encodeURIComponent(KEY), lower, JSON.stringify({ KEY }), KEY.replace('&', '&amp;').replace('"', '&quot;'),
  ]) {
    const text = redact(`before ${spelling} between ${spelling} after`);
    assert.doesNotMatch(text, /sk-a/, spelling);
    assert.match(text, /^before .*7890.* between .*7890.* after$/);
  }
});

test('a secret is masked when its characters are escaped one by one, each in its own way', () => {
  const key = 'AbC1/dEf2+GhI3/jKl4-mNo_P5.q==';
  const redact = createRedactor([key]);
  const hex = (/** @type {string} */ c, length = 2) => c.charCodeAt(0).toString(16).padStart(length, '0');
  /** @type {Array<(c: string) => string>} */
  const forms = [
    (c) => c, (c) => (/\w/.test(c) ? c : `\\${c}`), (c) => (/\w/.test(c) ? c : `\\\\\\${c}`), (c) => `\\u${hex(c, 4)}`,
    (c) => `\\u${hex(c, 4).toUpperCase()}`, (c) => `\\\\u${hex(c, 4)}`, (c) => `%${hex(c)}`, (c) => `%${hex(c).toUpperCase()}`,
    (c) => `%25${hex(c).toUpperCase()}`, (c) => `&#${c.charCodeAt(0)};`, (c) => `&#x${hex(c)};`, (c) => `&#x${hex(c, 4).toUpperCase()};`,
    (c) => c.replace('/', '&sol;').replace('+', '&plus;'),
  ];
  const all = [...forms, (/** @type {string} */ c) => forms[(c.charCodeAt(0) * 7) % forms.length](c)];
  for (const [i, form] of all.entries()) {
    const written = [...key].map(form).join('');
    assert.equal(redact(`{"detail":"Invalid key: ${written}"}`), '{"detail":"Invalid key: ••••.q=="}', `${i} ${written}`);
  }
  // Keys that look as if they were encoded themselves.
  for (const odd of ['ab%41cd/efgh&amp;ijkl', 'ab\\\\cd\\/ef-0123456789', 'ключ/0123456789']) {
    const clean = createRedactor([odd]);
    for (const written of [odd, JSON.stringify(odd).slice(1, -1), JSON.stringify(odd).slice(1, -1).replaceAll('/', '\\/'),
      encodeURIComponent(odd), encodeURIComponent(encodeURIComponent(odd))]) {
      assert.match(clean(`before ${written} after`), /^before ••••\S{4} after$/, written);
    }
  }
  assert.equal(redact('dEf2+GhI3 is only a part'), 'dEf2+GhI3 is only a part');
});

test('a secret inside base64 is masked, whatever stands before and after it', () => {
  for (const key of ['sk-abcdef1234567890', 'AbC1/dEf2+GhI3/jKl4>>>???']) {
    const redact = createRedactor([`Bearer ${key}`]);
    for (const user of ['', ':', 'a:', 'ab:', 'user:', 'someone@example.com:']) {
      for (const after of ['', '\n', ':x', ':xy']) {
        for (const encoding of /** @type {const} */ (['base64', 'base64url'])) {
          const encoded = Buffer.from(user + key + after).toString(encoding);
          for (const written of [encoded, encoded.replaceAll('/', '\\/'), encodeURIComponent(encoded)]) {
            const cleaned = redact(`bad auth ${written}.`);
            assert.match(cleaned, /••••/, `${user} ${after} ${written}`);
            const left = Buffer.from(cleaned.replace('bad auth ', '').split('••••')[0], 'base64').toString('latin1');
            assert.ok(!left.includes(key.slice(0, 2)), `${cleaned} still shows ${left}`);
          }
        }
      }
    }
  }
});

test('ordinary words and dates are masked only where they are used as a key', () => {
  const ollama = createRedactor(['ollama']);
  const advice = 'model "x" not found, try pulling it first: `ollama pull x` (http://ollama:11434)';
  assert.equal(ollama(advice), advice);
  assert.equal(ollama('the monkey ollama, key-value ollama-2'), 'the monkey ollama, key-value ollama-2');
  for (const [text, cleaned] of [
    ['Incorrect API key provided: ollama. Get one', 'Incorrect API key provided: ••••. Get one'],
    ['Authorization: Bearer ollama', 'Authorization: Bearer ••••'],
    ['{"apiKey":"ollama","app":"ollama"}', '{"apiKey":"••••","app":"ollama"}'],
    ['{\\"api_key\\": \\"ollama\\"}', '{\\"api_key\\": \\"••••\\"}'],
    ['invalid token `ollama`', 'invalid token `••••`'],
    ['Cannot POST /v1/t/ollama/chat', 'Cannot POST /v1/t/••••/chat'],
  ]) assert.equal(ollama(text), cleaned);
  assert.deepEqual(redactData({ apiKey: 'ollama', host: 'ollama', list: ['ollama'] }, ollama),
    { apiKey: '••••', host: 'ollama', list: ['ollama'] });

  for (const value of ['2024-10-21', '2024-05-01-preview', 'application', 'not-needed-here', 'AutoForge', 'My small app']) {
    const text = `model gpt-4o needs ${value} (you sent ${value}); limit 2024`;
    assert.equal(createRedactor([value])(text), text, value);
    assert.doesNotMatch(createRedactor([value])(`api key: ${value}`), new RegExp(value), value);
  }
  // Whatever could be a real key is masked everywhere, and so is a pass phrase.
  for (const value of ['sk-abcdef123456', 'qzxwvbnmkjhgf', 'correct-horse-battery-staple', '2024-10-21-Ab3dE6fG', 'abcdefghijklmnopqrst']) {
    assert.doesNotMatch(createRedactor([value])(`you sent ${value}`), new RegExp(value), value);
  }
});

test('cleaning is quick, also with long secrets and hostile texts', () => {
  const secrets = ['Ab3-'.repeat(500), '\\'.repeat(60), '\\.'.repeat(60), '%25u0075&amp;'.repeat(20)];
  for (const secret of secrets) {
    const redact = createRedactor([secret]);
    const started = performance.now();
    for (const text of [secret, `${secret.slice(0, -1)}!`, '\\'.repeat(15_000), '%25'.repeat(5_000), 'Ab3-'.repeat(4_000),
      Buffer.from(secret).toString('base64').repeat(5), '\\\\.'.repeat(5_000)]) redact(text);
    assert.ok(performance.now() - started < 3_000, `${secret.slice(0, 20)}: ${performance.now() - started} ms`);
    assert.ok(!redact(`x ${secret} y`).includes(secret));
  }
});

test('the key inside an authorization header is masked, the word before it is not', () => {
  const redact = createRedactor([`Bearer ${KEY}`]);
  assert.equal(redact(`Bearer token refused: ${KEY}`), 'Bearer token refused: ••••7890');
  assert.equal(redact(`got "Bearer ${KEY}"`), 'got "••••7890"');
});

test('short values stay, patterns have no special meaning, and without secrets nothing changes', () => {
  assert.equal(createRedactor(['1', 'abc'])('HTTP 401 abc'), 'HTTP 401 abc');
  assert.equal(createRedactor(['a.*b(c|d)[$^'])('a.*b(c|d)[$^ axxb(c|d)[$^'), '••••)[$^ axxb(c|d)[$^');
  assert.equal(createRedactor(['a.*b(c'])('key a.*b(c or key axxb(c'), 'key •••• or key axxb(c');
  assert.equal(createRedactor([undefined])('text'), 'text');
  assert.equal(createRedactor(['\ud800-broken-secret'])('x \ud800-broken-secret'), 'x ••••cret');
});

test('data and errors are cleaned to the last level', () => {
  const redact = createRedactor([KEY]);
  assert.deepEqual(redactData({ a: [KEY, 1, null], [KEY]: { b: KEY } }, redact), {
    a: ['••••7890', 1, null], '••••7890': { b: '••••7890' },
  });
  const inner = new Error(`inner ${KEY}`);
  const err = new ForgeError(`outer ${KEY}`, { details: { list: [KEY] }, cause: inner });
  assert.equal(redactError(err, redact), err);
  assert.equal(err.message, 'outer ••••7890');
  assert.ok(![err.stack, JSON.stringify(err), inner.message, inner.stack].join().includes(KEY));
  const platform = new DOMException(`aborted ${KEY}`);
  assert.equal(redactError(platform, redact).message, 'aborted ••••7890');
});

test('hidden headers show nothing and give their values only to revealHeaders', () => {
  const headers = hideHeaders(['api-key'], () => ({ 'api-key': KEY }));
  assert.deepEqual(headers, { 'api-key': HIDDEN });
  assert.ok(!JSON.stringify(headers).includes(KEY));
  assert.deepEqual(revealHeaders(headers), { 'api-key': KEY });
  assert.deepEqual(revealHeaders({ ...headers }), { 'api-key': HIDDEN });
  assert.deepEqual(revealHeaders({ plain: 'x' }), { plain: 'x' });
  assert.deepEqual(revealHeaders(undefined), {});
});
