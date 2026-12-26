// @ts-check
/**
 * The gate for a statement test: a test that a model wrote to show that a statement about the software is true. It may
 * only do what a user can do, it has one top-level test for each statement, named by its id, and none of its checks can
 * be left out or caught (`check-structure.js`). Everything is read with the scanner of the builder, so that a comment or
 * a text in the test never counts as code.
 */
import { readStructure } from '../js-structure.js';
import { lineAt } from '../js-text.js';
import { listPublicFiles } from './check-pages.js';
import { readChecks } from './check-structure.js';
import { isModule, underTestProblems } from './check-under-test.js';

/** @typedef {import('./index.js').StepFeature} StepFeature */
/** @typedef {import('../js-structure.js').Structure} Structure */
/** @typedef {{ id: string | null, name: string, at: number, end: number }} TopTest `at`, `end`: position of the call */

const DRIVER = '../lib/browser-testing.js';
export const STATEMENT_IMPORTS = Object.freeze([
  'node:test', 'node:assert/strict', 'node:crypto', '../lib/testing.js', DRIVER, '../src/app.js',
]);

/** @param {Pick<StepFeature, 'id' | 'statements'>} feature @returns {string[]} `F3.1`, `F3.2`, … */
export function statementIds({ id, statements }) {
  return statements.map((_, i) => `${id}.${i + 1}`);
}

/** @param {string} path @returns {boolean} `test/NN-name.test.js` or `test/NN-name.page.test.js` */
export function isStatementTest(path) {
  return /^test\/\d\d-[\w-]+(?:\.page)?\.test\.js$/.test(path);
}

/** @param {string} path @returns {boolean} */
export const isPageTest = (path) => /\.page\.test\.js$/.test(path);

/** The id that a test's name begins with. @param {string} name */
const idOf = (name) => /^(F\d+\.\d+)\s/.exec(name)?.[1] ?? null;

/* ─────────────────────────── reading a test file ─────────────────────────── */

/** What gives a module without an import line. `process.pid` and `process.env.X` are neither. */
const LOADS = /(?<![\w$.])import\s*\(|getBuiltinModule|(?<![\w$])eval(?![\w$])|(?<![\w$.])Function\s*\(|(?<![\w$])process\s*(?:\?\.\s*)?\[|(?<![\w$])process\s*\??\.\s*(?:_linkedB|b)inding(?![\w$])/g;

/**
 * @param {Structure} source
 * @returns {{ specifiers: Array<{ spec: string, clause: string, at: number }>, dynamic: number[] }}
 */
function readImports({ code, tokens }) {
  const textAt = (/** @type {number} */ at) => tokens.find((token) => token.start === at)?.value ?? '';
  // Every text directly behind `from` or `import`, whatever stands before it: a name in the braces may be a text as well.
  const specifiers = [...code.matchAll(/(?<![\w$.])(?:import|from)\s*(?=§)/g)].map((match) => {
    const before = code.slice(0, match.index + match[0].length);
    const keyword = [...before.matchAll(/(?<![\w$.])(import|export)(?![\w$])/g)].at(-1);
    return { spec: textAt(before.length), clause: keyword?.[1] === 'import' ? before.slice(keyword.index + 'import'.length) : '', at: keyword?.index ?? match.index };
  });
  return { specifiers, dynamic: [...code.matchAll(LOADS)].map((match) => match.index) };
}

/** The names under which a file has the functions of node:test. @param {ReturnType<typeof readImports>['specifiers']} imports */
function testFunctions(imports) {
  const names = { tests: new Set(), suites: new Set() };
  for (const { clause } of imports.filter(({ spec }) => spec === 'node:test' || spec === 'test')) {
    const byDefault = /^\s*([\w$]+)/.exec(clause)?.[1];
    if (byDefault && byDefault !== 'from') names.tests.add(byDefault);
    for (const part of (/\{([^}]*)\}/.exec(clause)?.[1] ?? '').split(',')) {
      const [, name = '', alias = name] = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part) ?? [];
      if (['test', 'it', 'default'].includes(name)) names.tests.add(alias);
      if (['describe', 'suite'].includes(name)) names.suites.add(alias);
    }
  }
  if (names.tests.size === 0) names.tests.add('test').add('it');
  return names;
}

const anyOf = (/** @type {Set<string>} */ names) => [...names].map((name) => name.replaceAll('$', '\\$')).join('|');

/** Whether a statement can begin here, so that the call runs always and once. @param {Structure} source @param {number} at */
function beginsStatement({ code, pair, tokens }, at) {
  const before = code.slice(0, at).replace(/(?<![\w$.])(?:await|void)\s*$/, '').trimEnd();
  // Without a semicolon the line before may end with a text, a regular expression (®) or a template.
  if (before === '' || /[;}§®]$/.test(before)) return true;
  // A piece of a template that goes on after it ends with "${": then this is inside of it.
  if (before.endsWith('¤')) return tokens.some(({ end, value }) => end === before.length && value.endsWith('`'));
  if (before.endsWith(')')) {
    const open = pair.get(before.length - 1) ?? -1;
    return open !== -1 && !/(?<![\w$.])(?:if|for|while|with|await)\s*$/.test(code.slice(0, open));
  }
  return /[\w$\]]$/.test(before) && !/(?<![\w$.])(?:else|do|return|case|typeof)$/.test(before);
}

/** @param {Structure} source @returns {{ top: TopTest[], problems: string[] }} */
function readTests(source) {
  const { code, tokens, pair, around } = source;
  const { tests, suites } = testFunctions(readImports(source).specifiers);
  /** @type {TopTest[]} */
  const top = [];
  /** @type {string[]} */
  const problems = [];
  const line = (/** @type {number} */ at) => lineAt(source.source, at);
  const outside = (/** @type {number} */ at) => around[at] === -1 && beginsStatement(source, at);
  for (const match of code.matchAll(new RegExp(`(?<![\\w$.])(${anyOf(tests)})\\s*(\\.\\s*\\w+\\s*)?\\(`, 'g'))) {
    if (/(?<![\w$.])function\s*$/.test(code.slice(0, match.index))) continue;
    const open = match.index + match[0].length - 1;
    const first = open + 1 + (/^\s*/.exec(code.slice(open + 1))?.[0].length ?? 0);
    const token = tokens.find(({ start, type }) => start === first && (type === 'string' || type === 'template'));
    const name = (token?.type === 'template' ? token.value.replace(/^`|\$\{$/g, '') : token?.value ?? '').replace(/^\s+/, '');
    const shown = token ? `the test "${name}"` : `the test in line ${line(open)}`;
    if (match[2]) problems.push(`line ${line(open)}: ${match[1]}${match[2].replace(/\s/g, '')}() must not be used: every test has to run. Write test('F…', async (t) => { … })`);
    else if (!outside(match.index)) problems.push(`${shown} is inside something else (line ${line(open)}): write it at the start of a line, outside of describe(), functions, loops and conditions`);
    else if (!token) problems.push(`${shown} has no name: write its name as a text, directly in test('…')`);
    else top.push({ id: idOf(name), name, at: match.index, end: pair.get(open) ?? code.length });
  }
  if (suites.size > 0) {
    for (const match of code.matchAll(new RegExp(`(?<![\\w$.])(${anyOf(suites)})\\s*(?:\\.\\s*\\w+\\s*)?\\(`, 'g'))) {
      problems.push(`line ${line(match.index)}: ${match[1]}() must not be used: write every test at the start of a line`);
    }
  }
  return { top, problems };
}

/** The tests that always run, each once: those outside of everything else. @param {string} text @returns {TopTest[]} */
export function topTests(text) {
  return readTests(readStructure(text)).top;
}

/** The assertions and the waits on pages that are written in a test. @param {string} text @returns {import('./check-structure.js').Written[]} */
export function writtenChecks(text) {
  const source = readStructure(text);
  return readChecks(source, readImports(source).specifiers).written;
}

/* ─────────────────────────── the gate ─────────────────────────── */

const ONLY = 'a statement test may only do what a user can do: send requests and use pages';

/** @param {string} spec @returns {string} what to write in its place */
function instead(spec) {
  if (/^(?:node:)?assert$/.test(spec)) return " Write 'node:assert/strict'.";
  if (/^\.\.\/src\//.test(spec)) return ' Ask the service with site.request() for what that file does.';
  return '';
}

/**
 * What is wrong with a statement test, in sentences for the model that wrote it.
 * @param {string} text
 * @param {{ path: string, feature: Pick<StepFeature, 'id' | 'statements'>, ids?: string[] }} about `ids`: the
 *   statements that need a test in this file; all of them when it is left out
 * @returns {string[]} empty when the file can be used
 */
export function statementTestProblems(text, { path, feature, ids = statementIds(feature) }) {
  const source = readStructure(text);
  const { specifiers, dynamic } = readImports(source);
  /** @type {string[]} */
  const problems = [];
  for (const spec of new Set(specifiers.map((one) => one.spec))) {
    if (STATEMENT_IMPORTS.includes(spec)) continue;
    problems.push(`imports "${spec}", which is not allowed here: ${ONLY}. It may import only ${STATEMENT_IMPORTS.filter((one) => isPageTest(path) || one !== DRIVER).join(', ')}.${instead(spec)}`);
  }
  if (dynamic.length > 0) problems.push(`line ${lineAt(text, dynamic[0])} loads a module with a call, which is not allowed here: ${ONLY}. Use only import lines at the top of the file`);
  const usesDriver = specifiers.some(({ spec }) => spec === DRIVER);
  if (isPageTest(path) && !(usesDriver && /(?<![\w$.])openBrowser\s*\(/.test(source.code))) {
    problems.push(`opens no page: this file tests pages in a browser. Write import { openBrowser } from '${DRIVER}'; and open the page with (await openBrowser(t)).open(site, '/….html')`);
  }
  if (!isPageTest(path) && usesDriver) {
    problems.push(`imports "${DRIVER}", which is not allowed here: this file sends requests with site.request(). Pages are used in the other test file of this feature, ${path.replace(/\.test\.js$/, '.page.test.js')}`);
  }

  const { top, problems: misplaced } = readTests(source);
  // A test in the wrong place is said once: what is in it stands there with it.
  problems.push(...misplaced.length > 0 ? misplaced : readChecks(source, specifiers).problems);
  const known = statementIds(feature);
  for (const { id, name } of top) {
    if (id !== null && known.includes(id)) continue;
    problems.push(`the test "${name}" belongs to no statement: its name must begin with the id of a statement and a space (${known.join(', ')}). Rename it or remove it`);
  }
  for (const id of known) {
    // The names are complete: whoever writes the file again may only leave out a test that is named here.
    const found = top.filter((test) => test.id === id).map(({ name }) => `"${name}"`);
    if (found.length > 1) problems.push(`${found.length} tests begin with "${id}": ${found.join(', ')}. Write exactly one test for each statement, with everything that belongs to it`);
    if (found.length === 0 && ids.includes(id)) problems.push(`no test has a name that begins with "${id} ": write test('${id} …', async (t) => { … }) at the start of a line`);
  }
  if (top.length === 0 && ids.length === 0) problems.push('the file has no test of a statement');
  return problems;
}

/**
 * The gate as `gateFile` uses it. A page test is also compared with the pages of the project: nobody can know a name
 * that no page has. A module of the step must not ask whether it is being tested.
 * @param {{ projectDir: string, step?: { feature: StepFeature } }} env @param {string} path @param {string} content
 * @returns {string[]} always empty when no step is running
 */
export function statementGate(env, path, content) {
  if (!env.step) return [];
  if (isModule(path)) return underTestProblems(content);
  if (!isStatementTest(path)) return [];
  const problems = statementTestProblems(content, { path, feature: env.step.feature });
  return isPageTest(path) ? [...problems, ...unknownNames(content, listPublicFiles(env.projectDir))] : problems;
}

/* ─────────────────────────── names that nobody knows ─────────────────────────── */

/** What a test finds on the objects of lib/browser-testing.js and lib/testing.js. A test compares it with the starter. */
export const MEMBERS = Object.freeze({
  page: ['click', 'fill', 'select', 'check', 'text', 'isVisible', 'waitForText', 'waitForTextGone', 'options', 'waitForVisible', 'waitForHidden', 'signInAsOwner', 'open', 'errors'],
  browser: ['open'],
  site: ['url', 'request', 'close', 'logs', 'adminPassword', 'routes', 'outside', 'outsideCalls', 'clock', 'signInAsAdmin'],
});
/** Made by public/lib/site.js on every page or on the owner's pages. */
const MADE_BY_FOUNDATION = ['site-nav', 'site-sign-out', 'owner-sign-in', 'owner-password', 'owner-new-password', 'owner-current', 'owner-new'];
const TAKES_SELECTOR = ['click', 'fill', 'select', 'check', 'text', 'isVisible', 'waitForText', 'waitForTextGone', 'options', 'waitForVisible', 'waitForHidden'];

/**
 * Members that the test helpers do not have, and ids and classes that are in no page. A name counts as known as well
 * when a script of the project has it in a text: that script may put it on the page.
 * @param {string} text of a page test @param {Array<{ path: string, content: string }>} files the project's own files in public/
 * @returns {string[]}
 */
export function unknownNames(text, files) {
  const source = readStructure(text);
  const { code, tokens } = source;
  /** @type {Set<string>} */
  const problems = new Set();
  const variables = (/** @type {RegExp} */ made) => new Set([...code.matchAll(made)].map((match) => match[1]));
  const kinds = {
    browser: variables(/(?:const|let|var)\s+([\w$]+)\s*=\s*await\s+openBrowser\s*\(/g),
    page: variables(/(?:const|let|var)\s+([\w$]+)\s*=\s*await\s+(?:[\w$]+|\(\s*await\s+openBrowser\s*\([^()]*\)\s*\))\s*\.\s*open\s*\(/g),
    site: variables(/(?:const|let|var)\s+([\w$]+)\s*=\s*await\s+startTestService\s*\(/g),
  };
  for (const kind of /** @type {const} */ (['browser', 'page', 'site'])) {
    for (const name of kinds[kind]) {
      // `...site.x()` spreads; `other.site.x` is something else.
      for (const match of code.matchAll(new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${name.replaceAll('$', '\\$')}\\s*\\??\\.\\s*([\\w$]+)`, 'g'))) {
        if (MEMBERS[kind].includes(match[1])) continue;
        problems.add(`${name}.${match[1]} does not exist: a ${kind} has only ${MEMBERS[kind].join(', ')}${kind === 'browser' ? '. It closes by itself' : ''}`);
      }
    }
  }
  if (kinds.page.size === 0) return [...problems];

  const pages = files.filter((file) => /\.html$/.test(file.path)).map((file) => file.content.replace(/<!--[\s\S]*?-->/g, ' '));
  const attribute = (/** @type {string} */ name) => pages.flatMap((page) => [...page.matchAll(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'gi'))]
    .flatMap((match) => (match[1] ?? match[2] ?? match[3]).trim().split(/\s+/)));
  const ids = new Set(attribute('id'));
  const classes = new Set(attribute('class'));
  const inScripts = new Set(files.filter((file) => /\.m?js$/.test(file.path)).flatMap((file) => readStructure(file.content).tokens)
    .filter(({ type }) => type === 'string' || type === 'template').flatMap(({ value }) => value.split(/[^\w-]+/)));
  const calls = new RegExp(`(?<![\\w$.])(?:${anyOf(kinds.page)})\\s*\\.\\s*(${TAKES_SELECTOR.join('|')})\\s*\\(\\s*(?=§)`, 'g');
  for (const match of code.matchAll(calls)) {
    const token = tokens.find(({ start }) => start === match.index + match[0].length);
    if (!token) continue;
    if (/^(?:isVisible|waitForVisible|waitForHidden)$/.test(match[1]) && /^\s*,\s*[^\s)]/.test(code.slice(token.end))) {
      problems.add(`${match[1]}() takes only a selector. For a text use waitForText(selector, text) or waitForTextGone(selector, text)`);
    }
    if (pages.length === 0) continue; // the check of the planned files says that they are missing
    for (const [, sign, name] of token.value.replace(/\[[^\]]*\]|"[^"]*"|'[^']*'/g, ' ').matchAll(/([#.])(-?[A-Za-z_][\w-]*)/g)) {
      if ((sign === '#' ? ids : classes).has(name) || inScripts.has(name) || MADE_BY_FOUNDATION.includes(name)) continue;
      problems.add(`the selector "${token.value}" uses ${sign}${name}, which is in no page: nobody has written it, so do not guess it. Look for the text in an element that is there: ${
        [...ids].slice(0, 30).map((id) => `#${id}`).join(', ') || 'main'}`);
    }
  }
  return [...problems];
}
