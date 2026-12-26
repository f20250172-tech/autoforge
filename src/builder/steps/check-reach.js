// @ts-check
/**
 * The check `reach`: every route of the project has answered successfully in at least one test. The tests of the project
 * leave a record of what the service answered (`TEST_RECORD`, lib/testing.js of the starter), so nothing is guessed from
 * the text of a test. A route that only ever refused was not shown to work.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeDir } from '../../core/fsx.js';
import { runCommand } from '../../core/proc.js';
import { safeJsonParse } from '../../core/util.js';
import { trimLog } from '../../llm/text.js';
import { isFoundationFile } from '../foundation.js';
import { readProjectFile } from '../generate.js';
import { scanText } from '../js-text.js';
import { listProjectFiles } from '../projects.js';
import { checkOf, notChecked } from './check-result.js';
import { filesOfStep } from './check-target.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').CheckResult} CheckResult */
/** @typedef {{ method: string, pattern: string }} Route */
/** @typedef {Route & { status: number, fields: string, page?: boolean }} Answer `page`: a page in a browser asked for it */

export const REACH_CHECK = 'reach';
const DESCRIBE_MS = 30_000;
/** Routes of the foundation of the web starter; its own tests reach them. */
const OF_FOUNDATION = /^\/(?:healthz|api\/site|api\/admin\/(?:login|login-link|logout|password|me))$/;

/** Forget what an earlier run has recorded. Nothing but records is deleted. @param {string} folder */
export function emptyRecord(folder) {
  fs.mkdirSync(folder, { recursive: true });
  for (const name of fs.readdirSync(folder)) if (name.endsWith('.jsonl')) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
}

/**
 * Take only what the test helper of this run has written: it names its file after its own process. Whatever else lies in
 * the folder was put there by somebody else.
 * @param {string} folder @param {number[]} pids the processes that ran the test files
 */
export function keepRecordsOf(folder, pids) {
  if (!fs.existsSync(folder)) return;
  const own = new Set(pids.map(String));
  for (const name of fs.readdirSync(folder)) {
    if (name.endsWith('.jsonl') && !own.has(/^(\d+)(?:-[0-9a-f]{12})?\.jsonl$/.exec(name)?.[1] ?? '')) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
  }
}

/**
 * A folder for the record of one run of the tests. It lies outside the working copy under a name that is made at random,
 * so the code that is tested cannot find it from where it is. Only the variable TEST_RECORD names it, and the test helper
 * takes that away when it is loaded. What was recorded is kept in memory and stored when none of that code runs any more.
 * @returns {{ folder: string, take: (pids: number[]) => { answers: Answer[], files: Map<string, string> }, close: () => Promise<void> }}
 */
export function openRecord() {
  const folder = path.join(os.tmpdir(), randomUUID());
  fs.mkdirSync(folder, { mode: 0o700 });
  return {
    folder,
    take(pids) {
      keepRecordsOf(folder, pids);
      const names = fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => entry.name);
      return { answers: readAnswers(folder), files: new Map(names.map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8')])) };
    },
    close: () => removeDir(folder),
  };
}

/** Put a record where later steps read it (`map.js`), in place of everything that lies there. @param {string} folder @param {Map<string, string>} files */
export function storeRecord(folder, files) {
  emptyRecord(folder);
  for (const [name, text] of files) fs.writeFileSync(path.join(folder, name), text);
}

/** @param {string} folder @returns {Answer[]} */
export function readAnswers(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => entry.name).sort()
    .flatMap((name) => fs.readFileSync(path.join(folder, name), 'utf8').split('\n'))
    .flatMap((line) => {
      const answer = safeJsonParse(line, /** @type {any} */ (null)); // a line of a process that was stopped may be cut off
      return typeof answer?.method === 'string' && typeof answer.pattern === 'string' && Number.isInteger(answer.status) ? [answer] : [];
    });
}

const isSuccess = (/** @type {Answer} */ { status }) => status >= 200 && status <= 399;
const keyOf = (/** @type {Route} */ { method, pattern }) => `${method} ${pattern}`;

/** @param {BuildEnv} env @returns {Promise<{ routes: Route[] } | { problem: string }>} */
async function routesOf(env) {
  const { describe } = env.stack;
  if (!describe) return { problem: 'the stack has no program that lists the routes of a project' };
  const res = await runCommand({
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', describe], cwd: env.projectDir, timeoutMs: DESCRIBE_MS, signal: env.signal,
  });
  const routes = safeJsonParse(res.stdout, /** @type {any} */ (null))?.routes;
  if (res.code !== 0 || !Array.isArray(routes)) return { problem: res.timedOut ? 'the project did not answer in time' : trimLog(res.stderr || res.output, 500) };
  return { routes: routes.filter((route) => !OF_FOUNDATION.test(route.pattern)) };
}

/** A text, or a piece of one with an expression inside. @param {import('../js-text.js').TextToken} token */
const textOf = ({ type, value }) => (type === 'template' ? value.replace(/^[`}]/, '').replace(/(?:\$\{|`)$/, '') : value);

/** @param {BuildEnv} env @param {string} file @returns {string[]} the texts in a JavaScript file */
const textsIn = (env, file) => scanText(readProjectFile(env.projectDir, file) ?? '')
  .filter(({ type }) => type === 'string' || type === 'template').map(textOf);

/**
 * @param {BuildEnv} env
 * @param {{ testsPassed: boolean, answers?: Answer[] }} run whether every test of the last run passed, and what the record
 *   held when that run had ended: the modules are loaded again after it, and could add to the folder then
 * @returns {Promise<{ check: CheckResult, failures: Failure[], notes: string[] }>}
 */
export async function checkReach(env, { testsPassed, answers: recorded }) {
  const started = Date.now();
  const folder = env.step?.recordDir;
  if (!folder) return { check: notChecked(REACH_CHECK, 'what the service answered in the tests was not recorded'), failures: [], notes: [] };
  // A test that fails in the middle does not reach what comes after it.
  if (!testsPassed) return { check: notChecked(REACH_CHECK, 'it is measured once every test passes'), failures: [], notes: [] };
  const { module, requestTest, pageTest } = filesOfStep(env);
  const found = await routesOf(env);
  if ('problem' in found) {
    if (!env.stack.describe) return { check: notChecked(REACH_CHECK, found.problem), failures: [], notes: [] };
    const failures = [{ check: REACH_CHECK, title: 'the routes of the project cannot be listed', detail: found.problem, files: module ? [module] : [] }];
    return { check: checkOf(REACH_CHECK, started, failures), failures, notes: [] };
  }
  // A line about a route that the project does not have is none of the service.
  const known = new Set(found.routes.map(keyOf));
  const answers = (recorded ?? readAnswers(folder)).filter((answer) => known.has(keyOf(answer)));
  const reached = new Set(answers.filter(isSuccess).map(keyOf));
  const missing = found.routes.filter((route) => !reached.has(keyOf(route)));

  // A route belongs to an earlier step when a module of that step names it. All others are new.
  const others = (await listProjectFiles(env.projectDir)).filter((file) => /^src\/.+\.m?js$/.test(file) && !isFoundationFile(env, file) && !env.own?.has(file));
  const older = new Set(others.flatMap((file) => textsIn(env, file)));
  const isOwn = (/** @type {Route} */ route) => !older.has(route.pattern);
  const test = requestTest ?? pageTest;
  const failures = [missing.filter(isOwn), missing.filter((route) => !isOwn(route))].flatMap((routes, i) => {
    if (routes.length === 0) return [];
    const own = i === 0 && test !== undefined;
    const seen = (/** @type {Route} */ route) => {
      const statuses = [...new Set(answers.filter((answer) => keyOf(answer) === keyOf(route)).map(({ status }) => status))];
      return statuses.length > 0 ? `it only ever answered ${statuses.join(', ')}` : 'no test asked for it';
    };
    return [{
      check: REACH_CHECK, title: `no test has shown that this works: ${routes.map(keyOf).join(', ')}`, files: own ? [test] : [], ...(own ? { ownFault: true } : {}),
      detail: `${routes.map((route) => `${keyOf(route)}: ${seen(route)}.`).join('\n')}\nEach route has to answer at least once with success (status 200 to 399). `
        + 'Do that in the test of the statement that the route is for, with the right fields and, for a route of the owner, signed in: add it to an existing test, before the request that the statement is about. '
        + 'A route that no statement needs should not exist.',
    }];
  });
  return {
    check: checkOf(REACH_CHECK, started, failures, `each of the ${found.routes.length} route(s) has answered successfully in a test`),
    failures, notes: notUsedByPages(env, found.routes, answers),
  };
}

/**
 * Routes that a page script of the step calls, and that no page got an answer from in a browser. Only a note: a call may
 * belong to a rare case.
 * @param {BuildEnv} env @param {Route[]} routes @param {Answer[]} answers @returns {string[]}
 */
function notUsedByPages(env, routes, answers) {
  if (!env.browser) return [];
  const scripts = [...(env.own ?? [])].filter((file) => /^public\/.+\.m?js$/.test(file));
  const byPages = new Set(answers.filter((answer) => answer.page === true && isSuccess(answer)).map(keyOf));
  // api('POST', '/api/orders'), and api('GET', `/api/orders/${id}`) for the pattern /api/orders/:id
  const called = new Set(scripts.flatMap((file) => {
    const texts = textsIn(env, file);
    return texts.slice(1).map((text, i) => `${texts[i]} ${text.replace(/\?.*$/s, '')}`);
  }));
  const names = routes.filter((route) => !byPages.has(keyOf(route)) && called.has(keyOf(route).replace(/:.*$/, ''))).map(keyOf);
  return names.length > 0 ? [`In no test did a page in a browser get an answer from: ${names.join(', ')}. ${scripts.join(', ')} calls it.`] : [];
}
