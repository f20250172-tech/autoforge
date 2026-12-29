// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { addFindings, canBlock, endOfFinding, isBlocking, isSameFinding, parseObjections, quotedLines } from '../../../src/builder/findings.js';
import { lostTests, testNames } from '../../../src/builder/adjudicate.js';

/** @param {Record<string, unknown>} [more] @returns {any} */
const finding = (more = {}) => ({
  severity: 'high', confirmed: true, file: 'src/a.js', title: 'Tabs break the count', detail: 'Words that are separated by a tab are counted as one word.',
  suggestion: 'Split at white space.', quote: "return t.trim().split(' ').length;", ...more,
});

test('the same defect is recognised in other words and with renamed variables', () => {
  for (const other of [
    finding({ title: 'tabs break the count.' }), finding({ detail: 'Something else entirely.' }),
    finding({ title: 'Tabs break counting', quote: 'x' }), finding({ title: 'Words with a tab in between', quote: "return text.trim().split(' ').length;" }),
  ]) assert.equal(isSameFinding(finding(), other), true, other.title);
});

test('two defects are not taken for one, even in the same line', () => {
  for (const other of [
    finding({ file: 'src/b.js' }), finding({ title: 'Crash without input', detail: 'Calling it with null throws a TypeError.' }),
    finding({ title: 'Empty text gives 1', detail: 'For an empty string the result should be 0.', quote: 'export function count(t) {' }),
  ]) assert.equal(isSameFinding(finding(), other), false, other.title);
});

test('findings of later rounds join the known ones; what was settled opens again only for a reason', () => {
  /** @type {any[]} */
  const known = [];
  addFindings(known, [finding(), finding({ title: 'Crash', detail: 'null throws.', quote: 'x' })], { 'src/a.js': 'one' });
  assert.deepEqual(known.map((i) => [i.title, i.end]), [['Tabs break the count', 'open'], ['Crash', 'open']]);
  assert.equal(known.length, 2);
  /** @type {any[]} */
  const twins = [];
  addFindings(twins, [finding(), finding()], {});
  assert.equal(twins.length, 2, 'two in one answer are two');
  Object.assign(known[0], { end: 'dismissed', judgedCode: 'one', verdicts: 1 });
  addFindings(known, [finding()], { 'src/a.js': 'one' });
  assert.equal(known[0].end, 'dismissed', 'the same code was judged');
  addFindings(known, [finding()], { 'src/a.js': 'two' });
  assert.deepEqual([known.length, known[0].end, known[0].verdicts], [2, 'open', 1], 'other code, and the limit still counts');
  Object.assign(known[0], { end: 'resolved', resolved: true });
  addFindings(known, [finding({ severity: 'low' })], { 'src/a.js': 'three' });
  assert.deepEqual([known[0].end, known[0].resolved, canBlock(known[0])], ['open', false, true], 'a milder word does not make it harmless');
});

test('only open and upheld findings that quote real code block', () => {
  assert.deepEqual(['open', 'upheld', 'resolved', 'dismissed'].map((end) => isBlocking(finding({ end }))), [true, true, false, false]);
  assert.equal(isBlocking(finding({ end: 'open', confirmed: false })), false);
  assert.equal(isBlocking(finding({ end: 'open', severity: 'medium' })), false);
  assert.equal(endOfFinding(finding({ end: 'upheld', why: 'confirmed\nindependently' })), 'upheld, not fixed: confirmed independently');
  assert.equal(endOfFinding(finding({ confirmed: false, end: 'open' })), 'remark only: the code it talks about was not found in that file');
  assert.equal(endOfFinding(finding({ confirmed: false, end: 'open', remark: 'tests decide' })), 'remark only: tests decide', 'nothing is said that was not looked at');
  assert.equal(endOfFinding(finding({ severity: 'low', end: 'open' })), 'noted');
});

test('objections to findings are read in many spellings', () => {
  assert.deepEqual(parseObjections('FINDING_IS_WRONG: 2: because it is right', 3), [{ number: 2, claim: 'because it is right' }]);
  assert.deepEqual(parseObjections('Sure.\n- **FINDING_IS_WRONG**: finding 1: a\nmore\n`FINDING_IS_WRONG: 3. b`\nEND_OF_FILE', 3)?.map((o) => o.number), [1, 3]);
  assert.deepEqual(parseObjections('<think>FINDING_IS_WRONG: 1: x</think>src/a.js', 1), null);
  assert.deepEqual(parseObjections('FINDING_IS_WRONG: because tabs are white space', 2)?.map((o) => o.number), [1, 2]);
  assert.deepEqual(parseObjections('FINDING_IS_WRONG: 1: a\nFINDING_IS_WRONG: 1: b', 2), [{ number: 1, claim: 'a' }]);
  assert.equal(parseObjections('export const a = 1;', 2), null);
});

test('a new version of a test file must hold every test that nobody called wrong', () => {
  const before = "import test, { it } from 'node:test';\n// test('old', () => {});\ntest('one', () => {});\nit(\"two  words\", () => {});\ntest(`case ${n}`, async (t) => { await t.test('inner', () => {}); });\ntest.skip('three', () => {});\nconst x = /a/.test('no test');";
  assert.deepEqual(testNames(before), ['one', 'two words', '`case ${', 'inner', 'three']);
  const after = "test('one', () => {});";
  assert.deepEqual(lostTests(before, after, { reason: 'The test "two words" counts wrongly.', tests: ['three'] }), ['`case ${', 'inner']);
  assert.deepEqual(lostTests(before, before.replace("'one'", '"one"'), { reason: '' }), []);
});

const VALIDATION = { title: 'Missing input validation' };
const inAdd = finding({ ...VALIDATION, detail: 'add takes a number.', quote: "if (typeof name !== 'string') throw new TypeError('name');" });
const inRename = finding({ ...VALIDATION, detail: 'rename leaves holes in the list.', quote: 'next[i] = name;' });

test('a general title does not make one finding of two that quote different code', () => {
  assert.equal(isSameFinding(inAdd, inRename), false);
  assert.equal(isSameFinding(inRename, finding({ ...inRename, quote: 'const next = [...list];\n  next[i]  = name;\n  return next;' })), true, 'more of the same place');
  assert.equal(isSameFinding(inAdd, { ...inRename, confirmed: false }), true, 'a quote that is not in the file tells nothing');
  /** @type {any[]} */
  const known = [];
  addFindings(known, [inAdd], { 'src/a.js': 'one' });
  Object.assign(known[0], { end: 'dismissed', judgedCode: 'one' });
  addFindings(known, [inAdd, inRename], { 'src/a.js': 'one' });
  assert.deepEqual(known.map((i) => [i.quote === inRename.quote, isBlocking(i)]), [[false, false], [true, true]]);
});

test('a settled finding is open again only with code that is in the file now; otherwise its repetition is a remark', () => {
  for (const end of ['resolved', 'dismissed']) {
    /** @type {any[]} */
    const known = [finding({ end, resolved: end === 'resolved', judgedCode: 'one' })];
    // Its code is gone since the fix, and the reviewer repeats the old answer word for word.
    addFindings(known, [finding({ confirmed: false })], { 'src/a.js': 'two' }, [false]);
    assert.deepEqual(known.map((i) => [i.end, isBlocking(i)]), [[end, false], ['open', false]]);
    assert.match(endOfFinding(known[1]), /^remark only/);
    addFindings(known, [finding({ quote: "return t.split('\\n').length;" })], { 'src/a.js': 'two' }, [false, false]);
    assert.deepEqual([known[0].end, known[0].quote, isBlocking(known[0])], ['open', "return t.split('\\n').length;", true], 'the defect is back in other code');
  }
  /** @type {any[]} */
  const open = [finding({ end: 'open' })];
  addFindings(open, [finding({ confirmed: false, severity: 'low' })], {}, [true]);
  assert.deepEqual([open.length, isBlocking(open[0])], [1, true], 'one that nobody settled stays serious');
});

test('the lines of quoted code are found whatever its layout, also with parts left out', () => {
  const code = 'a();\nif (x) {\n  save(x);\n}\nb();\nsave(x);\n';
  assert.deepEqual(quotedLines(finding({ quote: 'if (x) { save(x); }' }), code), [2, 3, 4]);
  assert.deepEqual(quotedLines(finding({ quote: 'if (x) {...save(x);' }), code), [2, 3, 6]);
  assert.deepEqual(quotedLines(finding({ quote: 'nothing(like, this);' }), code), []);
});
