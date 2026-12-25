// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auditSource, checkSyntax, findProcessExit, redactSecrets, scanSecrets } from '../../../src/builder/gates.js';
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
  assert.deepEqual(hits.map((h) => [h.file, h.line, h.kind]), [['src/a.js', 2, 'openai-key'], ['win.txt', 1, 'openai-key']]);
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
