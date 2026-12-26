// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  auditSource, checkSyntax, fileAdvice, findProcessExit, redactSecrets, requestSecrets, scanSecrets, smokeServer,
} from '../../../src/builder/gates.js';
import { useTempDir } from '../../helpers/tmp.js';

/** Put together here, so that no scanner takes this file for a leak. */
const KEY = ['sk', 'proj', 'Ab3dEf6hIj9kLmN2pQr5tUv8xYz1Cd4Fg7Hj0KlM'].join('-');

test('only the entry file may end the process', () => {
  const options = { zeroDependency: true, knownFiles: new Set(['server.js']), entryFiles: ['server.js'] };
  const code = "export function stop() {\n  process.exit(0);\n}\n";
  assert.deepEqual(auditSource('server.js', code, options).problems, []);
  const { ok, problems } = auditSource('src/app.js', code, options);
  assert.equal(ok, false);
  assert.match(problems[0], /line 2 calls process\.exit\(\)/);
  assert.equal(auditSource('test/app.test.js', code, options).ok, false, 'also not in tests');
});

test('findProcessExit sees calls, not mentions', () => {
  assert.equal(findProcessExit('// never call process.exit()\nconst help = "process.exit(1)";\nprocess.exitCode = 1;\n'), null);
  assert.equal(findProcessExit('/* process.exit() */ const a = `process.exit()`;'), null);
  assert.equal(findProcessExit('a();\nprocess . exit ( 1 );'), 2);
  assert.equal(findProcessExit('b();\nprocess?.exit?.();'), 2);
  assert.equal(findProcessExit("import { exit } from 'node:process';\nexit();"), 1);
  assert.equal(findProcessExit("import { env } from 'node:process';"), null);
  assert.equal(findProcessExit("const quote = /['\"]/;\nconst help = 'never call process.exit() here';"), null, 'a quote in a regular expression');
});

test('a complete HTML document has to end, a fragment does not', async (t) => {
  const dir = useTempDir(t);
  /** @param {string} html */
  const check = async (html) => {
    fs.writeFileSync(path.join(dir, 'x.html'), html);
    return checkSyntax(dir, 'x.html');
  };
  assert.equal((await check('<!doctype html><html><body></body></HTML>\n<!-- made by hand -->\n')).ok, true);
  assert.equal((await check('<li>one</li>')).ok, true);
  const cut = await check('<!doctype html>\n<html><body><h1>Hi</h1>\nI am sorry, I cannot see the file.');
  assert.equal(cut.ok, false);
  assert.match(cut.detail, /cut off/);
});

test('a page that was pasted together is refused, a page that writes another document is not', async (t) => {
  const dir = useTempDir(t);
  /** @param {string} html */
  const check = async (html) => {
    fs.writeFileSync(path.join(dir, 'x.html'), html);
    return checkSyntax(dir, 'x.html');
  };
  const page = '<!doctype html>\n<html lang="en"><head><title>A</title></head><body><p>x</p></body></html>';
  for (const twice of [`${page.replace('</body></html>', '')}\n${page}`, `${page}\n${page}`, page.replace('<body>', '<body><html>')]) {
    const result = await check(twice);
    assert.equal(result.ok, false);
    assert.match(result.detail, /more than once/);
  }
  for (const extra of [
    "<script>const w = open(''); w.document.write('<!doctype html><html><body>print</body></html>');</script>",
    '<!-- <!doctype html><html> was here -->', '<textarea><!doctype html><html></textarea>',
    '<iframe srcdoc="<!doctype html><html></html>"></iframe>', '<pre>&lt;!doctype html&gt;</pre>', '<html-viewer></html-viewer>',
  ]) assert.deepEqual(await check(page.replace('<p>', `${extra}<p>`)), { ok: true, detail: '' }, extra);
});

test('advice about a test file ignores comments and strings, and is not given to ordinary tests', () => {
  const head = "import test, { it } from 'node:test';\nimport assert, { equal } from 'node:assert/strict';\n";
  const advice = (/** @type {string} */ body) => fileAdvice('test', head + body).join('\n');
  for (const honest of [
    "test('adds', () => { assert.deepEqual(add({ todo: 'Buy milk' }), { todo: 'Buy milk' }); });",
    "test('pages', () => { assert.deepEqual(list({ skip: 10, only: true }), []); });",
    "test('id', () => { assert.ok(/^a/.test(id()) && /b$/.test(id())); });",
    "test('named', () => { equal(1, 1); });", "it('t.assert', (t) => { t.assert.equal(1, 1); });",
    "test('direct', () => { assert(1); });",
  ]) assert.equal(advice(honest), '', honest);
  assert.match(advice("test('a', () => { /* assert.equal(1, 1) */ });"), /too few assertions \(0\)/);
  assert.match(advice("test('a', () => { log('assert(1)'); });"), /too few assertions \(0\)/);
  assert.match(advice("// test('a', …)"), /no test\(\)/);
  for (const skipped of ["test('a', { skip: true }, () => assert(1));", "it.only('a', () => assert(1));", "test('a', (t) => { t.skip(); assert(1); });"]) {
    assert.match(advice(skipped), /must not use skip/, skipped);
  }
  assert.match(fileAdvice('asset', 'x\n'.repeat(430)).join(), /431 lines/);

  // A test of pages checks by waiting for what a person must see. From a real build: this gate refused such a test
  // three times ("too few assertions (3) for 4 test case(s)"), so a test that was known to be wrong stayed.
  const pages = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { openBrowser } from '../lib/browser-testing.js';\n";
  const pageTest = (/** @type {string} */ body) => fileAdvice('test', `${pages}test('F1.1 a visitor sees the dates', async (t) => { const page = await open(t); ${body} });`).join('\n');
  assert.equal(pageTest("await page.waitForText('#list', 'Saturday');"), '');
  assert.equal(pageTest("await page.click('#send'); await page.waitForTextGone('#list', 'Ann');"), '');
  // The other side: a wait that nobody waits for, a wait in a comment, and a file without the page helper check nothing.
  assert.match(pageTest("page.waitForText('#list', 'Saturday');"), /too few assertions \(0\)/);
  assert.match(pageTest("// await page.waitForText('#list', 'Saturday');"), /too few assertions \(0\)/);
  assert.match(pageTest("await page.click('#send');"), /too few assertions \(0\)/);
  assert.match(advice("test('a', async () => { await page.waitForText('#list', 'x'); });"), /too few assertions \(0\)/);
});

test('hard-coded credentials are found and only ever shown masked', (t) => {
  const dir = useTempDir(t);
  /** @type {Record<string, string | Buffer>} */
  const files = {
    'src/a.js': `const x = 1;\nconst OPENAI_API_KEY = '${KEY}';\n`, 'src/ok.js': 'const key = process.env.API_KEY;\n',
    '.env.example': `API_KEY=${KEY}\n`, 'logo.png': Buffer.concat([Buffer.from([0]), Buffer.from(KEY)]),
    'win.txt': Buffer.from(`\ufeffkey ${KEY}`, 'utf16le'),
  };
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  const hits = scanSecrets(dir, [...Object.keys(files), 'gone.js']);
  assert.deepEqual(hits.map((h) => [h.file, h.line, h.kind, h.certain]), [['src/a.js', 2, 'openai-key', true], ['.env.example', 1, 'openai-key', true], ['win.txt', 1, 'openai-key', true]]);
  assert.ok(!JSON.stringify(hits).includes(KEY.slice(0, 12)));
});

test('redactSecrets masks credentials and leaves the rest of the text alone', () => {
  const pem = ['-----BEGIN PRIVATE', 'KEY-----\n'].join(' ') + `${KEY.slice(8)}\n` + ['-----END PRIVATE', 'KEY-----'].join(' ');
  const text = `Use ${KEY}, then postgres://bob:hunter2xx@host/db.\n${pem}\nTOKEN=Zx8Qw3Er5Ty7Ui9Op1As done`;
  const masked = redactSecrets(text, { bareValues: true });
  for (const secret of [KEY, 'hunter2xx', KEY.slice(8), 'Zx8Qw3Er5Ty7Ui9Op1As']) assert.ok(!masked.includes(secret), secret);
  assert.match(masked, /^Use sk-p•••• \(\d+ characters\), then postgres:\/\/bob:••••@host\/db\.\n/);
  assert.match(masked, /TOKEN=Zx8Q•••• \(20 characters\) done$/);
  assert.equal(redactSecrets('nothing to hide'), 'nothing to hide');
});

test('a value that only looks random is a note; a key that identifies itself is a finding everywhere', (t) => {
  const dir = useTempDir(t);
  /** @type {Record<string, string>} */
  const files = {
    'test/a.test.js': `const user = { password: 'S3cureP4ssw0rd!2024', sessionToken: 'a1b2c3d4e5f6a7b8c9d0' };\nlogin('postgres://bob:hunter2xx@host/db');\n`,
    'test/fixtures/keys.js': `export const apiKey = '${KEY}';\n`,
    'src/a.js': "const apiKey = 'a1b2c3d4e5f6a7b8c9d0';\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  const hits = scanSecrets(dir, Object.keys(files));
  assert.deepEqual(hits.filter((h) => h.file === 'test/a.test.js').map((h) => h.certain), [false, false, false]);
  assert.deepEqual(hits.filter((h) => h.certain).map((h) => h.file), ['test/fixtures/keys.js'], 'who can tell what the other one opens?');
  assert.deepEqual(hits.at(-1), { file: 'src/a.js', line: 1, kind: 'hard-coded-secret', preview: 'a1b2•••• (20 characters)', certain: false, fromRequest: false });
});

test('a credential from the request is found wherever it turns up, and masked', (t) => {
  const dir = useTempDir(t);
  const value = ['9f86d081', '884c7d65', '9a2feaa0', 'c55ad015'].join('');
  const known = requestSecrets(`A weather page. Use my access token ${value}. Our shop: https://example.com/shop/a1B2c3D4e5F6g7H8i9J0`);
  assert.deepEqual(known, [value], 'a link is meant to be used');
  fs.writeFileSync(path.join(dir, 'a.js'), `fetch(url + '&appid=${value}');\n`);
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'test', 'a.test.js'), `const x = '${value}';\n`);
  assert.deepEqual(scanSecrets(dir, ['a.js', 'test/a.test.js']), []);
  fs.writeFileSync(path.join(dir, '.env.example'), `APPID=${value}\nOTHER_KEY=a1b2c3d4e5f6a7b8c9d0\n`);
  assert.deepEqual(scanSecrets(dir, ['.env.example'], { known }).map((h) => [h.line, h.certain, h.fromRequest]), [[1, true, true]], 'also in a template, where other values are examples');
  assert.deepEqual(scanSecrets(dir, ['a.js'], { doubtful: known }).map((h) => [h.kind, h.certain]), [['value-from-the-request', false]]);
  const hits = scanSecrets(dir, ['a.js', 'test/a.test.js'], { known });
  assert.deepEqual(hits.map((h) => [h.file, h.kind, h.certain]), [['a.js', 'secret-from-the-request', true], ['test/a.test.js', 'secret-from-the-request', true]]);
  const masked = redactSecrets(`code ${value} and key ${KEY}`, { known });
  assert.match(masked, /^code 9f86•••• \(32 characters\) and key sk-p•••• \(\d+ characters\)$/);
});

test('the smoke run keeps its data out of the project, unless a folder is named', async (t) => {
  const dir = useTempDir(t);
  fs.writeFileSync(path.join(dir, 'server.js'), `const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path');
const dir = process.env.DATA_DIR ?? 'data'; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'shop.db'), 'x'); console.log('data in ' + dir);
http.createServer((q, r) => r.end('ok')).listen(process.env.PORT, '127.0.0.1');`);
  const spec = { cmd: process.execPath, args: ['server.js'], portEnv: 'PORT', probes: [{ path: '/', expectText: 'ok' }] };
  const smoke = await smokeServer(dir, spec);
  assert.equal(smoke.ok, true, smoke.output);
  assert.deepEqual(fs.readdirSync(dir), ['server.js']);
  const used = /data in (\S+)/.exec(smoke.output)?.[1] ?? '';
  assert.ok(path.isAbsolute(used) && !fs.existsSync(used), 'the folder is removed');
  await smokeServer(dir, { ...spec, env: { DATA_DIR: path.join(dir, 'data') } });
  assert.equal(fs.existsSync(path.join(dir, 'data', 'shop.db')), true);
});
