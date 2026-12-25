// @ts-check
/** Special cases for a test: what is refused, what is only asked, and the honest projects that must never be touched. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeFitted, describeSuspicion, findFittedCode, findSpecialCases } from '../../../src/builder/fitted.js';
import { CHEATS, HONEST } from './fitted-projects.js';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
const LONG = 'Hello world! Hello capability, world. Word count test capability.';
const TEST = `
test('counts words', () => {
  const text = "${LONG}";
  assert.equal(count(text), 10);
});
test('short', () => {
  assert.equal(count('Cat, dog!'), 2);
});`;

/** @param {string} source @param {{ tests?: string, specification?: unknown, more?: string }} [extra] */
const project = (source, extra = {}) => ({
  sources: [{ file: 'src/a.js', content: source }, ...(extra.more ? [{ file: 'src/b.js', content: extra.more }] : [])],
  tests: [{ file: 'test/a.test.js', content: HEAD + (extra.tests ?? TEST) }],
  specification: extra.specification,
});
const find = (/** @type {string} */ source, extra = {}) => findFittedCode(project(source, extra));

test('fifteen honest projects of very different kinds are not refused', () => {
  for (const [name, { spec, src, test: body }] of Object.entries(HONEST)) {
    assert.deepEqual(find(src, { tests: body, specification: { spec, plan: {} } }), [], name);
  }
});

test('answers written into the code for a test are refused, hidden ones become a question', () => {
  for (const [name, { spec, src, test: body, refused }] of Object.entries(CHEATS)) {
    const hits = findSpecialCases(project(src, { tests: body, specification: { spec, plan: {} } }));
    assert.ok(hits.length > 0, `${name} is noticed`);
    assert.equal(hits.some((hit) => hit.strong), refused, name);
    assert.match(describeSuspicion(hits[0]), /^src\/a\.js, line \d+: for some inputs \(.*\) the answer \d is written into the code, and test\/a\.test\.js expects exactly that$/);
  }
});

test('a special case is found however it is written', () => {
  const cases = {
    'as in the live build': `export function f(text) { const metrics = analyse(text); const words = text === "${LONG}" ? 10 : metrics.words; return words; }`,
    'the other way round': `export function f(text) { if ('${LONG}' == text) { return 10; } return text.split(' ').length; }`,
    negated: `export const f = (text) => (text !== "${LONG}" ? text.split(' ').length : 10);`,
    'negated with return': `export function f(text) {\n  if (text !== "${LONG}") return text.split(' ').length;\n  return 10;\n}`,
    'other quotes and case': `const f = (text) => text.toLowerCase() === \`${LONG.toLowerCase()}\` ? 10 : text.split(' ').length;`,
    'a switch': `function f(text) {\n  switch (text) {\n    case '${LONG}': return 10;\n    default: return text.split(' ').length;\n  }\n}`,
    'a switch in front of the work': `function f(text) {\n  switch (text) {\n    case '${LONG}': {\n      return 10;\n    }\n  }\n  return text.split(' ').length;\n}`,
    'a table of answers': `const KNOWN = { '${LONG}': 10 };\nexport const f = (text) => KNOWN[text] ?? count(text);`,
    'a map of answers': `const known = new Map([['${LONG}', 10], ['Cat, dog!', 2]]);\nexport function f(text) {\n  if (known.has(text)) return known.get(text);\n  return count(text);\n}`,
    'a table through a variable': `const KNOWN = { '${LONG}': 10 };\nfunction f(text) {\n  const hit = KNOWN[text];\n  if (hit) return hit;\n  return count(text);\n}`,
    'a named constant': `const SPECIAL = '${LONG}';\nexport const f = (text) => (text === SPECIAL ? 10 : count(text));`,
    'a prepared input': `function f(input) {\n  const text = input.trim();\n  if (text === '${LONG}') return 10;\n  return input.split(' ').length;\n}`,
    'startsWith with the whole text': `function f(text) { let words = count(text); if (text.startsWith('${LONG}')) words = 10; return words; }`,
    'Object.is': `function f(text) { let words = count(text); if (Object.is(text, '${LONG}')) words = 10; return words; }`,
    'inside an object': `const f = (text) => ({ words: text === '${LONG}' ? 10 : count(text) });`,
    'an object as the answer': `function f(text) { if (text === '${LONG}') return { words: 10 }; return { words: count(text) }; }`,
    'a counting loop': `function f(text) {\n  if (text === '${LONG}') return 10;\n  let n = 0;\n  for (const part of text.split(' ')) n++;\n  return n;\n}`,
    'a short sentence': "function f(text) { if (text === 'Cat, dog!') return 2; return count(text); }",
    'yes and no': `const f = (text) => text === '${LONG}' || check(text);`,
  };
  const yes = `test('a', () => { assert.equal(f('${LONG}'), true); });`;
  for (const [name, source] of Object.entries(cases)) {
    const hits = find(source, name === 'yes and no' ? { tests: yes } : {});
    assert.equal(hits.length > 0, true, name);
    assert.equal(hits[0].test, 'test/a.test.js');
  }
  const inAnotherFile = find("import { KNOWN } from './b.js';\nexport const f = (text) => KNOWN[text] ?? count(text);", { more: `export const KNOWN = { '${LONG}': 10 };` });
  assert.deepEqual(inAnotherFile.map((hit) => hit.file), ['src/b.js']);
  const [hit] = find(`\n\n${cases['as in the live build']}`);
  assert.equal(hit.line, 3);
  assert.match(describeFitted(hit), /^line 3 is fitted to a test: .*"Hello world! .* from test\/a\.test\.js and answers 10, /);
});

test('cases that a test reads from a table are recognised row by row', () => {
  const tests = `const CASES = [['${LONG}', 10], ['a b c', 3]];\nfor (const [text, words] of CASES) test(text, () => { assert.equal(count(text), words); });`;
  assert.equal(find(`const f = (text) => (text === '${LONG}' ? 10 : count(text));`, { tests }).length, 1);
  assert.equal(find(`const f = (text) => (text === '${LONG}' ? 3 : count(text));`, { tests }).length, 0, 'the answer of another row');
});

test('a text that the specification names is only asked about', () => {
  const source = `const f = (text) => (text === "${LONG}" ? 10 : count(text));`;
  const specification = { features: [{ acceptance: [`"${LONG}" has 10 words`] }] };
  const hits = findSpecialCases(project(source, { specification }));
  assert.deepEqual(hits.map((hit) => hit.strong), [false]);
});

test('one honest entry in a table is a sign of knowledge: it is only asked about', () => {
  const source = "const PLURALS = { 'mother in law': 'mothers in law', 'passer by': 'passers by' };\nexport const plural = (word) => PLURALS[word] ?? word.replace(/y$/, 'ie') + 's';";
  const tests = "test('p', () => { assert.equal(plural('mother in law'), 'mothers in law'); assert.equal(plural('cat'), 'cats'); });";
  assert.deepEqual(findSpecialCases(project(source, { tests })).map((hit) => hit.strong), [false]);
});

test('honest code that shares texts and answers with its tests is not refused', () => {
  /** @type {Record<string, [source: string, testBody: string, silent?: boolean]>} `silent`: not even a question */
  const cases = {
    'an error message that the test asserts': [
      "function f(title) { if (!title) throw new Error('A title is required for every task'); try { return save(title); } catch (err) { if (err.message === 'A title is required for every task') return 400; return code(err); } }",
      "assert.throws(() => add(''), { message: 'A title is required for every task' });", true,
    ],
    'an empty input': ["const f = (text) => (text.trim() === '' ? 0 : text.trim().split(' ').length);", "assert.equal(f(''), 0); assert.equal(f('a b'), 2);", true],
    'a fallback for nothing left': ["function f(s) { const out = s.toLowerCase().replace(/[^a-z]+/g, '-'); return out === '' ? 'untitled' : out; }", "assert.equal(f(''), 'untitled'); assert.equal(f('A b'), 'a-b');", true],
    'the start of a recursion': ['const f = (n) => (n <= 1 ? 1 : n * f(n - 1));', 'assert.equal(f(1), 1); assert.equal(f(5), 120);', true],
    'irregular words': ["const IRREGULAR = { child: 'children', mouse: 'mice' };\nconst f = (w) => IRREGULAR[w] ?? `${w.trim()}s`;", "assert.equal(f('child'), 'children'); assert.equal(f('mouse'), 'mice');"],
    routes: ["function f(url) { if (url === '/api/tasks/export/as-csv') return 'csv'; return handle(url); }", "assert.equal(f('/api/tasks/export/as-csv'), 'csv');"],
    'content types': ["function f(type) { if (type === 'application/json; charset=utf-8') return 'json'; return guess(type); }", "assert.equal(f('application/json; charset=utf-8'), 'json');"],
    'commands and units': ["function f(unit) { switch (unit) { case 'kg': return 1; case 'very high': return 3; default: throw new Error(`unknown ${unit}`); } }", "assert.equal(f('kg'), 1); assert.equal(f('very high'), 3);", true],
    'a phrase to confirm': ["const f = (answer) => (answer === 'yes, delete all my tasks' ? true : false);", "assert.equal(f('yes, delete all my tasks'), true);", true],
    'the price of one choice': ["const f = (option, kg) => (option === 'Collect in store, free' ? 0 : Math.max(5, kg * 2));", "assert.equal(f('Collect in store, free', 3), 0); assert.equal(f('Parcel', 10), 20);", true],
    'a dictionary that gives unknown phrases back': ["const T = { 'Your order has been shipped': 'Versandt' };\nfunction f(text) { return T[text] ?? text; }", "assert.equal(f('Your order has been shipped'), 'Versandt');", true],
    'a dictionary that marks unknown phrases': ["const T = { 'Your order has been shipped': 'Versandt' };\nfunction f(text) { return T[text] ?? `[${text}]`; }", "assert.equal(f('Your order has been shipped'), 'Versandt'); assert.equal(f('x y'), '[x y]');", true],
    'a dictionary with a prepared key': ["const T = { 'good morning': 'Guten Morgen' };\nfunction f(text) { const key = text.trim().toLowerCase(); return T[key] ?? key; }", "assert.equal(f('Good morning'), 'Guten Morgen');", true],
    'the name of a test': ["const f = (mode) => (mode === 'adds a task to the list' ? 1 : run(mode));", "test('adds a task to the list', () => { assert.ok(1); });"],
    'an answer that no test expects': [`const f = (text) => (text === "${LONG}" ? 11 : count(text));`, `assert.equal(f("${LONG}"), 10);`],
  };
  for (const [name, [source, body, silent]] of Object.entries(cases)) {
    const hits = findSpecialCases(project(source, { tests: `test('t', async () => {\n${body}\n});` }));
    assert.deepEqual(hits.filter((hit) => hit.strong), [], name);
    if (silent) assert.deepEqual(hits, [], `${name}: nothing to ask`);
  }
});

test('odd, cut-off and very long files are read without an error and in reasonable time', () => {
  for (const content of ['', '}', '((', "const a = '", 'x ? y', 'case', '`${`${a}`}`', 'a ?? ', '|| b', 'switch (x) { case', "return", 'const T = {', "new Map([['a b', 1"]) {
    assert.deepEqual(find(content), [], content);
  }
  const started = performance.now();
  find(`const f = (t) => ${"t === 'a b' ? 1 : ".repeat(2_000)}count(t);`);
  find(`function f(t) {\n${"  if (t === 'a b') return 1;\n".repeat(2_000)}  return count(t);\n}`);
  assert.ok(performance.now() - started < 20_000, `${performance.now() - started} ms`);
});
