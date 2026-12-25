// @ts-check
/**
 * The starter "node-web-service": what AutoForge copies into a new project has to work, the conventions given to the
 * models have to be true, and an application written by them has to pass without touching the foundation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditSource, checkSyntax, scanSecrets, smokeServer } from '../../src/builder/gates.js';
import { isProjectFile } from '../../src/builder/projects.js';
import { runCommand, startProcess } from '../../src/core/proc.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STARTER = path.join(ROOT, 'starters', 'node-web-service');
const TEMPLATE = path.join(STARTER, 'template');
const starter = JSON.parse(fs.readFileSync(path.join(STARTER, 'starter.json'), 'utf8'));
const conventions = fs.readFileSync(path.join(STARTER, starter.conventions), 'utf8');

/** @param {string} dir @returns {string[]} files as POSIX paths relative to `dir` */
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();

/** A new project as a build makes it: the template with its texts filled in, plus the written files. */
function createProject(t, { summary = 'Appointments', from = path.join(STARTER, 'example'), files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-starter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  fs.cpSync(TEMPLATE, dir, { recursive: true });
  const file = path.join(dir, 'package.json');
  const text = fs.readFileSync(file, 'utf8').replaceAll('__PROJECT_SLUG__', 'appointments')
    .replaceAll('__PROJECT_SUMMARY__', () => JSON.stringify(summary.slice(0, 200)).slice(1, -1));
  fs.writeFileSync(file, text);
  if (from) fs.cpSync(from, dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

/**
 * Run the test script of a project and count. The builder's own runner gives it a clean environment: with the variables
 * of this test run the inner `node --test` would skip every file and still exit with 0.
 */
async function runTests(dir) {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const args = [...scripts.test.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(args.slice(0, 2), ['node', '--test']);
  const { code, output } = await runCommand({
    cmd: process.execPath, args: ['--test', '--test-reporter=tap', ...args.slice(2)], cwd: dir, timeoutMs: 180_000,
    maxOutputBytes: 5_000_000,
  });
  const count = (/** @type {string} */ what) => Number(new RegExp(`^# ${what} (\\d+)`, 'm').exec(output)?.[1] ?? -1);
  const failures = output.split('\n').filter((line) => /^\s*not ok/.test(line));
  return { code, failures, output, passed: count('pass'), failed: count('fail'), skipped: count('skipped') };
}

/** @param {string} dir @returns {number} test cases written in the files of a folder */
const testsWritten = (dir) => filesIn(dir).filter((name) => name.endsWith('.test.js'))
  .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
  .map((text) => text.match(/^\s*(?:test|onlyWithFileModes)\('/gm)?.length ?? 0)
  .reduce((sum, count) => sum + count, 0);

test('a project with the example passes its tests and those of the foundation', { timeout: 200_000 }, async (t) => {
  const result = await runTests(createProject(t));
  assert.deepEqual(result.failures, [], result.output.slice(-3000));
  assert.deepEqual([result.code, result.failed, result.skipped], [0, 0, 0]);
  const foundation = testsWritten(path.join(TEMPLATE, 'test', 'foundation'));
  const example = testsWritten(path.join(STARTER, 'example', 'test'));
  assert.ok(foundation >= 100 && example >= 12, `${foundation} + ${example} tests are written`);
  const onWindows = process.platform === 'win32' ? 3 : 0; // file modes and links
  assert.equal(result.passed, foundation + example - onWindows);
});

test('the example in the conventions is complete and passes its test', { timeout: 200_000 }, async (t) => {
  const code = /```js\n([\s\S]*?)```/.exec(conventions)?.[1] ?? '';
  const parts = code.split(/^\/\/ ((?:src|test)\/\S+)\n/m).slice(1);
  /** @type {Record<string, string>} */
  const files = {};
  for (let i = 0; i < parts.length; i += 2) files[parts[i]] = parts[i + 1];
  assert.deepEqual(Object.keys(files), ['src/app.js', 'src/guestbook.js', 'test/guestbook.test.js']);
  const dir = createProject(t, { from: '', files });
  fs.rmSync(path.join(dir, 'test', 'foundation'), { recursive: true });
  const result = await runTests(dir);
  assert.deepEqual([result.code, result.passed, result.failed], [0, 1, 0], result.output.slice(-3000));
});

test('the started service answers its probes', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t);
  const smoke = await smokeServer(dir, { ...starter.run, cmd: process.execPath, probes: starter.probes });
  assert.equal(smoke.ok, true, `${smoke.detail}\n${smoke.output}`);
  assert.match(smoke.output, /Running at http:\/\/127\.0\.0\.1:\d+/);
});

test('the owner gets to see a password although the check of a build started the service first', async (t) => {
  const dir = createProject(t);
  const printed = async () => {
    const { output } = await smokeServer(dir, { ...starter.run, cmd: process.execPath, probes: starter.probes });
    return /signed in once\): ([\w-]{23})/.exec(output)?.[1];
  };
  const [first, second] = [await printed(), await printed()];
  assert.ok(first && second && first !== second, 'the first one was read by nobody, so it is replaced');
});

test('the service stops by itself when it is asked to, and names a wrong setting', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t);
  const server = { cmd: process.execPath, args: ['server.js'], cwd: dir };
  const wrong = await runCommand({ ...server, env: { PORT: 'abc' }, timeoutMs: 20_000 });
  assert.equal(wrong.code, 1);
  assert.match(wrong.output, /Could not start: Please correct these settings: PORT must be a whole number/);
  if (process.platform === 'win32') return; // there is no polite signal to send
  let output = '';
  const child = startProcess({ ...server, env: { PORT: '0' }, onOutput: (text) => { output += text; } });
  t.after(() => child.stop());
  while (!/Running at (\S+)/.test(output)) await new Promise((resolve) => setTimeout(resolve, 20));
  const url = String(/Running at (\S+)/.exec(output)?.[1]);
  await (await fetch(url)).text(); // leaves a connection open, as browsers do
  process.kill(child.pid, 'SIGTERM');
  assert.equal((await child.exited).code, 0);
  assert.match(output, /Stopping \(SIGTERM\)/);
});

test('the password can be reset from the command line', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t);
  const command = { cmd: process.execPath, args: ['lib/reset-password.js'], cwd: dir, timeoutMs: 20_000 };
  const reset = () => runCommand(command);
  const early = await reset();
  assert.equal(early.code, 1);
  assert.match(early.output, /Start the service once first/);
  await smokeServer(dir, { ...starter.run, cmd: process.execPath, probes: [] });
  const done = await reset();
  assert.equal(done.code, 0, done.output);
  assert.match(done.output, /New password: \w{5}(-\w{5}){3}\n/);
});

test('the package file survives any summary', (t) => {
  const summary = 'Say "hello" \\ to\nour $& guests $1';
  const dir = createProject(t, { summary });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.deepEqual([pkg.name, pkg.description, pkg.type, pkg.private], ['appointments', summary, 'module', true]);
  assert.deepEqual([pkg.dependencies, pkg.devDependencies], [undefined, undefined]);
});

test('starter.json is complete and names only things that exist', () => {
  assert.equal(starter.id, path.basename(STARTER));
  assert.equal(starter.kind, 'web');
  const template = filesIn(TEMPLATE);
  for (const file of starter.entryFiles) assert.ok(template.includes(file), file);
  const example = filesIn(path.join(STARTER, 'example'));
  for (const { path: file, purpose } of starter.requiredFiles) {
    assert.ok(!template.includes(file) && example.includes(file) && purpose, `${file} is written by the project`);
  }
  assert.deepEqual(example.filter((file) => template.includes(file)), [], 'the example leaves the foundation alone');
  const lessons = filesIn(path.join(ROOT, 'knowledge', 'lessons')).map((file) => path.posix.basename(file, '.md'));
  assert.ok(starter.implementsLessons.length > 0);
  assert.deepEqual(starter.implementsLessons.filter((/** @type {string} */ id) => !lessons.includes(id)), []);
  const documented = fs.readFileSync(path.join(TEMPLATE, 'docs', 'FOUNDATION.md'), 'utf8');
  for (const id of starter.implementsLessons) assert.ok(documented.includes(`\`${id}\``), `${id} is explained`);
});

test('the conventions fit into every prompt and name only files that exist', () => {
  const lines = conventions.trimEnd().split('\n');
  assert.ok(lines.length <= 90, `${lines.length} lines`);
  assert.deepEqual(lines.filter((line) => line.length > 118), []);
  const exists = conventions.slice(conventions.indexOf('ALREADY THERE'), conventions.indexOf('They do:'));
  const named = (exists.match(/[\w./-]*[\w/]/g) ?? [])
    .filter((word) => /[./]/.test(word));
  assert.ok(named.length >= 8, String(named));
  for (const name of named) assert.ok(fs.existsSync(path.join(TEMPLATE, name)), name);
});

test('everything the conventions tell a project to call exists', async () => {
  const service = await import(pathToFileURL(path.join(TEMPLATE, 'lib', 'service.js')).href);
  const functions = ['createService', 'HttpError', 'validationError', 'reply', 'readFields', 'isUniqueViolation',
    'csvFile', 'escapeHtml'];
  for (const name of functions) {
    assert.ok(conventions.includes(name), `${name} is in the conventions`);
    assert.equal(typeof service[name], 'function', name);
  }
  const rules = new Set([...conventions.matchAll(/field\.(\w+)\(/g)].map((match) => match[1]));
  assert.deepEqual([...rules].sort(), Object.keys(service.field).sort());
});

test('the files of the starter pass the gates a build applies to every file', async (t) => {
  const dir = createProject(t);
  const files = filesIn(dir);
  const knownFiles = new Set(files);
  /** @type {string[]} */
  const problems = [];
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(dir, file));
    if (bytes.length > 200_000 || bytes.includes(0)) problems.push(`${file} is large or binary`);
    if (!isProjectFile(file)) problems.push(`${file} would be left out of downloads`);
    const text = bytes.toString('utf8');
    if (/^lib\//.test(file) && text.split('\n').length > 401) problems.push(`${file} has more than 400 lines`);
    const audit = auditSource(file, text, { zeroDependency: true, knownFiles, entryFiles: starter.entryFiles });
    problems.push(...audit.problems.map((problem) => `${file}: ${problem}`));
  }
  const checks = await Promise.all(files.filter((file) => file.endsWith('.js')).map((file) => checkSyntax(dir, file)));
  problems.push(...checks.filter((check) => !check.ok).map((check) => check.detail));
  problems.push(...scanSecrets(dir, files).map((hit) => `${hit.file}:${hit.line} looks like a ${hit.kind}`));
  assert.deepEqual(problems, []);
});
