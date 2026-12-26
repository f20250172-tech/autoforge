// @ts-check
/**
 * Which file of a step is written again for a failure. The state before the step was green, so whatever fails now was
 * caused by the step, and only its own files can be changed. One file is chosen for each failure, by its kind: what the
 * service answered points to the feature module, what a page did to the script of that page.
 */
import { readProjectFile } from '../generate.js';
import { scanText } from '../js-text.js';
import { NOTICE_CHECK } from '../tests-notice.js';
import { isPageTest, isStatementTest, topTests } from './check-gate.js';
import { fileOfAddress, scriptsOf } from './check-pages.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').VerifyResult} VerifyResult */

const isScript = (/** @type {string} */ file) => /^public\/.+\.m?js$/.test(file);
const isServerCode = (/** @type {string} */ file) => /\.m?js$/.test(file) && !/^(?:public|test)\//.test(file);

/**
 * The files of the running step by what they are for.
 * @param {Pick<BuildEnv, 'own' | 'step'>} env
 * @returns {{ own: string[], module?: string, requestTest?: string, pageTest?: string, scripts: string[] }} `module`:
 *   the feature module that the step brings
 */
export function filesOfStep({ own: files, step }) {
  const own = [...files ?? []];
  const number = step ? String(step.number).padStart(2, '0') : '\\d\\d';
  const tests = own.filter((file) => isStatementTest(file) && new RegExp(`^test/${number}-`).test(file));
  return {
    own, module: own.find((file) => new RegExp(`^src/features/${number}-`).test(file)), scripts: own.filter(isScript),
    requestTest: tests.find((file) => !isPageTest(file)), pageTest: tests.find(isPageTest),
  };
}

/** The service itself failed (lib/testing.js, lib/browser-watch.js), or a request was answered with another status. */
const SERVER_ERROR = /the service failed while it answered \(status 5\d\d\)|was answered with 5\d\d: the service failed|→ 5\d\d\b/;
const WRONG_STATUS = /^\s*[1-5]\d\d !== [1-5]\d\d\s*$/m;
/** The test asks its helpers for something that they do not have. No other file can solve that. */
const WRONG_TEST = /^(?:[\w$]+ is not defined(?:\n|$)|(?:page|browser|site)\.\w+ does not exist\. A (?:page|browser|site) has: )|takes a selector and nothing else\.|An address of the site begins with "\/"/;
/** What the page helpers say (lib/browser-page.js), and the browser check of the foundation. */
const OF_PAGE = /\bpage\.\w+\(|^The page \S+ (?:shows|did not open)|problem\(s\) of the pages in a browser/m;

/** Paths of `files` that a text names, in the order in which they appear. @param {string} text @param {string[]} files */
function namedIn(text, files) {
  const at = (/** @type {string} */ file) => new RegExp(`(?<![\\w./-])${file.replace(/[.\\/$]/g, '\\$&')}(?![\\w-]|\\.\\w)`).exec(text)?.index ?? -1;
  return files.map((file) => ({ file, at: at(file) })).filter((one) => one.at !== -1).sort((a, b) => a.at - b.at).map((one) => one.file);
}

/**
 * The pages that a failed page test was on, the likeliest first.
 * @param {BuildEnv} env @param {Failure} failure @param {string | undefined} testFile
 */
function pagesOf(env, { title, detail }, testFile) {
  const shown = [...detail.matchAll(/^The page (\/\S*) (?:shows|did not open)/gm)].map((match) => fileOfAddress(match[1]));
  const named = [...detail.matchAll(/(?<![\w./-])public\/[\w./-]+\.html\b/g)].map((match) => match[0]);
  if (shown.length + named.length > 0 || !testFile) return [...shown, ...named];
  // A comparison that failed names no page: then it is the one that the test opened last before that line.
  const source = readProjectFile(env.projectDir, testFile) ?? '';
  const test = topTests(source).find((one) => one.name.replace(/\s+/g, ' ').trim() === title.replace(/\s+/g, ' ').trim());
  const line = Number(new RegExp(`${testFile.replace(/[.\\/]/g, '\\$&')}:(\\d+):\\d+`).exec(detail)?.[1] ?? 0);
  const lineEnd = line > 0 ? source.split('\n').slice(0, line).join('\n').length : Infinity;
  const inTest = scanText(source).filter(({ type, start, value }) => type === 'string' && /^\/(?:[\w./-]*\.html|[\w./-]*\/)?$/.test(value)
    && (!test || (start > test.at && start < test.end)));
  const before = inTest.filter(({ start }) => start < lineEnd);
  return (before.length > 0 ? before : inTest).reverse().map(({ value }) => fileOfAddress(value));
}

/** @param {BuildEnv} env @param {Failure} failure @param {string | undefined} testFile @returns {string | undefined} */
function pageTarget(env, failure, testFile) {
  const { own, module, scripts } = filesOfStep(env);
  const [named] = namedIn(failure.detail, scripts);
  if (named) return named;
  for (const page of pagesOf(env, failure, testFile)) {
    const script = scriptsOf(readProjectFile(env.projectDir, page) ?? '').find((file) => scripts.includes(file))
      ?? scripts.find((file) => file === page.replace(/\.html$/, '.js'));
    if (script) return script;
    if (own.includes(page)) return page;
  }
  return testFile !== undefined && own.includes(testFile) ? scripts[0] ?? module : module;
}

/**
 * The one file to rewrite for this failure.
 * @param {BuildEnv} env with `own` and `step` @param {Failure} failure
 * @returns {string | undefined} undefined when it names no file, or when no rewriting helps (a file lacks tests)
 */
export function repairTarget(env, failure) {
  const { own, module } = filesOfStep(env);
  const { check, files, detail, lines, ownFault } = failure;
  if (check === NOTICE_CHECK || files.length === 0) return undefined;
  const mine = files.filter((file) => own.includes(file));
  if (check !== 'tests') return mine[0] ?? module;
  const testFile = files.find((file) => file.startsWith('test/'));
  const isOwnTest = testFile !== undefined && own.includes(testFile);
  if (lines) return Object.keys(lines).find((file) => own.includes(file)) ?? module;
  // The first line only says which test it is.
  const said = detail.split('\n').slice(1).join('\n');
  if (isOwnTest && (ownFault || WRONG_TEST.test(said))) return testFile;
  const [server] = namedIn(said, own.filter(isServerCode));
  if (server) return server;
  const isPage = (testFile !== undefined && isPageTest(testFile)) || OF_PAGE.test(said);
  if (isPage && !SERVER_ERROR.test(said) && !WRONG_STATUS.test(said)) return pageTarget(env, failure, testFile);
  // A test of an earlier step fails: a file of that step that this one has changed is nearer than the new module.
  return (isOwnTest ? undefined : mine.find((file) => isServerCode(file) && file !== module)) ?? module ?? mine.find((file) => !file.startsWith('test/'));
}

/** In which order kinds of failures are repaired: first what makes others fail. */
const ORDER = ['syntax', 'files', 'sql', 'smoke', 'tests'];

/**
 * All failures with the file to rewrite for them, in the order in which they are repaired: what keeps the rest from
 * working, then the service, then the pages, then the tests.
 * @param {BuildEnv} env @param {Failure[]} failures
 * @returns {Array<{ target: string, failure: Failure }>}
 */
export function repairOrder(env, failures) {
  const rank = (/** @type {{ target: string, failure: Failure }} */ { target, failure }) => {
    const at = ORDER.indexOf(failure.check);
    return (at === -1 ? ORDER.length : at) * 10 + (target.startsWith('test/') ? 2 : target.startsWith('public/') ? 1 : 0);
  };
  return failures.flatMap((failure) => {
    const target = repairTarget(env, failure);
    return target === undefined ? [] : [{ target, failure }];
  }).sort((a, b) => rank(a) - rank(b));
}

/** What identifies a failure over several rounds: line numbers move when a file is written again. @param {Failure} failure */
export const failureKey = ({ check, title }) => `${check}|${title.replace(/:\d+(?::\d+)?/g, '')}`;

/**
 * For comparing two rounds: the number of failing tests and failed checks. The share of all tests that pass says
 * nothing here: a project has hundreds of tests that no step can break.
 * @param {VerifyResult} verify @returns {number}
 */
export function failingCount({ testsFailed, checks }) {
  return (testsFailed ?? 0) + checks.filter((check) => !check.ok && !check.skipped).length;
}
