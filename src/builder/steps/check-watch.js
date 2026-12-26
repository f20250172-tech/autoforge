// @ts-check
/**
 * Watching what the statement tests of a step do while they run on the finished step, in a copy that is thrown away. The
 * builder puts files of its own around the two test helpers of the copy (`lib/testing.js`, `lib/browser-testing.js`), so
 * nothing in the project has to know of it. What they saw goes into the folder of the record, whose name the tested code is
 * not told (`openRecord` in `check-reach.js`).
 *
 * From it come three things that no text shows: which waits on pages ran, how many requests a test made to the routes of
 * the step, and whether what a test waits for was on the page already before it did something there.
 */
import fs from 'node:fs';
import { resolveInside } from '../../core/fsx.js';
import { safeJsonParse } from '../../core/util.js';
import { readProjectFile, writeProjectFile } from '../generate.js';
import { placeOf } from '../test-run.js';
import { writtenChecks } from './check-gate.js';

/** @typedef {import('../test-run.js').Place} Place */
/** @typedef {import('./check-structure.js').Written} Written */
/**
 * @typedef {object} Seen a line of what was seen; `test`: the name of the top-level test, `file`: the last part of its path
 * @property {'request' | 'empty' | 'act' | 'wait' | 'before'} seen `request`: one to a route of the step; `empty`: it was
 *   answered with nothing; `act`: click, fill, select or check; `before`: whether all waits of the plan held before the action
 * @property {string} test
 * @property {string} file
 * @property {number} [n] number of the request or of the action in its test, from 1
 * @property {string} [said] the request or the call in words
 * @property {number} [page] number of the page in its test, from 0
 * @property {string} [name] of the call
 * @property {any[]} [args]
 * @property {string} [at] the calling line of a stack
 * @property {boolean} [was]
 */
/**
 * @typedef {object} Plan what is done besides watching, by the names of the tests
 * @property {string[]} routes of the step, such as `GET /api/orders/:id`
 * @property {Record<string, number>} [empty] from this request on, those to the routes are answered 200 with an empty object
 * @property {Record<string, { act: number, waits: Array<{ page: number, name: string, args: any[] }> }>} [before] before this action each of the waits is tried once
 */

const TESTING = 'lib/testing.js';
const DRIVER = 'lib/browser-testing.js';
const WATCH = 'lib/.watch.js';
const aside = (/** @type {string} */ file) => file.replace('lib/', 'lib/.watched-');

/** @param {Plan} plan @returns {string} the module that both helpers of the copy tell what happens */
const watchModule = ({ routes, empty = {}, before = {} }) => `import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach } from 'node:test';

const FOLDER = process.env.TEST_RECORD ?? '';
const FILE = path.join(FOLDER, \`\${process.pid}-\${randomBytes(6).toString('hex')}.jsonl\`);
const [ROUTES, EMPTY, BEFORE] = ${JSON.stringify([routes, empty, before])};
const TEST_FILE = path.basename(process.argv[1] ?? '');
let now = { test: '', requests: 0, last: '', acts: 0, pages: [] };
if (process.env.NODE_TEST_CONTEXT) {
  beforeEach((t) => {
    if (t.fullName === t.name) now = { test: t.name.replace(/\\s+/g, ' ').trim(), requests: 0, last: '', acts: 0, pages: [] };
  });
}
const note = (seen, more) => {
  if (FOLDER !== '') fs.appendFileSync(FILE, \`\${JSON.stringify({ seen, test: now.test, file: TEST_FILE, ...more })}\\n\`);
};
const patterns = ROUTES.map((route) => new RegExp(\`^\${route.split('/').map((part) => (part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&'))).join('/')}/?$\`));

export const watchSite = (site) => {
  const { request } = site;
  site.request = async (method, target, options) => {
    const said = \`\${method} \${String(target).replace(/[?#].*$/s, '')}\`;
    if (!patterns.some((pattern) => pattern.test(said))) return request(method, target, options);
    // The same request again and again is one that waits for something.
    const same = JSON.stringify([method, target, options?.body]);
    if (same !== now.last) now.requests++;
    now.last = same;
    note('request', { n: now.requests, said });
    if (!(now.requests >= EMPTY[now.test])) return request(method, target, options);
    note('empty', { n: now.requests, said });
    return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, text: '{}', json: {} };
  };
  return site;
};

const ACTS = ['click', 'fill', 'select', 'check'];
const WAITS = ['waitForText', 'waitForTextGone', 'waitForVisible', 'waitForHidden'];
const written = (value) => (value instanceof RegExp ? { source: value.source, flags: value.flags } : value);
const read = (value) => (typeof value?.source === 'string' ? new RegExp(value.source, value.flags) : value);
export const watchPage = (page, holdsNow) => {
  const number = now.pages.push(page) - 1;
  const calls = [...ACTS, ...WAITS].map((name) => [name, { value: function watched(...args) {
    const at = {};
    Error.captureStackTrace(at, watched);
    const isAct = ACTS.includes(name);
    if (isAct) now.acts++;
    note(isAct ? 'act' : 'wait', { n: now.acts, page: number, name, args: args.map(written), at: String(at.stack).split('\\n')[1] ?? '',
      said: \`page.\${name}(\${args.map((one) => (one instanceof RegExp ? String(one) : JSON.stringify(one))).join(', ')})\` });
    const plan = BEFORE[now.test];
    if (!isAct || plan?.act !== now.acts || !holdsNow) return page[name](...args);
    return (async () => {
      let was = true;
      for (const wait of plan.waits) was = was && now.pages[wait.page] !== undefined && await holdsNow(now.pages[wait.page], wait.name, wait.args.map(read));
      note('before', { was });
      return page[name](...args);
    })();
  } }]);
  return Object.create(page, Object.fromEntries(calls));
};
`;

/**
 * Put the watchers into a copy, or give those that are there another plan.
 * @param {string} dir the copy @param {Plan} plan
 */
export function watchTests(dir, plan) {
  writeProjectFile(dir, WATCH, watchModule(plan));
  const wrap = (/** @type {string} */ file, /** @type {string} */ text) => {
    const real = resolveInside(dir, file);
    if (!fs.existsSync(real) || fs.existsSync(resolveInside(dir, aside(file)))) return;
    writeProjectFile(dir, aside(file), fs.readFileSync(real, 'utf8'));
    writeProjectFile(dir, file, text);
  };
  // The watcher first: the real helper takes the name of the folder away.
  wrap(TESTING, `import { watchSite } from './.watch.js';
export * from './.watched-testing.js';
import { startTestService as start } from './.watched-testing.js';
export const startTestService = async (...args) => watchSite(await start(...args));
`);
  // A foundation of an earlier version cannot say whether a wait holds now.
  wrap(DRIVER, `import { watchPage } from './.watch.js';
export * from './.watched-browser-testing.js';
import { openBrowser as open } from './.watched-browser-testing.js';
import * as pages from './browser-page.js';
export const openBrowser = async (...args) => {
  const browser = await open(...args);
  return { open: async (...where) => watchPage(await browser.open(...where), pages.holdsNow) };
};
`);
}

/** @param {Iterable<string>} texts of the files of a record @returns {Seen[]} in the order in which it happened */
export function readSeen(texts) {
  return [...texts].flatMap((text) => text.split('\n')).flatMap((line) => {
    const one = safeJsonParse(line, /** @type {any} */ (null)); // a line of a process that was stopped may be cut off
    return typeof one?.seen === 'string' && typeof one.test === 'string' ? [one] : [];
  });
}

/** The places of a text as Node.js counts them. @param {string} text @returns {(place: Place) => number} */
function positionsIn(text) {
  const starts = [0, ...[...text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)].map((match) => match.index + match[0].length)];
  return ({ line, column }) => (starts[line - 1] ?? -1) + column - 1;
}

/**
 * The checks of a test file that did not run once while all of its tests ran to their end.
 * @param {string} dir the copy @param {string} file @param {Place[]} called places that called an assertion @param {Seen[]} seen
 * @returns {Written[]}
 */
export function checksThatNeverRan(dir, file, called, seen) {
  const text = readProjectFile(dir, file) ?? '';
  const real = fs.realpathSync(dir);
  const waits = seen.filter((one) => one.seen === 'wait').flatMap((one) => placeOf(real, one.at ?? '') ?? []);
  const positions = [...called, ...waits].filter((place) => place.file === file).map(positionsIn(text));
  return writtenChecks(text).filter(({ start, end }) => !positions.some((at) => at >= start && at <= end));
}

/**
 * What a test waits for after the last thing that it did on a page.
 * @param {Seen[]} seen of this test @returns {{ act: Seen, waits: Seen[] } | null} null when it did nothing, or waits for nothing then
 */
export function waitsAfterLastAct(seen) {
  const steps = seen.filter((one) => one.seen === 'act' || one.seen === 'wait');
  const at = steps.findLastIndex((one) => one.seen === 'act');
  return at === -1 || at === steps.length - 1 ? null : { act: steps[at], waits: steps.slice(at + 1) };
}
