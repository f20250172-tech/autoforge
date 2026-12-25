// @ts-check
/**
 * Mechanical gates: the checks that decide whether generated code is kept. Nothing here asks a model.
 * "Parse leniently, verify strictly" — these are the strict half. Running tests is in `test-run.js`.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { findFreePort, runCommand, startProcess, waitForPort } from '../core/proc.js';
import { resolveInside } from '../core/fsx.js';
import { isCancelled } from '../core/errors.js';
import { auditImports, findPlaceholders, relativeImports } from '../agent/protocol.js';
import { trimLog } from '../llm/text.js';
import { findSecrets } from '../../capabilities/secret-scan/detect.js';

export { parseTap, runNodeTests, runTestCommand } from './test-run.js';

/** @typedef {import('./test-run.js').TestRun} TestRun */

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
    // Browsers show half a page without complaint, so nothing else would notice that the rest is missing.
    if (/<!doctype\s+html|<html[\s>]/i.test(content) && !endsHtmlDocument(content)) {
      return { ok: false, detail: `${relPath} is cut off: a complete HTML document must end with </html>` };
    }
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

/** Whether only comments and white space follow the last `</html>`. @param {string} content */
function endsHtmlDocument(content) {
  const end = content.toLowerCase().lastIndexOf('</html>');
  return end !== -1 && content.slice(end + '</html>'.length).replace(/<!--[\s\S]*?-->/g, '').trim() === '';
}

/** Strings, template literals and comments; unterminated ones reach to the end so that scanning stays linear. */
const NOT_CODE = /"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*(?:`|$)|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const EXIT_CALL = /\bprocess\s*(?:\?\.|\.)\s*(?:exit|reallyExit|abort)\s*(?:\?\.\s*)?\(/;
const EXIT_IMPORT = /\bimport\s*(?:[\w$]+\s*,\s*)?\{[^}]{0,300}\b(?:exit|abort|reallyExit)\b[^}]{0,300}\}\s*from\s*['"](?:node:)?process['"]/;

/**
 * Line of the first call that ends the process. Everything but the entry file must return, throw or set
 * `process.exitCode`: an exit in a module also ends the tests that import it.
 * @param {string} source
 * @returns {number | null}
 */
export function findProcessExit(source) {
  const byImport = EXIT_IMPORT.exec(source);
  // Same length and lines as before, so that positions stay valid.
  const code = source.replace(NOT_CODE, (part) => part.replace(/[^\n]/g, ' '));
  const found = EXIT_CALL.exec(code) ?? byImport;
  return found ? source.slice(0, found.index).split('\n').length : null;
}

/**
 * Static audit of a source file: illegal imports, imports of files that do not exist, placeholders, and calls that
 * end the process outside the entry file.
 * @param {string} relPath project-relative POSIX path of the file
 * @param {string} content
 * @param {{ zeroDependency: boolean, knownFiles: Set<string>, allowImports?: string[], entryFiles?: string[] }} options
 *   `knownFiles`: project-relative POSIX paths that exist or are planned; `entryFiles`: files that are started
 *   directly and may end the process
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
    const exitLine = options.entryFiles?.includes(relPath) ? null : findProcessExit(content);
    if (exitLine !== null) {
      problems.push(`line ${exitLine} calls process.exit(): only the entry file may end the process; return, throw an Error or set process.exitCode instead`);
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

/** Larger files are data, and binary ones cannot hold a readable credential. */
const MAX_SECRET_SCAN_BYTES = 1024 * 1024;
/** Templates that show which settings exist; their values are examples. */
const EXAMPLE_FILE = /\.(?:example|sample|template|dist)(?:\.\w+)?$|(?:^|\/)(?:example|sample)\.env$/i;

/**
 * Look for hard-coded credentials with the detector of the bundled capability `secret-scan`.
 * @param {string} projectDir
 * @param {string[]} files project-relative POSIX paths
 * @returns {Array<{ file: string, line: number, kind: string, preview: string }>} `preview` is masked
 */
export function scanSecrets(projectDir, files) {
  /** @type {Array<{ file: string, line: number, kind: string, preview: string }>} */
  const findings = [];
  for (const file of files) {
    if (EXAMPLE_FILE.test(file)) continue;
    let data;
    try {
      const abs = resolveInside(projectDir, file);
      if (fs.statSync(abs).size > MAX_SECRET_SCAN_BYTES) continue;
      data = fs.readFileSync(abs);
    } catch (err) {
      if (err.code === 'ENOENT') continue; // removed since it was listed
      throw err;
    }
    // Windows tools write UTF-16, which is full of NUL bytes without being binary.
    const utf16 = data[0] === 0xff && data[1] === 0xfe;
    if (!utf16 && data.subarray(0, 8_000).includes(0)) continue;
    const text = data.toString(utf16 ? 'utf16le' : 'utf8');
    for (const { index, kind, preview } of findSecrets(text, file)) {
      findings.push({ file, line: text.slice(0, index).split('\n').length, kind, preview });
    }
  }
  return findings;
}

/**
 * Replace credentials in a text by their masked form, for files that quote what a person or a program wrote.
 * @param {string} text
 * @param {{ bareValues?: boolean }} [options] `bareValues`: also find `API_KEY=…` without quotes
 * @returns {string}
 */
export function redactSecrets(text, options = {}) {
  let out = '';
  let from = 0;
  for (const { index, kind, preview } of findSecrets(text, options.bareValues ? 'text.env' : 'text.md')) {
    if (index < from) continue;
    out += text.slice(from, index) + preview;
    from = index + secretLength(text.slice(index), kind, preview);
  }
  return out + text.slice(from);
}

/** @param {string} rest text from the start of the secret @param {string} kind @param {string} preview */
function secretLength(rest, kind, preview) {
  if (kind === 'private-key') {
    return /^-----BEGIN[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/.exec(rest)?.[0].length ?? rest.length;
  }
  if (kind === 'password-in-url') return rest.indexOf('@', rest.indexOf('://')) + 1;
  // The masked form says how long the original is: `sk-p•••• (51 characters)`.
  return Number(/\((\d+) characters\)$/.exec(preview)?.[1] ?? 0);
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
