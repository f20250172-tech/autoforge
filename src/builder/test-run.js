// @ts-check
/**
 * Running node:test files of a built project, and deciding whether the result proves anything.
 *
 * An exit code of 0 is not enough. These traps were verified by experiment (see also
 * docs/research/coding-agent-techniques.md §7): a glob that matches nothing exits 0, a file of skipped tests exits 0,
 * a file without any test() call is reported as one passing test named after the file, per-test timeouts are counted
 * as "cancelled", and `process.exit(0)` in the tested code drops the remaining tests while the run looks like a pass.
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
 * @property {boolean} spawnFailed
 * @property {number} durationMs
 */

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
 * @returns {Promise<{ finished: Set<string>, problems: string[] }>} `finished`: project-relative test files
 */
async function readNotes(notesDir, projectDir) {
  const names = await fsp.readdir(notesDir);
  const finished = new Set();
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
    } else {
      problems.push(`${shown}: the test process ended before all of its tests had finished`);
    }
  }
  return { finished, problems };
}

/**
 * Run a `node … --test …` command under guard and judge the result: at least one test ran and passed, none failed,
 * was cancelled, skipped or marked todo, and every test file ran to its end.
 * @param {string} projectDir
 * @param {string[]} args arguments for node, including `--test`
 * @param {{ timeoutMs?: number, signal?: AbortSignal, env?: Record<string, string> }} [options]
 * @returns {Promise<TestRun & { finished: Set<string> }>} `finished`: test files that ran to their end
 */
export async function runTestCommand(projectDir, args, options = {}) {
  const realDir = await fsp.realpath(projectDir);
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-test-'));
  try {
    const report = path.join(work, 'report.tap');
    const notesDir = path.join(work, 'notes');
    await fsp.mkdir(notesDir);
    const guard = new URL('./test-guard.js', import.meta.url);
    guard.searchParams.set('notes', notesDir);
    const res = await runCommand({
      cmd: process.execPath,
      args: [`--import=${guard.href}`, '--test-reporter=tap', `--test-reporter-destination=${report}`, ...withoutReplacedOptions(args)],
      cwd: projectDir,
      timeoutMs: options.timeoutMs ?? 180_000,
      maxOutputBytes: 200_000,
      env: options.env,
      signal: options.signal,
    });
    const text = await readReport(report);
    const summary = parseTap(text, realDir);
    const notes = await readNotes(notesDir, realDir);
    /** @type {string[]} */
    const problems = [];
    if (res.spawnFailed) problems.push('the test runner could not be started');
    if (res.timedOut) problems.push('the test run did not finish in time (a test or an open server/timer keeps the process alive)');
    if (summary.tests === 0) problems.push('no tests were executed');
    else if (summary.pass === 0) problems.push('no test passed');
    if (summary.fail > 0) problems.push(`${summary.fail} test(s) failed`);
    if (summary.cancelled > 0) problems.push(`${summary.cancelled} test(s) timed out or were cancelled`);
    if (summary.skipped > 0) problems.push(`${summary.skipped} test(s) were skipped`);
    if (summary.todo > 0) problems.push(`${summary.todo} test(s) are marked todo`);
    if (!res.timedOut) problems.push(...notes.problems);
    for (const name of summary.names) {
      // A "test" named after its file means the file ran without defining tests, or crashed while loading.
      const file = relativeTo(realDir, path.resolve(realDir, name));
      if (file !== null && notes.finished.has(file) && !summary.failures.some((f) => f.name === name)) {
        problems.push(`${file} defines no tests`);
      }
    }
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
    };
  } finally {
    await removeDir(work);
  }
}

/**
 * Run node:test files and apply the guards against passes that prove nothing.
 * @param {string} projectDir
 * @param {string[]} files project-relative test files (explicit list; never a directory)
 * @param {{ timeoutMs?: number, testTimeoutMs?: number, signal?: AbortSignal, env?: Record<string, string> }} [options]
 * @returns {Promise<TestRun>}
 */
export async function runNodeTests(projectDir, files, options = {}) {
  if (files.length === 0) {
    /** @type {TapSummary} */
    const summary = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, failures: [], names: [] };
    const problems = ['there are no test files to run'];
    return { ok: false, summary, problems, output: '', exitCode: null, timedOut: false, spawnFailed: false, durationMs: 0 };
  }
  for (const f of files) resolveInside(projectDir, f);
  const { finished, ...run } = await runTestCommand(
    projectDir,
    [
      '--disable-warning=ExperimentalWarning', '--test', `--test-timeout=${options.testTimeoutMs ?? 20_000}`,
      '--test-concurrency=1', ...files,
    ],
    options,
  );
  if (run.ok) {
    const missing = files.map((f) => f.split(path.sep).join('/')).filter((f) => !finished.has(f));
    if (missing.length > 0) return { ...run, ok: false, problems: [`not every test file ran to its end: ${missing.join(', ')}`] };
  }
  return run;
}
