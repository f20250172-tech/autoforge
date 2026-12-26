// @ts-check
/** What the models are told about the tests of a step, about routes and about data that is stored already. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadStarters } from '../../../../src/builder/starters.js';
import { stepFileMessages, stepPlanMessages, stepTestMessages } from '../../../../src/builder/steps/prompts.js';
import { wishMessages } from '../../../../src/builder/wish.js';

const STACK = /** @type {import('../../../../src/builder/stacks.js').Stack} */ (
  loadStarters(fileURLToPath(new URL('../../../../starters/', import.meta.url))).find(({ id }) => id === 'node-web-service'));
const FEATURE = { id: 'F2', title: 'Sign-up', description: 'A visitor signs up.', statements: ['A visitor picks a date and reads "You are in."'] };
const MODULE = 'src/features/02-sign-up.js';
const text = (/** @type {any[]} */ messages) => messages.map(({ content }) => content).join('\n');

/** @param {string} path @param {string} [change] */
function ask(path, change) {
  const file = /** @type {any} */ ({ path, purpose: 'x', kind: path.startsWith('test/') ? 'test' : 'source', exports: [], dependsOn: [], approxLines: 9, covers: [], ...(change ? { change } : {}) });
  const env = /** @type {any} */ ({
    projectDir: '/nowhere', own: new Set([path]), plan: { overview: '', testStrategy: '', dependencies: [], files: [file] }, stack: STACK,
    spec: { title: 'Workshop', summary: 'A workshop.', features: [{ ...FEATURE, acceptance: ['F2.1 x'] }] }, step: { feature: FEATURE },
  });
  return change ? stepFileMessages(env, file, { dependencies: [], tests: [], before: 'export const feature = {};' }) : stepTestMessages(env, file, { dependencies: [] });
}

test('both tests of a step are told, in one rule each, to make what they need through the routes that exist, as the owner where a route is the owner\'s', () => {
  for (const path of ['test/02-sign-up.test.js', 'test/02-sign-up.page.test.js']) {
    const rules = ask(path)[1].content.split('\n').filter((line) => /first makes everything exist/.test(line));
    assert.equal(rules.length, 1, path);
    assert.match(rules[0], /database of a test is empty.*routes that exist, with the fields that they take.*marked "owner:" signed in as the owner.*site\.signInAsAdmin\(\)/, path);
  }
});

test('nothing that a model reads for a step suggests a table that is rebuilt or dropped, or a route outside /api/', () => {
  const facts = /** @type {any} */ ({ number: '02', feature: FEATURE, existing: [], foundation: {}, locks: {}, routes: [], required: [] });
  const spec = /** @type {any} */ ({ title: 'Workshop', summary: 'A workshop.', features: [] });
  const said = {
    plan: text(stepPlanMessages({ facts, spec, stack: STACK, kept: [], map: '', errors: [] })), change: text(ask(MODULE, 'Add a column.')),
    wish: text(wishMessages({ wish: 'x', spec, growth: /** @type {any} */ ({ features: [] }), stack: STACK })), rules: STACK.specRules ?? '',
  };
  assert.match(said.plan, /every path begins with \/api\//);
  assert.match(said.change, /are never edited; a new one is added at the end, and it only adds: a table, or a column/);
  for (const [name, words] of Object.entries(said)) {
    // The rules of the starter name these words once, to refuse them.
    const others = words.replaceAll('DROP, DELETE, RENAME and PRAGMA are refused there', '');
    assert.doesNotMatch(others, /\b(?:DROP|RENAME)\b|(?:drop|rename|rebuild|recreate|copy) (?:the |a )?(?:old )?(?:table|column)/, name);
    for (const [, address] of words.matchAll(/router\.(?:get|post|put|patch|delete)\('([^']+)'/g)) assert.match(address, /^\/api\//, name);
    for (const [, address] of words.matchAll(/\b(?:GET|POST|PUT|PATCH|DELETE) (\/[\w/:.-]*)/g)) assert.match(address, /^\/api\//, name);
  }
});

test('wherever a model is told how to write statements, it is one sentence with an example of each kind: what the software does, not what a page always says', () => {
  const spec = /** @type {any} */ ({ title: 'Workshop', summary: 'A workshop.', features: [] });
  const wish = text(wishMessages({ wish: 'x', spec, growth: /** @type {any} */ ({ features: [] }), stack: { ...STACK, specRules: '' } }));
  for (const [name, words] of Object.entries({ wish, rules: STACK.specRules ?? '' })) {
    assert.match(words, /says what the software does after a person acted on a page or sent something to an address, so that a test can do the same, as in "A visitor [^"]+", and never only what a page always says, as in "The page shows our motto\."/, name);
  }
});

test('the test of a page is told that what is covered, folded or out of view is not gone, and how to ask for a folded panel', () => {
  const rules = (/** @type {string} */ path) => ask(path)[1].content.split('\n').filter((line) => /covered, folded or out of view is not gone/.test(line));
  assert.equal(rules('test/02-sign-up.page.test.js').length, 1);
  assert.match(rules('test/02-sign-up.page.test.js')[0], /page\.isVisible\('#/);
  assert.equal(rules('test/02-sign-up.test.js').length, 0, 'a test of requests has no page');
});
