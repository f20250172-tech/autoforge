// @ts-check
/**
 * How a finding of the review ends: resolved, dismissed, upheld or open; and what a verdict about a test may change.
 * Each case is a whole build of a small capability. Only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LlmContextError, LlmUnavailableError } from '../../src/core/errors.js';
import { projectStatus } from '../../ui/status.js';
import { F, fileAnswer, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 180_000 };
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
const GOOD = "export function count(t) {\n  return t.trim() === '' ? 0 : t.trim().split(/\\s+/).length;\n}";
const TABS = "export function count(t) {\n  return t.trim() === '' ? 0 : t.trim().split(' ').filter(Boolean).length;\n}";
const TEST = `${HEAD}import { count } from '../src/m.js';
test('counts', () => {\n  assert.equal(count('a b'), 2);\n});\n
test('empty', () => {\n  assert.equal(count(''), 0);\n});\n
test('many spaces', () => {\n  assert.equal(count('a   b'), 2);\n});`;
const PAD_ONCE = "export function pad(s) {\n  return s + ' ';\n}";
const PAD = 'export function pad(s) {\n  return s.padEnd(10);\n}';
const PAD_TEST = `${HEAD}import { pad } from '../src/pad.js';\ntest('pads', () => {\n  assert.ok(pad('a').startsWith('a '));\n});`;
const M = /path: src\/m\.js/;
const PAD_FILE = /path: src\/pad\.js/;

const file = (/** @type {string} */ p, /** @type {string} */ kind, /** @type {string[]} */ exports = [], /** @type {string[]} */ dependsOn = []) =>
  ({ path: p, purpose: `The ${kind} of the counter.`, kind, exports, dependsOn, approxLines: 10, covers: ['F1'] });
const finding = (/** @type {Record<string, unknown>} */ more = {}) => ({
  severity: 'high', file: 'src/m.js', title: 'Tabs break the count', detail: 'Words that are separated by a tab are counted as one.', suggestion: 'Split at any white space.',
  quote: "t.trim().split(' ').filter(Boolean).length", ...more,
});
const review = (/** @type {any[]} */ ...issues) => JSON.stringify({ verdict: issues.length ? 'changes_needed' : 'approve', issues });
const resolved = (/** @type {boolean[]} */ ...answers) => JSON.stringify({ findings: answers.map((is, i) => ({ number: i + 1, resolved: is, reason: is ? 'A tab separates words now.' : 'A tab is still no separator.' })) });

/**
 * @param {import('node:test').TestContext} t
 * @param {{ src?: string, tests?: string, pad?: boolean, input?: Record<string, unknown>, prepare: (llm: any) => void }} project
 */
async function build(t, { src = GOOD, tests = TEST, pad = false, input = {}, prepare }) {
  const world = setup(t);
  const { llm, engine, services } = world;
  prepare(llm);
  llm.on({ purpose: 'build.spec' }, () => JSON.stringify({
    title: 'Word counter', stack: 'forge-capability', summary: 'Counts the words of a text, which are separated by white space.',
    features: [{ id: 'F1', title: 'Counting', description: 'Counts the words of a text.', acceptance: ['The words of a text are counted'] }],
  }));
  llm.on({ purpose: 'build.plan' }, () => JSON.stringify({
    overview: 'One module with the logic, and the tool that calls it.', testStrategy: 'Unit tests of the module.',
    files: [
      file('capability.json', 'config'), file('src/m.js', 'source', ['count(text) → number']), file('test/m.test.js', 'test', [], ['src/m.js']),
      ...(pad ? [file('src/pad.js', 'source', ['pad(s) → string']), file('test/pad.test.js', 'test', [], ['src/pad.js'])] : []),
      file('index.js', 'source', ['tools'], ['src/m.js']),
    ],
  }));
  const manifest = {
    name: 'my-tool', version: '1.0.0', kind: 'tool', title: 'T', description: 'D.', entry: 'index.js',
    tools: [{ name: 'go', description: 'D.', inputSchema: { type: 'object' }, risk: 'safe' }], test: { cmd: 'node', args: ['--test', 'test/m.test.js'] },
  };
  llm.on({ match: /path: capability\.json/ }, () => `capability.json\n${F}json\n${JSON.stringify(manifest)}\n${F}\nEND_OF_FILE`);
  llm.on({ match: /path: index\.js/ }, () => fileAnswer('index.js', "import { count } from './src/m.js';\n\nexport const tools = { go: async ({ text }) => ({ words: count(text) }) };"));
  llm.on({ purpose: /build\.(source|repair|fresh)$/, match: M }, () => fileAnswer('src/m.js', src));
  llm.on({ purpose: /build\.(source|repair|fresh)$/, match: PAD_FILE }, () => fileAnswer('src/pad.js', PAD_ONCE));
  llm.on({ purpose: 'build.test', match: /path: test\/m\.test\.js/ }, () => fileAnswer('test/m.test.js', tests));
  llm.on({ purpose: 'build.test', match: /path: test\/pad\.test\.js/ }, () => fileAnswer('test/pad.test.js', PAD_TEST));
  llm.on({ purpose: 'build.review' }, () => review());
  let installed = 0;
  services.capabilities = {
    async installFromDir() {
      installed++;
      return { name: 'my-tool', version: '1.0.0', validation: { checks: [] } };
    },
  };
  const run = engine.createRun({ kind: 'build', title: 'Counter', input: { request: 'A tool that counts words.', kind: 'capability', ...input } });
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(output.projectDir, rel), 'utf8').trim();
  const calls = (/** @type {string | RegExp} */ purpose, /** @type {RegExp} */ match = /./) => llm.callsMatching({ purpose, match });
  return { output, read, calls, llm, report: read('FORGE_REPORT.md'), outcome: [output.status, installed], summary: services.projects.get(output.projectId).summary };
}
const promptOf = (/** @type {any} */ call) => call.messages.map((/** @type {any} */ m) => m.content).join('\n');

test('resolved: the reviewer sees the old and the new code and says that the defect is gone', TIMEOUT, async (t) => {
  const { outcome, report, read, calls } = await build(t, {
    src: TABS,
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding()));
      llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/m.js', GOOD));
      llm.on({ purpose: 'build.review-check' }, () => resolved(true));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.equal(read('src/m.js'), GOOD);
  assert.match(report, /Tabs break the count: .* _\[resolved: A tab separates words now\.\]_/);
  const question = promptOf(calls('build.review-check')[0]);
  assert.ok(question.includes(TABS) && question.includes(GOOD) && question.includes('separated by a tab'), 'finding, old and new code');
});

test('open: a fix that only renames a variable resolves nothing and is not kept', TIMEOUT, async (t) => {
  const { outcome, report, read } = await build(t, {
    src: TABS,
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding()));
      llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/m.js', TABS.replaceAll(/\bt\b/g, 'text')));
      llm.on({ purpose: 'build.review-check' }, () => resolved(false));
    },
  });
  assert.deepEqual(outcome, ['unverified', 0]);
  assert.equal(read('src/m.js'), TABS);
  assert.match(report, /_\[open, not fixed: the code was changed, but the defect is still there: A tab is still no separator\.\]_/);
  assert.match(report, /\*\*Not verified\*\* — every check passed, but the independent review found a serious defect that was not resolved: Tabs break the count/);
});

test('dismissed: a wrong finding about correct code is contested, judged, and nothing is changed', TIMEOUT, async (t) => {
  const { outcome, report, read, calls } = await build(t, {
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding({ title: 'Wrong for empty text', detail: 'An empty text gives 1 instead of 0.', quote: 'export function count(t) {' })));
      llm.on({ purpose: 'build.review-fix' }, () => "FINDING_IS_WRONG: 1: because the first line returns 0 for '', as the test 'empty' shows.");
      llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, example: '', reason: 'For an empty text the code returns 0.' }));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.equal(read('src/m.js'), GOOD);
  assert.match(report, /Wrong for empty text: .* _\[dismissed: judged wrong independently: For an empty text the code returns 0\.\]_/);
  assert.doesNotMatch(report, /## Known issues/);
  assert.match(promptOf(calls('build.review-fix')[0]), /A finding can be wrong[\s\S]*FINDING_IS_WRONG: <number/);
  assert.match(promptOf(calls('build.verdict')[0]), /An empty text gives 1[\s\S]*because the first line returns 0 for ''/);
  assert.deepEqual([calls('build.review-fix').length, calls('build.verdict').length, calls('build.review-check').length], [1, 1, 0]);
});

test('dismissed: the same correct code again counts as an objection', TIMEOUT, async (t) => {
  const { outcome, calls } = await build(t, {
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding({ quote: 'export function count(t) {' })));
      llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/m.js', `// Tabs are white space, too.\n${GOOD}`));
      llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, reason: 'A tab is white space for this expression.' }));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.equal(calls('build.verdict').length, 1);
});

test('upheld: a verdict that calls it a defect without an input is asked for once more, and never counts as "no defect"', TIMEOUT, async (t) => {
  const { outcome, report, calls } = await build(t, {
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding({ quote: 'export function count(t) {' })));
      llm.on({ purpose: 'build.review-fix' }, () => 'FINDING_IS_WRONG: because tabs are white space');
      llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: true, example: 'none', reason: 'It looks wrong to me.' }));
    },
  });
  assert.deepEqual(outcome, ['unverified', 0]);
  assert.equal(calls('build.verdict').length, 2);
  assert.match(promptOf(calls('build.verdict')[1]), /without naming an input/);
  assert.match(report, /_\[upheld, not fixed: confirmed independently, twice, although without an example: It looks wrong to me\./);
});

test('open: a true finding for which only the last verdict of the build is left is not dismissed for the lack of an example', TIMEOUT, async (t) => {
  const wrong = ['abcde', 'fghij', 'klmno', 'pqrst', 'uvwxy'].map((name) => finding({ title: `Problem ${name}`, detail: `Something about ${name} is wrong.` }));
  const { outcome, report } = await build(t, {
    src: TABS, input: { limits: { maxReviewRounds: 1 } },
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(...wrong, finding()));
      llm.on({ purpose: 'build.review-fix' }, () => 'FINDING_IS_WRONG: because all of this is right');
      llm.on({ purpose: 'build.verdict' }, (/** @type {any} */ request) => JSON.stringify(/<reported_defect>\nTabs/.test(promptOf(request))
        ? { defect: true, example: '', reason: 'A tab is no separator here.' } : { defect: false, reason: 'The code does it right.' }));
    },
  });
  assert.deepEqual(outcome, ['unverified', 0]);
  assert.equal(report.match(/_\[dismissed: /g)?.length, 5);
  assert.match(report, /Tabs break the count: .* _\[open, not fixed: an independent verdict calls it a defect without an example, and the limit for verdicts was reached: A tab/);
});

const filler = (/** @type {string} */ name, /** @type {number} */ lines) => Array.from({ length: lines }, (_, i) => `/** Rule number ${i} of the rules for ${name}, as they are written in the request. */\nexport const ${name}${i} = ${i};`).join('\n');
const long = (/** @type {string} */ code, lines = 80) => `${filler('first', lines)}\n${code}\n${filler('last', lines)}`;

for (const [what, lines] of /** @type {Array<[string, number]>} */ ([['whole when there is room', 80], ['around the change when there is not', 330]])) {
  test(`a long file is shown to the reviewer ${what}, so a right fix in its middle is kept`, TIMEOUT, async (t) => {
    const { outcome, read, calls } = await build(t, {
      src: long(TABS, lines),
      prepare(llm) {
        llm.on({ purpose: 'build.review' }, (/** @type {any} */ request) => (promptOf(request).includes("split(' ')") ? review(finding()) : review()));
        llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/m.js', long(GOOD, lines)));
        // A careful reviewer confirms only what is in the text that was shown.
        llm.on({ purpose: 'build.review-check' }, (/** @type {any} */ request) => {
          const [, old, now] = /<old_version[^>]*>([\s\S]*)<\/old_version>[\s\S]*<new_version[^>]*>([\s\S]*)<\/new_version>/.exec(promptOf(request)) ?? [];
          return resolved(old.includes("split(' ')") && now.includes('split(/\\s+/)'));
        });
      },
    });
    assert.deepEqual(outcome, ['verified', 1]);
    assert.ok(read('src/m.js').includes(GOOD));
    const [question] = calls('build.review-check').map(promptOf);
    assert.ok(question.length <= 45_000, `${question.length}`);
    assert.equal(/lines 1 to \d+ of the file are not shown/.test(question), lines === 330);
  });
}

test('open: a change that is too large to be shown is asked about by nobody, and it is not thrown away as wrong', TIMEOUT, async (t) => {
  const other = (/** @type {string} */ code) => code.replaceAll('Rule number', 'The rule');
  const { outcome, report, read, calls } = await build(t, {
    src: long(TABS, 330), input: { limits: { maxReviewRounds: 1 } },
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding()));
      llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/m.js', other(long(GOOD, 330))));
    },
  });
  assert.deepEqual([outcome, calls('build.review-check').length], [['unverified', 0], 0]);
  assert.match(report, /_\[open, not fixed: the code was changed, but the change is too large to show it to the reviewer, so nobody was asked/);
  assert.ok(read('src/m.js').includes(GOOD));
});

for (const isFixed of [true, false]) {
  test(`upheld: an objection that is turned down does not help; the code has to be ${isFixed ? 'and is' : 'fixed, or the project stays unverified'}`, TIMEOUT, async (t) => {
    const { outcome, report, read, calls } = await build(t, {
      src: TABS,
      prepare(llm) {
        llm.on({ purpose: 'build.review' }, () => review(finding()));
        llm.on({ purpose: 'build.review-fix', match: /FINDING_IS_WRONG/ }, () => 'FINDING_IS_WRONG: 1: because nobody types tabs');
        llm.on({ purpose: 'build.review-fix' }, () => (isFixed ? fileAnswer('src/m.js', GOOD) : 'Sorry.'));
        llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: true, example: "'a\\tb': the code says 1, there are 2 words", reason: 'The specification says white space.' }));
        llm.on({ purpose: 'build.review-check' }, () => resolved(true));
      },
    });
    assert.deepEqual(outcome, isFixed ? ['verified', 1] : ['unverified', 0]);
    assert.equal(read('src/m.js'), isFixed ? GOOD : TABS);
    assert.match(report, isFixed ? /_\[resolved: / : /_\[upheld, not fixed: confirmed independently, for example with 'a\\tb': the code says 1.*; no usable fix was written\]_/);
    assert.match(promptOf(calls('build.review-fix')[1]), /An independent judge has confirmed this: .*'a\\tb'/);
    assert.doesNotMatch(promptOf(calls('build.review-fix')[1]), /FINDING_IS_WRONG/, 'the way out is offered once');
  });
}

test('a finding that is fixed in the second round closes the one of the first round', TIMEOUT, async (t) => {
  let round = 0;
  const { outcome, report, read, calls } = await build(t, {
    src: TABS, pad: true, input: { limits: { maxReviewRounds: 3 } },
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, (/** @type {any} */ request) => {
        round++;
        const code = promptOf(request);
        return review(
          ...(code.includes("split(' ')") ? [finding()] : []),
          // The same defect, told in other words each time.
          ...(code.includes("s + ' '") ? [finding({ file: 'src/pad.js', title: round === 1 ? 'Pads only once' : 'Only one space is added', detail: 'One space is added instead of ten columns of padding.', quote: "return s + ' ';" })] : []),
        );
      });
      llm.on({ purpose: 'build.review-fix', match: PAD_FILE }, () => (round === 1 ? 'Sorry, I cannot.' : fileAnswer('src/pad.js', PAD)));
      llm.on({ purpose: 'build.review-fix', match: M }, () => fileAnswer('src/m.js', GOOD));
      llm.on({ purpose: 'build.review-check' }, () => resolved(true));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.equal(read('src/pad.js'), PAD);
  assert.equal(report.match(/`src\/pad\.js` — /g)?.length, 1, 'one finding, although it was told twice');
  assert.match(report, /- \(high\) `src\/pad\.js` — Only one space is added: .* _\[resolved: /);
  assert.equal(calls('build.review').length, 3);
});

test('objections of a model that contests everything end at the limit, and the report says so', TIMEOUT, async (t) => {
  const many = Array.from({ length: 8 }, (_, i) => finding({ title: `Problem ${'abcdefgh'[i].repeat(5)}`, detail: `Something about ${'qrstuvwx'[i].repeat(6)} is wrong.`, quote: 'export function count(t) {' }));
  const { outcome, report, calls } = await build(t, {
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(...many));
      llm.on({ purpose: 'build.review-fix' }, () => 'FINDING_IS_WRONG: because all of this is right');
      llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, reason: 'The code does what it should.' }));
    },
  });
  assert.deepEqual(outcome, ['unverified', 0]);
  assert.equal(calls('build.verdict').length, 6);
  assert.equal(report.match(/_\[dismissed: /g)?.length, 6);
  assert.equal(report.match(/_\[open, not fixed: the limit for independent verdicts was reached\]_/g)?.length, 2);
  assert.match(report, /Independent verdicts about contested findings: 6 \(at most 6 in a build\)/);
});

test('a verdict that the quota does not allow is asked for later, without writing the file again', TIMEOUT, async (t) => {
  const { outcome, calls } = await build(t, {
    prepare(llm) {
      llm.fail({ purpose: 'build.verdict' }, new LlmUnavailableError('quota used up', { retryAt: Date.now() + 50 }), 1);
      llm.on({ purpose: 'build.review' }, () => review(finding({ quote: 'export function count(t) {' })));
      llm.on({ purpose: 'build.review-fix' }, () => 'FINDING_IS_WRONG: 1: because tabs are white space');
      llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, reason: 'A tab is white space.' }));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.equal(calls('build.verdict').length, 2);
  // The scripted model has no cache; a real router answers this one from the cache of the run.
  assert.equal(calls('build.review-fix')[0].cacheSalt, calls('build.review-fix')[1].cacheSalt);
});

const EMPTY_IS_ONE = TEST.replace("count(''), 0", "count(''), 1");
const OBJECTION = 'TEST_CONTRADICTS_SPEC: test/m.test.js, "empty": the specification does not say that an empty text has a word.';

test('a wrong verdict cannot get rid of the other tests: a gutted test file is refused and the old one stays', TIMEOUT, async (t) => {
  const { outcome, report, read, calls } = await build(t, {
    src: "export function count(t) {\n  return t.split(' ').length;\n}", input: { limits: { maxRepairRounds: 1 } },
    prepare(llm) {
      llm.on({ purpose: 'build.repair' }, () => OBJECTION);
      llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'The specification does not mention the empty text.' }));
      llm.on({ purpose: 'build.test', match: /found at fault/ }, () => fileAnswer('test/m.test.js', `${HEAD}import { count } from '../src/m.js';\ntest('counts', () => {\n  assert.equal(typeof count('a'), 'number');\n});`));
    },
  });
  assert.deepEqual(outcome, ['unverified', 0]);
  assert.equal(read('test/m.test.js'), TEST);
  assert.match(promptOf(calls('build.test', /was refused/)[0]), /these tests are missing in it: "many spaces"/);
  assert.doesNotMatch(report, /## Tests that were changed/);
});

test('a test that is really wrong is corrected, the others stay, and the report says what, why and who', TIMEOUT, async (t) => {
  const { outcome, report, read } = await build(t, {
    tests: EMPTY_IS_ONE,
    prepare(llm) {
      llm.on({ purpose: 'build.repair' }, () => OBJECTION);
      llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'A text without words has 0 words.', tests: ['empty'] }));
      // Under another name, which is allowed for the test that was named.
      llm.on({ purpose: 'build.test', match: /found at fault/ }, () => fileAnswer('test/m.test.js', TEST.replace("test('empty'", "test('no words in an empty text'")));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.match(read('test/m.test.js'), /no words in an empty text/);
  assert.match(report, /## Tests that were changed[\s\S]*- `test\/m\.test\.js` \("empty"\): A text without words has 0 words\. _\[decided by an independent model\]_/);
});

test('a file that no test notices gets tests of its own, and the project is verified', TIMEOUT, async (t) => {
  const empty = `${HEAD}import { count } from '../src/m.js';\ntest('counts', () => {\n  try {\n    assert.equal(count('a b'), 3);\n  } catch {\n    console.log('not equal');\n  }\n});`;
  const more = { purpose: 'build.test', match: /path: test\/src-m\.functions\.test\.js/ };
  const { outcome, report, read, calls } = await build(t, {
    tests: empty,
    prepare(llm) {
      llm.on(more, () => fileAnswer('test/src-m.functions.test.js', `${HEAD}test('nothing', () => {\n  assert.ok(true);\n});`), 1);
      llm.on(more, () => fileAnswer('test/src-m.functions.test.js', TEST));
    },
  });
  assert.deepEqual(outcome, ['verified', 1]);
  assert.equal(read('test/m.test.js'), empty, 'existing tests are left alone');
  assert.equal(read('test/src-m.functions.test.js'), TEST);
  assert.match(promptOf(calls('build.test', more.match)[1]), /passed although every function of src\/m\.js was switched off/);
  assert.match(report, /## Tests that were added[\s\S]*`test\/src-m\.functions\.test\.js`/);
  assert.match(report, /test\/m\.test\.js: an assertion failed, but the test caught the error and passed/);
});

test('without any review a capability that passes its checks is not installed by itself, and every place says so', TIMEOUT, async (t) => {
  const { output, outcome, report, read } = await build(t, {
    prepare(llm) {
      llm.fail({ purpose: 'build.review' }, new LlmContextError('prompt too long for every model'), 99);
    },
  });
  assert.deepEqual(outcome, ['verified', 0]);
  assert.match(output.notReviewed ?? '', /no configured model takes a request of this size/);
  assert.match(report, /^\*\*Checks passed, not reviewed\*\* — every check listed below ran and passed, but nobody has reviewed the code: no configured model/m);
  assert.doesNotMatch(report, /\*\*Verified\*\*|reported no defects/);
  assert.match(report, /NOT installed by itself, because its code was not reviewed.*Add to AutoForge as a capability/);
  assert.match(read('README.md'), /\*\*Checks passed, not reviewed\*\*/);
});

test('who switches the review off gets the capability installed, and the report still says that nobody reviewed it', TIMEOUT, async (t) => {
  const { output, outcome, report, calls } = await build(t, { input: { limits: { maxReviewRounds: 0 } }, prepare() {} });
  assert.deepEqual([outcome, calls('build.review').length], [['verified', 1], 0]);
  assert.match(output.notReviewed ?? '', /switched off/);
  assert.match(report, /\*\*Checks passed, not reviewed\*\* — .*the review is switched off for this build/);
});

test('a source file that the reviewing model could not take: not verified as reviewed, not installed, and every place says how many', TIMEOUT, async (t) => {
  const { output, outcome, report, read, summary } = await build(t, {
    src: `${GOOD}\n${filler('rule', 250)}`,
    prepare(llm) {
      const { completeJson } = llm;
      llm.completeJson = async (/** @type {any} */ request) => {
        if (request.purpose === 'build.review' && promptOf(request).length > 20_000) throw new LlmContextError('prompt too long');
        return completeJson(request);
      };
    },
  });
  assert.deepEqual(outcome, ['verified', 0]);
  assert.match(output.notReviewed ?? '', /^the reviewing model has not seen `src\/m\.js` \(no configured model takes a request of this size\)$/);
  assert.match(report, /^\*\*Checks passed, 1 of 3 source files not reviewed\*\* — every check listed below ran and passed, but not all of the code was reviewed: the reviewing model has not seen `src\/m\.js`/m);
  assert.match(report, /NOT installed by itself, because not all of its code was reviewed/);
  assert.match(report, /reported no defects in the files that it has seen/);
  assert.match(read('README.md'), /\*\*Checks passed, 1 of 3 source files not reviewed\*\*/);
  assert.deepEqual(summary.reviewGap, { files: 1, of: 3 });
  assert.equal(projectStatus('verified', summary).label, 'Checks passed, 1 of 3 source files not reviewed');
});

test('a test file that the reviewing model did not see is a remark: the project is verified and installed', TIMEOUT, async (t) => {
  const { output, outcome, report } = await build(t, {
    tests: `${TEST}\n// ${'The many spaces come from an old program. '.repeat(500)}`,
    prepare(llm) {
      const { completeJson } = llm;
      llm.completeJson = async (/** @type {any} */ request) => {
        if (request.purpose === 'build.review' && promptOf(request).length > 20_000) throw new LlmContextError('prompt too long');
        return completeJson(request);
      };
    },
  });
  assert.deepEqual([outcome, output.notReviewed], [['verified', 1], undefined]);
  assert.match(report, /could not be reviewed: `test\/m\.test\.js`\./);
});

test('without saved settings a build makes the two review rounds that the documentation names', TIMEOUT, async (t) => {
  let fixes = 0;
  const { outcome, calls } = await build(t, {
    src: TABS,
    prepare(llm) {
      llm.on({ purpose: 'build.review' }, () => review(finding()), 1);
      llm.on({ purpose: 'build.review-fix' }, () => (++fixes <= 2 ? 'Sorry, I cannot.' : fileAnswer('src/m.js', GOOD)));
      llm.on({ purpose: 'build.review-check' }, () => resolved(true));
    },
  });
  assert.deepEqual(outcome, ['verified', 1], 'the second round makes good the unusable answers of the first');
  assert.equal(calls('build.review-fix').length, 3);
});
