// @ts-check
/**
 * Running node:test files of a built project, and deciding whether the result proves anything.
 *
 * An exit code of 0 is not enough. These traps were verified by experiment (see also
 * docs/research/coding-agent-techniques.md §7): a glob that matches nothing exits 0, a file of skipped tests exits 0,
 * a file without any test() call is reported as one passing test named after the file, per-test timeouts are counted
 * as "cancelled" (and `--test-timeout` limits a whole file, see `test-reporter.js`), and `process.exit(0)` in the tested code drops the remaining tests while the run looks like a pass.
 *
 * Whether tests check anything is not guessed here. A file without a visible assertion, or one that hides a failed
 * assertion, gets a note; `tests-notice.js` measures whether the tests notice broken code.
 *
 * The report is written to a file outside the project and only that file is read, so nothing the project prints can
 * change the result.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { removeDir, resolveInside } from '../core/fsx.js';
import { runCommand } from '../core/proc.js';
import { relativeImports } from '../agent/protocol.js';
import { trimLog } from '../llm/text.js';
import { NO_BROWSER_REASON, browserEnv } from './browser.js';
import { codeOnly } from './js-text.js';

/**
 * @typedef {object} TapFailure
 * @property {string} name
 * @property {string} file project-relative POSIX path when it could be determined, else ''
 * @property {number | null} line
 * @property {string} error trimmed error block
 * @property {string} [message] the complete message, when `error` is only a part of it
 * @property {boolean} [timedOut] the test was stopped at the limit for a single test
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
 * @property {string[]} passed those of them that ran and passed
 * @property {string[]} skippedNames those that were skipped
 */

/**
 * @typedef {object} TestRun
 * @property {boolean} ok every guard passed and nothing failed
 * @property {TapSummary} summary
 * @property {string[]} problems guard violations (vacuous passes, skips, timeouts, crashes)
 * @property {string} output trimmed output for prompts and reports
 * @property {number | null} exitCode
 * @property {boolean} timedOut
 * @property {boolean} spawnFailed
 * @property {number} durationMs
 * @property {Array<{ file: string, problem: string }>} atFault test files that are themselves at fault: they check
 *   define no tests, or some of their tests are skipped or marked todo
 * @property {string[]} notes about test files that may check less than they seem to; they decide nothing
 * @property {number} longestMs the longest time without a test starting or ending: about the longest single test
 * @property {number} pagesNotTried tests that were skipped because the builder found no browser; always 0 when it
 *   found one or did not look
 */

/**
 * @typedef {object} TestOptions
 * @property {number} [timeoutMs] for the whole run
 * @property {number} [testTimeoutMs] for a single test, only when the files run one after another
 * @property {AbortSignal} [signal]
 * @property {Record<string, string>} [env]
 * @property {string | null} [browser] what the builder itself found (`findProjectBrowser`). A program: the tests get
 *   exactly this one. null: there is none, so tests that are skipped for exactly that reason are accepted and counted.
 *   Absent: nothing is accepted
 * @property {string[]} [mustAssert] project-relative test files for which it is a failure, and not only a note, when no
 *   assertion was seen while their tests ran, and no page was waited for
 */

/** What a single test may take. A file has no limit of its own: many short tests may well add up. */
const TEST_LIMIT_MS = 20_000;

/** Longer lines of a report are cut: they are printed data, never results. */
const MAX_LINE = 20_000;
/** How many of the last comment lines (what the tests print, and the totals) are kept. */
const MAX_COMMENTS = 300;
/** Options of a test command that would keep the report or the guard from working. Their value may be a second argument. */
const REPLACED_OPTION = /^--(?:test-reporter|test-reporter-destination|(?:experimental-)?test-isolation)(=|$)/;

/**
 * Parse the report of a test run (TAP as node:test writes it).
 * @param {string} output
 * @param {string} [projectDir] used to turn absolute locations into project-relative paths
 * @returns {TapSummary}
 */
export function parseTap(output, projectDir) {
  const text = String(output).replace(/\r\n/g, '\n');
  // The totals are the last thing the runner writes. Whatever the tests print also appears as "# ..." comments, but
  // before them, so the last line of each kind is the real one.
  /** @param {string} key */
  const count = (key) => {
    const found = [...text.matchAll(new RegExp(`^# ${key} (\\d+)$`, 'gm'))].at(-1);
    return found ? Number(found[1]) : 0;
  };
  /** @type {TapFailure[]} */
  const failures = [];
  /** @type {string[]} */
  const names = [];
  /** @type {string[]} */
  const passed = [];
  /** @type {string[]} */
  const skippedNames = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const top = /^(not ok|ok) \d+ - (.*)$/.exec(lines[i]);
    if (top) {
      const name = top[2].replace(/ # (SKIP|TODO).*$/i, '').trim();
      names.push(name);
      if (/ # SKIP\b/i.test(top[2])) skippedNames.push(name);
      else if (top[1] === 'ok' && !/ # TODO\b/i.test(top[2])) passed.push(name);
    }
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
    i += block.length; // an error message may itself look like a result line
    const body = block.join('\n');
    // A parent "not ok" that only reports failing subtests carries no information of its own.
    if (/failureType:\s*'subtestsFailed'/.test(body)) continue;
    const loc = /location:\s*'([^']+?):(\d+):\d+'/.exec(body);
    let file = '';
    /** @type {number | null} */
    let line = null;
    if (loc) {
      // The path is written like a string literal, so backslashes of Windows paths are doubled.
      file = loc[1].replace(/^file:\/\//, '').replace(/\\\\/g, '\\');
      line = Number(loc[2]);
      if (projectDir) file = relativeTo(projectDir, file) ?? file;
    }
    const errMatch = /error:\s*(?:\|-\n)?([\s\S]*?)\n\s*(?:code|name|stack|expected|actual|operator|failureType):/.exec(body);
    const stackMatch = /stack:\s*\|-\n([\s\S]*)$/.exec(body);
    const firstFrame = stackMatch
      ? (stackMatch[1].split('\n').map((l) => l.trim()).find((l) => l && !l.includes('node:internal') && !l.includes('node:async_hooks')) ?? '')
      : '';
    const message = errMatch ? errMatch[1].replace(/^\s{4,}/gm, '').trim() : '';
    const errorText = [errMatch ? message : body.trim().slice(0, 600), firstFrame ? `at ${firstFrame}` : ''].filter(Boolean).join('\n');
    const error = trimLog(errorText, 1500);
    failures.push({ name: m[2].trim(), file, line, error, ...(error.includes(message) ? {} : { message }) });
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
    passed,
    skippedNames,
  };
}

const NO_BROWSER_SKIP = new RegExp(`^\\s*(?:not )?ok \\d+ - (.*) # SKIP ${NO_BROWSER_REASON}$`);

/**
 * Tests that were skipped for exactly the reason that the browser driver of the starter gives. What a test prints
 * begins with "#" in the report, and a "#" in its name is written as "\\#", so neither looks like this.
 * @param {string} report
 * @returns {string[]} their names
 */
function skippedForBrowser(report) {
  return report.replace(/\r\n/g, '\n').split('\n').flatMap((line) => {
    const name = NO_BROWSER_SKIP.exec(line)?.[1];
    return name === undefined ? [] : [name.replace(/\\([\\#])/g, '$1')];
  });
}

/** @param {string} dir @param {string} file absolute @returns {string | null} POSIX path inside `dir`, else null */
function relativeTo(dir, file) {
  const rel = path.relative(dir, file);
  return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
}

/**
 * Read a report of any size: results are always kept, of the comments (which hold everything the tests print) only
 * the last ones, which include the totals.
 * @param {string} file
 * @returns {Promise<string>} '' when no report was written
 */
export async function readReport(file) {
  /** @type {Array<{ text: string, comment: boolean }>} */
  let kept = [];
  let comments = 0;
  const dropOldComments = () => {
    let surplus = comments - MAX_COMMENTS;
    if (surplus <= 0) return;
    kept = kept.filter((line) => !line.comment || surplus-- <= 0);
    comments = MAX_COMMENTS;
  };
  /** @param {string} text */
  const add = (text) => {
    const comment = /^\s*#/.test(text);
    kept.push({ text, comment });
    if (comment && ++comments > 10 * MAX_COMMENTS) dropOldComments();
  };
  let rest = '';
  const decoder = new StringDecoder('utf8');
  try {
    for await (const chunk of fs.createReadStream(file)) {
      const parts = decoder.write(chunk).split('\n');
      for (const [i, part] of parts.entries()) {
        if (rest.length < MAX_LINE) rest += part.slice(0, MAX_LINE - rest.length);
        if (i === parts.length - 1) break;
        add(rest);
        rest = '';
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (rest !== '') add(rest);
  dropOldComments();
  return kept.map((line) => line.text).join('\n');
}

/** @param {string[]} args @returns {string[]} without the options that this module sets itself */
function withoutReplacedOptions(args) {
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const match = REPLACED_OPTION.exec(args[i]);
    if (!match) out.push(args[i]);
    else if (match[1] === '') i++;
  }
  return out;
}

/**
 * What the guard noted about the test processes.
 * @param {string} notesDir @param {string} projectDir
 * @returns {Promise<{ finished: Set<string>, unfinished: string[], silent: string[], hiding: string[], problems: string[] }>}
 *   project-relative test files: `finished` ran to their end, `unfinished` were stopped or ended too early, `silent`
 *   finished without an assertion that could be seen, and in `hiding` an assertion failed
 */
async function readNotes(notesDir, projectDir) {
  const names = await fsp.readdir(notesDir);
  const finished = new Set();
  /** @type {string[]} */
  const unfinished = [];
  /** @type {string[]} */
  const silent = [];
  /** @type {string[]} */
  const hiding = [];
  /** @type {string[]} */
  const problems = [];
  for (const name of names.filter((n) => n.endsWith('.started')).sort()) {
    const id = name.slice(0, -'.started'.length);
    const { file } = JSON.parse(await fsp.readFile(path.join(notesDir, name), 'utf8'));
    const shown = relativeTo(projectDir, file) ?? file;
    if (names.includes(`${id}.exit`)) {
      const { where } = JSON.parse(await fsp.readFile(path.join(notesDir, `${id}.exit`), 'utf8'));
      const caller = String(where).split(projectDir + path.sep).join('');
      problems.push(`${shown}: process.exit() was called while the tests were running (${caller}); nothing may end the test process`);
    } else if (names.includes(`${id}.finished`)) {
      finished.add(shown);
      const { assertions, failed } = JSON.parse((await fsp.readFile(path.join(notesDir, `${id}.finished`), 'utf8')) || '{}');
      if (assertions === 0) silent.push(shown);
      if (failed > 0) hiding.push(shown);
    } else {
      unfinished.push(shown);
    }
  }
  return { finished, unfinished, silent, hiding, problems };
}

/** Assertions that the guard cannot count: plain calls, `new Assert()`, snapshots, and checks written by hand. */
const UNSEEN_CHECK = /\bAssert\s*\(|\bsnapshot\s*\(|\bfileSnapshot\s*\(|(?<![\w$.])throw\b|\bPromise\.reject\s*\(|\bdone\s*\(/;
/** Checks may run in a process or thread of their own; `execFileSync` throws when the program fails. */
const RUNS_ELSEWHERE = /(?<![\w$.])(?:new\s+Worker|fork|exec)\s*\(|\b(?:execSync|execFile(?:Sync)?|promisify)\s*\(/;

/**
 * Whether a test file may check something that the guard could not count. Reads the file and the modules it imports;
 * when in doubt the answer is yes, so that the report does not cast doubt on an honest test.
 * @param {string} projectDir @param {string} testFile project-relative
 * @returns {boolean}
 */
function mayAssertUnseen(projectDir, testFile) {
  const testDir = path.posix.dirname(testFile);
  const seen = new Set();
  const queue = [testFile];
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.pop());
    if (seen.has(file)) continue;
    seen.add(file);
    let source;
    try {
      source = fs.readFileSync(resolveInside(projectDir, file), 'utf8');
    } catch {
      if (file === testFile) return true;
      continue; // imported without its ending, or generated while the tests ran
    }
    const code = codeOnly(source);
    // Names that stand for the assert function itself: `import assert from`, `import * as`, `{ ok }`, `{ strict as a }`.
    const names = [...source.matchAll(/import\s+([^;'"]*?)\s+from\s*['"](?:node:)?assert(?:\/strict)?['"]/g)].flatMap((m) => m[1]
      .split(/[{},]/).map((part) => part.trim()).filter((part) => /^(?:[\w$]+|(?:\*|ok|strict|default)\s+as\s+[\w$]+)$/.test(part))
      .map((part) => part.split(/\s+/).at(-1) ?? ''))
      .concat([...source.matchAll(/([\w$]+)\s*=\s*require\(\s*['"](?:node:)?assert(?:\/strict)?['"]\s*\)/g)].map((m) => m[1]));
    for (const name of names) {
      // Functions such as `equal` are counted under every name; a direct call of `assert`, `strict` or `ok` is not.
      if (COUNTED_BY_NAME.test(name)) continue;
      if (new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$&')}\\s*(?:\\.\\s*strict\\s*)?\\(`).test(code)) return true;
    }
    // Program code throws and starts processes for its own reasons; only in the tests that is a way to check.
    const isTestCode = file === testFile || path.posix.dirname(file).startsWith(testDir) || names.length > 0;
    if (isTestCode && (UNSEEN_CHECK.test(code) || RUNS_ELSEWHERE.test(code))) return true;
    for (const spec of relativeImports(source)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  }
  return false;
}

/** Whether a test file opens pages. @param {string} projectDir @param {string} testFile project-relative */
function usesDriver(projectDir, testFile) {
  try {
    return relativeImports(fs.readFileSync(resolveInside(projectDir, testFile), 'utf8')).some((spec) => /(?:^|\/)browser-testing\.js$/.test(spec));
  } catch {
    return false;
  }
}

/**
 * Whether a test of pages waits for something that a person must see. The driver fails the test when it does not come,
 * so such a test checks something without calling an assertion: free models write nearly every second page test so.
 * @param {string} projectDir @param {string} testFile project-relative
 */
function waitsForPages(projectDir, testFile) {
  if (!usesDriver(projectDir, testFile)) return false;
  return /\.\s*waitFor(?:Text|TextGone|Visible|Hidden)\s*\(/.test(codeOnly(fs.readFileSync(resolveInside(projectDir, testFile), 'utf8')));
}

/** Functions of node:assert that the guard counts when they are imported by name. */
const COUNTED_BY_NAME = /^(?:(?:not)?(?:[eE]qual|[dD]eep(?:Strict)?Equal|[sS]trictEqual)|(?:does)?(?:not)?(?:[mM]atch|[rR]ejects?|[tT]hrows?)|fail|ifError|partialDeepStrictEqual)$/;

/**
 * @param {string} file written by `test-reporter.js`
 * @returns {Promise<import('./test-reporter.js').Registry>}
 */
async function readRegistry(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    return { lost: [], skipped: [], overdue: [], longestMs: 0 }; // the run was stopped before the report was complete
  }
}

const seconds = (/** @type {number} */ ms) => `${Number((ms / 1000).toFixed(1))} seconds`;
const WHY_SLOW = 'It waits for something that never comes, leaves a server or a timer open, or takes too long: shorten its waiting times.';

/**
 * Run a `node … --test …` command under guard and judge the result: at least one test ran and passed, none failed,
 * was cancelled, skipped or marked todo, every registered test was reported, and every test file ran to its end.
 * @param {string} projectDir
 * @param {string[]} args arguments for node, including `--test`
 * @param {TestOptions} [options]
 * @returns {Promise<TestRun & { finished: Set<string> }>} `finished`: test files that ran to their end
 */
export async function runTestCommand(projectDir, args, options = {}) {
  const realDir = await fsp.realpath(projectDir);
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-test-'));
  try {
    const report = path.join(work, 'report.tap');
    const registryFile = path.join(work, 'registry.json');
    const notesDir = path.join(work, 'notes');
    await fsp.mkdir(notesDir);
    const guard = new URL('./test-guard.js', import.meta.url);
    guard.searchParams.set('notes', notesDir);
    const reporter = new URL('./test-reporter.js', import.meta.url);
    reporter.searchParams.set('notes', notesDir);
    reporter.searchParams.set('limit', String(options.testTimeoutMs ?? 0));
    const timeoutMs = options.timeoutMs ?? 180_000;
    const res = await runCommand({
      cmd: process.execPath,
      args: [
        `--import=${guard.href}`, '--test-reporter=tap', `--test-reporter-destination=${report}`,
        `--test-reporter=${reporter.href}`, `--test-reporter-destination=${registryFile}`,
        ...withoutReplacedOptions(args),
      ],
      cwd: projectDir,
      timeoutMs,
      maxOutputBytes: 200_000,
      env: { ...options.env, ...browserEnv(options.browser) },
      signal: options.signal,
    });
    const text = await readReport(report);
    const summary = parseTap(text, realDir);
    const notes = await readNotes(notesDir, realDir);
    const registry = await readRegistry(registryFile);
    const shown = (/** @type {string} */ file) => relativeTo(realDir, file) ?? file;
    const overdue = registry.overdue.map(({ file, name }) => ({ file: shown(file), name }));
    for (const { file, name } of overdue) {
      const isFile = file === name.replaceAll('\\', '/');
      const what = isFile ? 'the file did not end' : 'the test did not end';
      // In the place of the entry that only says that the process of the file is gone.
      summary.failures = summary.failures.filter((f) => f.name.replaceAll('\\', '/') !== file);
      summary.failures.push({
        name: isFile ? `${file} does not end` : name, file, line: null, timedOut: true,
        error: `${what} within the limit of ${seconds(options.testTimeoutMs ?? 0)} for a single test, so ${file} was stopped. ${WHY_SLOW}`,
      });
    }
    // A model can write this reason into its own test. Only where the builder has looked and found no browser is it true.
    const pages = options.browser === null ? skippedForBrowser(text) : [];
    /** @type {TestRun['atFault']} */
    const atFault = [];
    /** @type {string[]} */
    const problems = [];
    if (res.spawnFailed) problems.push('the test runner could not be started');
    if (res.timedOut) {
      problems.push(`the test run did not finish within its limit of ${seconds(timeoutMs)} (a test or an open server/timer keeps the process alive)`);
      for (const file of notes.unfinished.filter((name) => !summary.failures.some((f) => f.file === name))) atFault.push({ file, problem: `it did not end within the limit of ${seconds(timeoutMs)} for the whole run. ${WHY_SLOW}` });
    }
    if (summary.tests === 0) problems.push('no tests were executed');
    else if (summary.pass === 0 && pages.length < summary.tests) problems.push('no test passed');
    if (summary.fail > overdue.length) problems.push(`${summary.fail - overdue.length} test(s) failed`);
    if (overdue.length > 0) problems.push(`${overdue.length} test(s) did not end within the limit of ${seconds(options.testTimeoutMs ?? 0)} for a single test`);
    if (summary.cancelled > 0) problems.push(`${summary.cancelled} test(s) timed out or were cancelled`);
    if (summary.skipped > pages.length) problems.push(`${summary.skipped - pages.length} test(s) were skipped`);
    if (summary.todo > 0) problems.push(`${summary.todo} test(s) are marked todo`);
    if (!res.timedOut) {
      problems.push(...notes.problems, ...notes.unfinished.filter((file) => !overdue.some((test) => test.file === file))
        .map((file) => `${file}: the test process ended before all of its tests had finished`));
    }
    const lost = registry.lost.filter(({ file, name }) => shown(file) !== name.replaceAll('\\', '/')); // the entry of a whole file
    if (lost.length > 0 && problems.length === 0) {
      problems.push(`${lost.length} registered test(s) never ran to their end: ${lost.slice(0, 5).map((t) => t.name).join(', ')}`);
    }
    const open = [...pages];
    for (const { file, name } of registry.skipped) {
      const at = open.indexOf(name);
      if (at === -1) atFault.push({ file: shown(file), problem: `"${name}" is skipped or marked todo` });
      else open.splice(at, 1);
    }
    for (const name of summary.names) {
      // A "test" named after its file means the file ran without defining tests, or crashed while loading.
      const file = relativeTo(realDir, path.resolve(realDir, name));
      if (file !== null && notes.finished.has(file) && !summary.failures.some((f) => f.name === name)) {
        problems.push(`${file} defines no tests`);
        atFault.push({ file, problem: 'it defines no tests' });
      }
    }
    // A file whose tests were skipped for want of a browser had no chance to assert anything.
    const mustAssert = new Set((options.mustAssert ?? []).map((file) => path.posix.normalize(file.split(path.sep).join('/'))));
    const silent = notes.silent.filter((name) => !(pages.length > 0 && usesDriver(realDir, name)) && !mayAssertUnseen(realDir, name)
      && !(mustAssert.has(name) && waitsForPages(realDir, name)));
    for (const file of silent.filter((name) => mustAssert.has(name))) {
      problems.push(`${file}: no assertion was seen while its tests ran`);
      atFault.push({ file, problem: 'no assertion was seen while its tests ran, so they check nothing' });
    }
    const remarks = [
      ...silent.filter((name) => !mustAssert.has(name)).map((file) => `${file}: no assertion was seen while its tests ran.`),
      ...notes.hiding.filter((name) => !summary.failures.some((f) => f.file === name))
        .map((file) => `${file}: an assertion failed, but the test caught the error and passed.`),
    ];
    if (res.code !== 0 && problems.length === 0) problems.push(`the test runner exited with code ${res.code}`);
    return {
      ok: problems.length === 0,
      summary,
      problems,
      output: trimLog([text, res.output].filter((part) => part.trim() !== '').join('\n'), 5000),
      exitCode: res.code,
      timedOut: res.timedOut,
      spawnFailed: res.spawnFailed === true,
      durationMs: res.durationMs,
      finished: notes.finished,
      atFault,
      notes: remarks,
      longestMs: registry.longestMs,
      pagesNotTried: pages.length,
    };
  } finally {
    await removeDir(work);
  }
}

/**
 * Run node:test files and apply the guards against passes that prove nothing.
 * @param {string} projectDir
 * @param {string[]} files project-relative test files (explicit list; never a directory)
 * @param {TestOptions} [options] `testTimeoutMs`: default 20 seconds; a file may take as long as the whole run
 * @returns {Promise<TestRun>}
 */
export async function runNodeTests(projectDir, files, options = {}) {
  if (files.length === 0) {
    /** @type {TapSummary} */
    const summary = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, failures: [], names: [], passed: [], skippedNames: [] };
    const problems = ['there are no test files to run'];
    return { ok: false, summary, problems, output: '', exitCode: null, timedOut: false, spawnFailed: false, durationMs: 0, atFault: [], notes: [], longestMs: 0, pagesNotTried: 0 };
  }
  for (const f of files) resolveInside(projectDir, f);
  const { finished, ...run } = await runTestCommand(
    projectDir,
    ['--disable-warning=ExperimentalWarning', '--test', '--test-concurrency=1', ...files],
    { ...options, testTimeoutMs: options.testTimeoutMs ?? TEST_LIMIT_MS },
  );
  if (run.ok) {
    const missing = files.map((f) => f.split(path.sep).join('/')).filter((f) => !finished.has(f));
    if (missing.length > 0) return { ...run, ok: false, problems: [`not every test file ran to its end: ${missing.join(', ')}`] };
  }
  return run;
}
