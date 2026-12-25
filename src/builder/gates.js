// @ts-check
/**
 * Mechanical gates: the checks that decide whether generated code is kept. Nothing here asks a model.
 * "Parse leniently, verify strictly" — these are the strict half.
 *
 * The node:test traps handled here were verified by experiment (docs/research/coding-agent-techniques.md §7):
 * a glob that matches nothing exits 0, a file of skipped tests exits 0, a test file without any test() call is
 * reported as one passing test named after the file, and per-test timeouts are counted as "cancelled".
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { findFreePort, runCommand, startProcess, waitForPort } from '../core/proc.js';
import { resolveInside } from '../core/fsx.js';
import { isCancelled } from '../core/errors.js';
import { auditImports, findPlaceholders, relativeImports } from '../agent/protocol.js';
import { trimLog } from '../llm/text.js';

/**
 * @typedef {object} TapFailure
 * @property {string} name
 * @property {string} file project-relative POSIX path when it could be determined, else ''
 * @property {number | null} line
 * @property {string} error trimmed error block
 */

/**
 * @typedef {object} TapSummary
 * @property {number} tests
 * @property {number} pass
 * @property {number} fail
 * @property {number} cancelled
 * @property {number} skipped
 * @property {number} todo
 * @property {TapFailure[]} failures
 * @property {string[]} names names of all reported top-level tests
 */

/**
 * @typedef {object} TestRun
 * @property {boolean} ok every guard passed and nothing failed
 * @property {TapSummary} summary
 * @property {string[]} problems guard violations (vacuous passes, skips, timeouts, crashes)
 * @property {string} output trimmed output for prompts and reports
 * @property {number | null} exitCode
 * @property {boolean} timedOut
 * @property {number} durationMs
 */

const JS_EXT = new Set(['.js', '.mjs', '.cjs']);

/**
 * Syntax gate for one file, chosen by extension.
 * @param {string} projectDir
 * @param {string} relPath
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, detail: string }>}
 */
export async function checkSyntax(projectDir, relPath, options = {}) {
  const abs = resolveInside(projectDir, relPath);
  const ext = path.extname(relPath).toLowerCase();
  let content;
  try {
    content = fs.readFileSync(abs, 'utf8');
  } catch (err) {
    return { ok: false, detail: `cannot read ${relPath}: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (content.trim() === '') return { ok: false, detail: `${relPath} is empty` };
  if (JS_EXT.has(ext)) {
    const res = await runCommand({ cmd: process.execPath, args: ['--check', abs], cwd: projectDir, timeoutMs: 30_000, signal: options.signal });
    if (res.code === 0) return { ok: true, detail: '' };
    return { ok: false, detail: trimLog(res.output.split(abs).join(relPath), 1500) };
  }
  if (ext === '.json') {
    try {
      JSON.parse(content);
      return { ok: true, detail: '' };
    } catch (err) {
      return { ok: false, detail: `invalid JSON in ${relPath}: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  if (ext === '.html' || ext === '.htm') {
    if (!/<[a-z!][^>]*>/i.test(content)) return { ok: false, detail: `${relPath} contains no HTML tags` };
    return { ok: true, detail: '' };
  }
  if (ext === '.css') {
    const open = (content.match(/\{/g) ?? []).length;
    const close = (content.match(/\}/g) ?? []).length;
    if (open !== close) return { ok: false, detail: `${relPath}: unbalanced braces (${open} "{" vs ${close} "}")` };
    return { ok: true, detail: '' };
  }
  return { ok: true, detail: '' };
}

/**
 * Static audit of a source file: illegal imports, imports of files that do not exist, placeholders.
 * @param {string} relPath project-relative POSIX path of the file
 * @param {string} content
 * @param {{ zeroDependency: boolean, knownFiles: Set<string>, allowImports?: string[] }} options `knownFiles`:
 *   project-relative POSIX paths that exist or are planned
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function auditSource(relPath, content, options) {
  /** @type {string[]} */
  const problems = [];
  const ext = path.posix.extname(relPath).toLowerCase();
  if (JS_EXT.has(ext)) {
    if (options.zeroDependency) {
      const bad = auditImports(content, { allow: options.allowImports ?? [] });
      for (const spec of bad) {
        problems.push(
          `imports "${spec}", which is not allowed: use only Node.js built-ins with the "node:" prefix (e.g. "node:fs") and relative files`,
        );
      }
    }
    const dir = path.posix.dirname(relPath);
    for (const spec of relativeImports(content)) {
      const target = path.posix.normalize(path.posix.join(dir, spec));
      if (target.startsWith('..')) {
        problems.push(`imports "${spec}", which is outside the project`);
        continue;
      }
      const candidates = [target, `${target}.js`, `${target}.mjs`, `${target}/index.js`];
      if (!candidates.some((c) => options.knownFiles.has(c))) {
        problems.push(`imports "${spec}" (${target}), but no such file exists or is planned`);
      }
    }
  }
  for (const hit of findPlaceholders(content).slice(0, 5)) {
    problems.push(`line ${hit.line} looks like a placeholder instead of real code: ${hit.text}`);
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Static checks of a generated test file (node:test): it must really test something.
 * @param {string} content
 * @returns {string[]} problems, empty when acceptable
 */
export function testFileProblems(content) {
  /** @type {string[]} */
  const problems = [];
  const tests = (content.match(/\b(?:test|it)\s*\(/g) ?? []).length;
  if (tests === 0) problems.push('the file defines no test() or it() cases');
  const asserts = (content.match(/\bassert\b[\w.]*\s*\(|\bassert\.\w+/g) ?? []).length;
  if (asserts < Math.max(1, tests)) problems.push(`too few assertions (${asserts}) for ${tests} test case(s): every test must assert something`);
  if (/\.(skip|todo|only)\s*\(|\{\s*(skip|todo|only)\s*:/.test(content)) problems.push('tests must not use skip, todo or only');
  if (!/from\s+['"]node:test['"]/.test(content)) problems.push('tests must import from "node:test"');
  if (!/from\s+['"]node:assert(\/strict)?['"]/.test(content)) problems.push('tests must import from "node:assert/strict"');
  return problems;
}

/**
 * Import a module in a child process to prove that it loads and to read its real export names.
 * @param {string} projectDir
 * @param {string} relPath
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, exports: string[], detail: string }>}
 */
export async function importSmoke(projectDir, relPath, options = {}) {
  resolveInside(projectDir, relPath);
  const spec = `./${relPath.split(path.sep).join('/')}`;
  const script =
    `import(${JSON.stringify(spec)}).then((m) => { console.log('@@EXPORTS@@' + JSON.stringify(Object.keys(m))); process.exit(0); })` +
    `.catch((e) => { console.error((e && e.name || 'Error') + ' [' + (e && e.code || '-') + ']: ' + String(e && e.message || e).split('\\n')[0]); process.exit(1); });`;
  const res = await runCommand({
    cmd: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
    cwd: projectDir,
    timeoutMs: options.timeoutMs ?? 10_000,
    signal: options.signal,
  });
  if (res.timedOut) {
    return { ok: false, exports: [], detail: `importing ${relPath} did not finish: a module must not start servers, timers or other work when it is imported` };
  }
  const m = /@@EXPORTS@@(.*)/.exec(res.stdout);
  if (res.code === 0 && m) {
    /** @type {string[]} */
    let names = [];
    try {
      names = JSON.parse(m[1]);
    } catch {
      names = [];
    }
    return { ok: true, exports: names, detail: '' };
  }
  return { ok: false, exports: [], detail: trimLog(res.stderr || res.output, 1200) };
}

/**
 * Parse node:test TAP output.
 * @param {string} output
 * @param {string} [projectDir] used to turn absolute locations into project-relative paths
 * @returns {TapSummary}
 */
export function parseTap(output, projectDir) {
  const text = String(output).replace(/\r\n/g, '\n');
  /** @param {string} key */
  const count = (key) => {
    const m = new RegExp(`^# ${key} (\\d+)`, 'm').exec(text);
    return m ? Number(m[1]) : 0;
  };
  /** @type {TapFailure[]} */
  const failures = [];
  /** @type {string[]} */
  const names = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const top = /^(not ok|ok) \d+ - (.*)$/.exec(lines[i]);
    if (top) names.push(top[2].replace(/ # (SKIP|TODO).*$/i, '').trim());
    const m = /^(\s*)not ok \d+ - (.*)$/.exec(lines[i]);
    if (!m) continue;
    if (/# (TODO|SKIP)\b/i.test(m[2])) continue;
    const indent = m[1].length;
    /** @type {string[]} */
    const block = [];
    for (let k = i + 1; k < lines.length; k++) {
      const line = lines[k];
      if (/^\s*\.\.\.\s*$/.test(line)) break;
      if (/^\s*(not ok|ok) \d+ - /.test(line) && line.search(/\S/) <= indent) break;
      block.push(line);
    }
    const body = block.join('\n');
    // A parent "not ok" that only reports failing subtests carries no information of its own.
    if (/failureType:\s*'subtestsFailed'/.test(body)) continue;
    const loc = /location:\s*'([^']+?):(\d+):\d+'/.exec(body);
    let file = '';
    /** @type {number | null} */
    let line = null;
    if (loc) {
      file = loc[1].replace(/^file:\/\//, '');
      line = Number(loc[2]);
      if (projectDir) {
        const rel = path.relative(projectDir, file);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) file = rel.split(path.sep).join('/');
      }
    }
    const errMatch = /error:\s*(?:\|-\n)?([\s\S]*?)\n\s*(?:code|name|stack|expected|actual|operator|failureType):/.exec(body);
    const stackMatch = /stack:\s*\|-\n([\s\S]*)$/.exec(body);
    const firstFrame = stackMatch
      ? (stackMatch[1].split('\n').map((l) => l.trim()).find((l) => l && !l.includes('node:internal') && !l.includes('node:async_hooks')) ?? '')
      : '';
    const errorText = [errMatch ? errMatch[1].replace(/^\s{4,}/gm, '').trim() : body.trim().slice(0, 600), firstFrame ? `at ${firstFrame}` : '']
      .filter(Boolean)
      .join('\n');
    failures.push({ name: m[2].trim(), file, line, error: trimLog(errorText, 1500) });
  }
  return {
    tests: count('tests'),
    pass: count('pass'),
    fail: count('fail'),
    cancelled: count('cancelled'),
    skipped: count('skipped'),
    todo: count('todo'),
    failures,
    names,
  };
}

/**
 * Run node:test files and apply the vacuous-pass guards.
 * @param {string} projectDir
 * @param {string[]} files project-relative test files (explicit list; never a directory)
 * @param {{ timeoutMs?: number, testTimeoutMs?: number, signal?: AbortSignal, env?: Record<string, string> }} [options]
 * @returns {Promise<TestRun>}
 */
export async function runNodeTests(projectDir, files, options = {}) {
  /** @type {TapSummary} */
  const empty = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, failures: [], names: [] };
  if (files.length === 0) {
    return { ok: false, summary: empty, problems: ['there are no test files to run'], output: '', exitCode: null, timedOut: false, durationMs: 0 };
  }
  for (const f of files) resolveInside(projectDir, f);
  const res = await runCommand({
    cmd: process.execPath,
    args: [
      '--disable-warning=ExperimentalWarning',
      '--test',
      '--test-reporter=tap',
      `--test-timeout=${options.testTimeoutMs ?? 20_000}`,
      '--test-concurrency=1',
      ...files,
    ],
    cwd: projectDir,
    timeoutMs: options.timeoutMs ?? 180_000,
    maxOutputBytes: 400_000,
    env: options.env,
    signal: options.signal,
  });
  const summary = parseTap(res.output, projectDir);
  /** @type {string[]} */
  const problems = [];
  if (res.spawnFailed) problems.push('the test runner could not be started');
  if (res.timedOut) problems.push('the test run did not finish in time (a test or an open server/timer keeps the process alive)');
  if (summary.tests === 0) problems.push('no tests were executed');
  if (summary.fail > 0) problems.push(`${summary.fail} test(s) failed`);
  if (summary.cancelled > 0) problems.push(`${summary.cancelled} test(s) timed out or were cancelled`);
  if (summary.skipped > 0) problems.push(`${summary.skipped} test(s) were skipped`);
  if (summary.todo > 0) problems.push(`${summary.todo} test(s) are marked todo`);
  const fileNames = new Set(files.map((f) => f.split(path.sep).join('/')));
  for (const name of summary.names) {
    if (fileNames.has(name) || [...fileNames].some((f) => name.endsWith(f))) {
      // A "test" named after its file means the file ran without defining tests, or crashed while loading.
      if (!summary.failures.some((f) => f.name === name)) problems.push(`${name} defines no tests`);
    }
  }
  if (res.code !== 0 && problems.length === 0) problems.push(`the test runner exited with code ${res.code}`);
  return {
    ok: problems.length === 0,
    summary,
    problems,
    output: trimLog(res.output, 5000),
    exitCode: res.code,
    timedOut: res.timedOut,
    durationMs: res.durationMs,
  };
}

/**
 * One HTTP GET against a local server.
 * @param {string} url
 * @param {{ expectStatus?: number, expectText?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, status: number, detail: string }>}
 */
export function httpProbe(url, options = {}) {
  const expectStatus = options.expectStatus ?? 200;
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: options.timeoutMs ?? 8000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (body.length < 500_000) body += c;
      });
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        if (status !== expectStatus) {
          resolve({ ok: false, status, detail: `GET ${new URL(url).pathname} answered ${status}, expected ${expectStatus}` });
        } else if (options.expectText && !body.toLowerCase().includes(options.expectText.toLowerCase())) {
          resolve({ ok: false, status, detail: `GET ${new URL(url).pathname} does not contain "${options.expectText}"` });
        } else resolve({ ok: true, status, detail: '' });
      });
      res.on('error', (err) => resolve({ ok: false, status: 0, detail: err.message }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (err) => resolve({ ok: false, status: 0, detail: `GET ${new URL(url).pathname} failed: ${err.message}` }));
  });
}

/**
 * Start a server project on a free port, wait until it listens, run HTTP probes, stop it.
 * @param {string} projectDir
 * @param {{ cmd: string, args: string[], env?: Record<string, string>, portEnv: string,
 *   probes: Array<{ path: string, expectStatus?: number, expectText?: string }>, startTimeoutMs?: number, signal?: AbortSignal }} spec
 * @returns {Promise<{ ok: boolean, detail: string, output: string, port: number }>}
 */
export async function smokeServer(projectDir, spec) {
  const port = await findFreePort();
  const proc = startProcess({
    cmd: spec.cmd,
    args: spec.args,
    cwd: projectDir,
    env: { ...(spec.env ?? {}), [spec.portEnv]: String(port), HOST: '127.0.0.1', NODE_ENV: 'test' },
  });
  try {
    const exitedEarly = proc.exited.then(() => 'exited');
    const listening = waitForPort(port, { timeoutMs: spec.startTimeoutMs ?? 20_000, signal: spec.signal }).then(
      () => 'listening',
      (err) => {
        if (isCancelled(err)) throw err;
        return 'timeout';
      },
    );
    const state = await Promise.race([exitedEarly, listening]);
    if (state !== 'listening') {
      const why = state === 'exited' ? 'the server process exited before it started listening' : `nothing listened on the port given in ${spec.portEnv} within the time limit`;
      return { ok: false, detail: why, output: trimLog(proc.recentOutput(), 3000), port };
    }
    /** @type {string[]} */
    const failures = [];
    for (const probe of spec.probes) {
      const res = await httpProbe(`http://127.0.0.1:${port}${probe.path.startsWith('/') ? probe.path : `/${probe.path}`}`, probe);
      if (!res.ok) failures.push(res.detail);
    }
    return { ok: failures.length === 0, detail: failures.join('; '), output: trimLog(proc.recentOutput(), 3000), port };
  } finally {
    await proc.stop();
  }
}
