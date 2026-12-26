// @ts-check
/**
 * Mechanical gates: the checks that decide whether generated code is kept. Nothing here asks a model.
 * "Parse leniently, verify strictly" — these are the strict half. Running tests is in `test-run.js`.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { findFreePort, runCommand, startProcess, waitForPort } from '../core/proc.js';
import { removeDir, resolveInside } from '../core/fsx.js';
import { isCancelled } from '../core/errors.js';
import { auditImports, findPlaceholders, relativeImports } from '../agent/protocol.js';
import { trimLog } from '../llm/text.js';
import { codeOnly, lineAt } from './js-text.js';

export { maskedSecrets, readRequestSecrets, redactSecrets, requestSecrets, scanSecrets } from './secrets.js';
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
    const twice = repeatedDocumentPart(content);
    if (twice) return { ok: false, detail: `${relPath} contains ${twice} more than once: the page was written into the file twice` };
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

/** Parts of a page that hold text of their own: a script may well write another document. */
const OWN_TEXT = /<!--[\s\S]*?-->|<(script|style|textarea|template|title|noscript)\b[\s\S]*?<\/\1\s*>|\ssrcdoc\s*=\s*(?:"[^"]*"|'[^']*')/gi;

/** @param {string} content @returns {string | null} what only a page that was pasted together has twice */
function repeatedDocumentPart(content) {
  const page = content.replace(OWN_TEXT, '');
  if ((page.match(/<!doctype\b/gi) ?? []).length > 1) return '<!doctype>';
  return (page.match(/<html[\s>]/gi) ?? []).length > 1 ? '<html>' : null;
}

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
  const found = EXIT_CALL.exec(codeOnly(source)) ?? byImport;
  return found ? lineAt(source, found.index) : null;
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

/** Longer files are asked for again once, because models lose track in them. */
const LONG_FILE_LINES = 420;
const TEST_CALL = /(?:^|[^\w$.])(?:test|it)\s*(?:\.\s*(?:only|skip|todo)\s*)?\(/g;
const SKIPPED = /(?:^|[^\w$.])(?:test|it|describe|suite)\s*\.\s*(?:skip|todo|only)\s*\(|(?:^|[^\w$.])(?:test|it|describe|suite)\s*\([^(){}]*\{\s*(?:skip|todo|only)\s*:|\bt\.(?:skip|todo)\s*\(/;

/**
 * Advice about a file that has just been written. It is read from the text by simple rules, which honest code can
 * break, so it is a reason to ask once more and never a reason to call a project unacceptable: whether tests ran,
 * were skipped or checked nothing is decided by running them.
 * @param {string} kind kind of the planned file
 * @param {string} content
 * @returns {string[]}
 */
export function fileAdvice(kind, content) {
  /** @type {string[]} */
  const advice = [];
  const lines = content.split('\n').length;
  if (lines > LONG_FILE_LINES) advice.push(`the file has ${lines} lines; keep it under 300 by moving logic into the other planned files or simplifying`);
  return kind === 'test' ? [...advice, ...testFileAdvice(content)] : advice;
}

/** A generated test file (node:test) should really test something. @param {string} content @returns {string[]} */
function testFileAdvice(content) {
  /** @type {string[]} */
  const advice = [];
  const code = codeOnly(content);
  // `x.test(…)` is no test case: it is mostly `/regex/.test(value)`.
  const tests = (code.match(TEST_CALL) ?? []).length + (content.match(/\bt\.test\s*\(\s*["'`]/g) ?? []).length;
  if (tests === 0) advice.push('the file defines no test() or it() cases');
  const named = [...content.matchAll(/import\s*(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]node:assert(?:\/strict)?['"]/g)]
    .flatMap((m) => m[1].split(',').map((name) => name.trim().split(/\s+as\s+/).at(-1) ?? '')).filter(Boolean);
  const calls = new RegExp(`(?<![\\w$])(?:${['assert', ...named].map((n) => n.replace(/\$/g, '\\$&')).join('|')})(?:\\s*\\.\\s*\\w+)*\\s*\\(`, 'g');
  // A test of pages checks by waiting for what a person must see: the page helper fails the test when it does not
  // come. Such waits count like assertions, but only when somebody waits for them and the file uses the helper.
  const waits = /from\s+['"][^'"]*browser-testing\.js['"]/.test(content)
    ? [...code.matchAll(/\.\s*waitFor(?:Text|TextGone|Visible|Hidden)\s*\(/g)]
      .filter((match) => /(?<![\w$.])(?:await|return)(?![\w$])|=>/.test(/[^;{}]*$/.exec(code.slice(0, match.index))?.[0] ?? '')).length
    : 0;
  const asserts = (code.match(calls) ?? []).length + waits;
  if (asserts < tests) advice.push(`too few assertions (${asserts}) for ${tests} test case(s): every test must assert something`);
  if (SKIPPED.test(code)) advice.push('tests must not use skip, todo or only');
  if (!/from\s+['"]node:test['"]/.test(content)) advice.push('tests must import from "node:test"');
  if (!/from\s+['"]node:assert(\/strict)?['"]/.test(content)) advice.push('tests must import from "node:assert/strict"');
  return advice;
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
 * Start a server project on a free port, wait until it listens, run HTTP probes, stop it. Its data goes into a folder
 * that is removed afterwards (`DATA_DIR`, unless `env` names one): a database left behind by an earlier version of the
 * project would make the next version fail, or be handed over as if it were the owner's.
 * @param {string} projectDir
 * @param {{ cmd: string, args: string[], env?: Record<string, string>, portEnv: string,
 *   probes: Array<{ path: string, expectStatus?: number, expectText?: string }>, startTimeoutMs?: number, signal?: AbortSignal }} spec
 * @returns {Promise<{ ok: boolean, detail: string, output: string, port: number }>}
 */
export async function smokeServer(projectDir, spec) {
  const port = await findFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-smoke-'));
  /** @type {ReturnType<typeof startProcess> | undefined} */
  let started;
  try {
    const proc = started = startProcess({
      cmd: spec.cmd,
      args: spec.args,
      cwd: projectDir,
      env: { DATA_DIR: dataDir, ...(spec.env ?? {}), [spec.portEnv]: String(port), HOST: '127.0.0.1', NODE_ENV: 'test' },
    });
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
    await started?.stop();
    await removeDir(dataDir);
  }
}
