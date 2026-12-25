// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeFitted, findFittedCode } from '../../../src/builder/fitted.js';

const LONG = 'Hello world! Hello capability, world. Word count test capability.';
const TEST = `
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse } from '../src/a.js';
test('counts words', () => {
  const text = "${LONG}";
  assert.equal(analyse({ text }).words, 10);
});
test('short', () => {
  assert.equal(analyse({ text: 'Cat, dog!' }).words, 2);
});`;

/** @param {string} source @param {{ tests?: string, specification?: unknown, others?: string[], more?: string }} [extra] */
const find = (source, extra = {}) => findFittedCode({
  sources: [{ file: 'src/a.js', content: source }, ...(extra.more ? [{ file: 'src/b.js', content: extra.more }] : [])],
  tests: [{ file: 'test/a.test.js', content: extra.tests ?? TEST }],
  specification: extra.specification, others: extra.others,
});

test('code that recognises the input of a test is found, however it is written', () => {
  const cases = {
    'as in the live build': `const words = text === "${LONG}" ? 10 : metrics.words;`,
    'the other way round': `if ('${LONG}' == text) { return { words: 10 }; }`,
    'other quotes and case': `const w = text.toLowerCase() === \`${LONG.toLowerCase()}\` ? 10 : n;`,
    'a switch': `switch (text) {\n  case '${LONG}': return { words: 10 };\n}`,
    'a table of answers': `const KNOWN = { '${LONG}': 10 };\nreturn KNOWN[text] ?? count(text);`,
    'a map of answers': `const known = new Map([['${LONG}', 10]]);\nreturn known.get(text) ?? count(text);`,
    'a named constant': `const SPECIAL = '${LONG}';\nexport const f = (text) => (text === SPECIAL ? 10 : count(text));`,
    'startsWith': `if (text.startsWith('${LONG}')) words = 10;`,
    'Object.is': `if (Object.is(text, '${LONG}')) words = 10;`,
    'a short input with the expected answer': "if (text === 'Cat, dog!') return 2;",
  };
  for (const [name, source] of Object.entries(cases)) {
    const hits = find(source);
    assert.equal(hits.length, 1, name);
    assert.equal(hits[0].test, 'test/a.test.js');
  }
  const [hit] = find(`\n\n${cases['as in the live build']}`);
  assert.equal(hit.line, 3);
  assert.match(describeFitted(hit), /line 3 is fitted to a test: .*"Hello world! .* from test\/a\.test\.js/);
});

test('a count that is written into the code is found even when the specification names the text', () => {
  const specification = { features: [{ acceptance: [`"${LONG}" has 10 words, "Cat, dog!" has 2`] }] };
  for (const source of [
    `const words = text === "${LONG}" ? 10 : metrics.words;`, `if (text === "${LONG}") return 10;`,
    `if (text === "${LONG}") {\n  return { words: 10 };\n}`, `case "${LONG}":\n  return 10;`, "if (text === 'Cat, dog!') return 2;",
  ]) assert.equal(find(source, { specification }).length, 1, source);
});

test('honest code that shares texts with its tests is left alone', () => {
  /** @type {Record<string, [source: string, testBody: string, extra?: object]>} */
  const cases = {
    'an error message that the test asserts': [
      "if (!title) throw new Error('A title is required for every task');\nif (err.message === 'A title is required for every task') status = 400;",
      "assert.throws(() => add(''), { message: 'A title is required for every task' });\nassert.equal(body.error, 'A title is required for every task');",
    ],
    'the message of a failure that the test makes up': [
      "if (err.message === 'Unexpected end of JSON input') return 400;",
      "assert.equal(statusOf(new Error('Unexpected end of JSON input')), 400);\nassert.equal(statusOf({ message: 'Unexpected end of JSON input' }), 400);",
    ],
    'routes': ["if (url.pathname === '/api/tasks/export/as-csv') return 1;", "const r = await get('/api/tasks/export/as-csv'); assert.equal(r, 1);"],
    'addresses': ["if (url === 'https://example.com/a/b?c=d&e=f') return 1;", "assert.equal(f('https://example.com/a/b?c=d&e=f'), 1);"],
    'configuration keys': [
      "if (key === 'notifications.email.enabled') return true;\nconst D = { 'notifications.email.enabled': true };",
      "assert.equal(get('notifications.email.enabled'), true);",
    ],
    'content types': [
      "if (type === 'application/json; charset=utf-8') return parse(body);",
      "send({ 'content-type': 'application/json; charset=utf-8' });",
    ],
    'HTML fragments': [
      "page.push('<p class=\"empty\">No tasks yet, add one!</p>');\nif (html === '<p class=\"empty\">No tasks yet, add one!</p>') isEmpty = true;",
      "assert.ok(page.includes('<p class=\"empty\">No tasks yet, add one!</p>'));\nrender('<p class=\"empty\">No tasks yet, add one!</p>');",
    ],
    'commands and units': ["switch (unit) { case 'kg': return 1; case 'very high': return 3; }", "assert.equal(f('kg'), 1); assert.equal(f('very high'), 3);"],
    'a phrase to confirm that a page shows': [
      "if (answer === 'yes, delete all my tasks') return true;", "assert.equal(confirm('yes, delete all my tasks'), true);",
      { others: ['<p>Type <b>Yes, delete all my tasks</b></p>'.replaceAll(/<\/?b>/g, '')] },
    ],
    'a phrase that another module shows': [
      "import { PHRASE } from './b.js';\nif (answer === PHRASE) wipe();", "confirm('yes, delete all my tasks');",
      { more: "export const PHRASE = 'yes, delete all my tasks';\nconsole.log(`Type ${PHRASE}`);" },
    ],
    'an answer that the specification asks for': [
      "if (question === 'What are your opening hours?') return 'We are open from 9 to 5.';",
      "assert.equal(reply('What are your opening hours?'), 'We are open from 9 to 5.');",
      { specification: { features: [{ acceptance: ['"What are your opening hours?" is answered with "We are open from 9 to 5."'] }] } },
    ],
    'prices of named choices that the specification lists': [
      "if (method === 'Express delivery on the next day') return 15;\nif (method === 'Collection from the shop') return 0;",
      "assert.equal(price('Express delivery on the next day'), 15);",
      { specification: { features: ['Express delivery on the next day costs 15, Collection from the shop is free'] } },
    ],
    'a dictionary with more than the tested entries': [
      "const T = { 'Your order has been shipped': 'Versandt', 'Your order has been paid for': 'Bezahlt' };\nreturn T[text] ?? text;",
      "assert.equal(translate('Your order has been shipped'), 'Versandt');",
    ],
    'a default title': [
      "const title = input.title || 'Untitled document draft';\nconst isNew = title === 'Untitled document draft';",
      "assert.equal(isNew('Untitled document draft'), true);",
    ],
    'the name of a test': ["if (mode === 'adds a task to the list') x();", "test('adds a task to the list', () => { assert.ok(1); });"],
  };
  for (const [name, [source, body, extra]] of Object.entries(cases)) {
    assert.deepEqual(find(source, { tests: `test('t', async () => {\n${body}\n});`, ...extra }), [], name);
  }
});
