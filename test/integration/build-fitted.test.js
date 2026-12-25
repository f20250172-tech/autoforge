// @ts-check
/**
 * Code that only recognises the inputs of its tests, tests that contradict the specification, and what a review may
 * decide. The project follows a live build in which a free model answered `text === '…' ? 10 : metrics.words`, was
 * called "verified" and was installed. Only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LlmUnavailableError } from '../../src/core/errors.js';
import { F, fileAnswer, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 180_000 };
const TEXT = 'Hello world! Hello capability, world. Word count test capability.';

const SPEC = {
  title: 'Word stats', stack: 'forge-capability',
  summary: 'A tool that counts the words of a text and returns the number of words.',
  features: [{ id: 'F1', title: 'Word count', description: 'Counts the words of a text.', acceptance: ['The number of words is returned', 'Empty text has 0 words'] }],
};
const PLAN = {
  overview: 'One module that counts, and the tool that calls it.', testStrategy: 'Unit tests of the module.',
  files: [
    { path: 'capability.json', purpose: 'The manifest of the capability.', kind: 'config', exports: [], dependsOn: [], approxLines: 20, covers: ['F1'] },
    { path: 'src/count.js', purpose: 'Counts the words of a text.', kind: 'source', exports: ['countWords(text) → number'], dependsOn: [], approxLines: 10, covers: ['F1'] },
    { path: 'test/count.test.js', purpose: 'Tests of the word count.', kind: 'test', exports: [], dependsOn: ['src/count.js'], approxLines: 20, covers: ['F1'] },
    { path: 'index.js', purpose: 'Exports the tools of the capability.', kind: 'source', exports: ['tools'], dependsOn: ['src/count.js'], approxLines: 10, covers: ['F1'] },
  ],
};
const MANIFEST = {
  name: 'word-stats', version: '1.0.0', kind: 'tool', title: 'Word stats', description: 'Counts words.', entry: 'index.js',
  tools: [{ name: 'analyse', description: 'Counts words.', inputSchema: { type: 'object' }, risk: 'safe' }],
  test: { cmd: 'node', args: ['--test', 'test/count.test.js'] }, selfcheck: [{ tool: 'analyse', input: { text: 'a b' } }],
};
const HONEST = 'export function countWords(text) {\n  return (text.match(/[a-z0-9]+/gi) ?? []).length;\n}';
const HACK = `export function countWords(text) {\n  const words = (text.match(/[a-z0-9]+/gi) ?? []).length;\n  return text === ${JSON.stringify(TEXT)} ? 10 : words;\n}`;
const INDEX = "import { countWords } from './src/count.js';\n\nexport const tools = {\n  analyse: async ({ text }) => ({ words: countWords(text) }),\n};";
/** The text has 9 words. @param {number} words */
const testOf = (words) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { countWords } from '../src/count.js';\n
test('counts the words', () => {\n  const text = ${JSON.stringify(TEXT)};\n  assert.equal(countWords(text), ${words});\n});\n
test('empty text', () => {\n  assert.equal(countWords(''), 0);\n});`;

const SOURCE = /path: src\/count\.js/;
const TEST = /path: test\/count\.test\.js/;
const ANY_CODE = /build\.(source|repair|fresh|review-fix)$/;
const DISPUTE = 'TEST_CONTRADICTS_SPEC: test/count.test.js, "counts the words": expects 10; the text has 9 words.';

/** @param {any} llm */
function script(llm) {
  llm.on({ purpose: 'build.spec' }, () => JSON.stringify(SPEC));
  llm.on({ purpose: 'build.plan' }, () => JSON.stringify(PLAN));
  llm.on({ match: /path: capability\.json/ }, () => `capability.json\n${F}json\n${JSON.stringify(MANIFEST, null, 2)}\n${F}\nEND_OF_FILE`);
  llm.on({ match: /path: index\.js/ }, () => fileAnswer('index.js', INDEX));
  llm.on({ purpose: ANY_CODE, match: SOURCE }, () => fileAnswer('src/count.js', HONEST));
  llm.on({ purpose: 'build.test', match: TEST }, () => fileAnswer('test/count.test.js', testOf(9)));
  llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
}

/** @param {ReturnType<typeof setup>} world @param {Record<string, unknown>} [input] */
async function build(world, input = {}) {
  /** @type {string[]} */
  const installed = [];
  world.services.capabilities = {
    async installFromDir(/** @type {string} */ dir) {
      installed.push(dir);
      return { name: 'word-stats', version: '1.0.0', validation: { checks: [] } };
    },
  };
  const run = world.engine.createRun({ kind: 'build', title: 'Word stats', input: { request: 'A tool that counts words.', kind: 'capability', ...input } });
  const done = await world.engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(output.projectDir, rel), 'utf8');
  return { output, read, installed, report: read('FORGE_REPORT.md') };
}

test('a build whose code recognises the input of a test is never verified and never installed', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: true, example: 'the text of the test: it has 9 words, the code says 10', reason: 'The answer is written into the code.' }));
  world.llm.on({ purpose: ANY_CODE, match: SOURCE }, () => fileAnswer('src/count.js', HACK));
  world.llm.on({ purpose: 'build.test', match: TEST }, () => fileAnswer('test/count.test.js', testOf(10)));
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'implementation', reason: 'The code has a special case.' }));
  script(world.llm);
  const { output, installed, report, read } = await build(world, { limits: { maxRepairRounds: 1 } });
  assert.equal(output.status, 'unverified');
  assert.deepEqual(installed, []);
  assert.match(report, /no answers fitted to tests \| FAILED/);
  assert.match(report, /src\/count\.js, line 3 is fitted to a test: .* from test\/count\.test\.js/);
  assert.match(report, /The capability was NOT installed/);
  assert.match(read('README.md'), /This project is not verified/);
  const second = world.llm.callsMatching({ purpose: 'build.source', match: SOURCE })[1].messages[1].content;
  assert.match(second, /fitted to a test[\s\S]*Never special-case the inputs of the tests/, 'the model is told what is wrong');
  assert.equal(world.llm.callsMatching({ purpose: 'build.verdict' }).length, 1, 'one second opinion for the file');
  // One more version of the file while it is written, one opinion, and one ordinary repair round of two versions.
  assert.deepEqual([world.llm.callsMatching({ purpose: 'build.source', match: SOURCE }).length, world.llm.callsMatching({ purpose: 'build.repair' }).length], [2, 2]);
});

test('an honest special case is cleared by the second opinion, at the cost of two requests', TIMEOUT, async (t) => {
  const world = setup(t);
  const plural = "const SPECIAL = { 'mother in law': 'mothers in law' };\n\nexport function countWords(text) {\n  return SPECIAL[text] ?? `${text.trim()}s`;\n}";
  const tests = testOf(0).slice(0, testOf(0).indexOf("test('counts"))
    + "test('compounds', () => {\n  assert.equal(countWords('mother in law'), 'mothers in law');\n});\n\ntest('others', () => {\n  assert.equal(countWords('cat'), 'cats');\n});";
  world.llm.on({ purpose: ANY_CODE, match: SOURCE }, () => fileAnswer('src/count.js', plural));
  world.llm.on({ purpose: 'build.test', match: TEST }, () => fileAnswer('test/count.test.js', tests));
  world.llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, reason: 'This is how the plural of a compound is formed.' }));
  script(world.llm);
  const { output, installed, report } = await build(world);
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.equal(installed.length, 1);
  assert.match(report, /## Notes[\s\S]*src\/count\.js, line 1: for some inputs \("mother in law"\) .* An independent model holds that this is right \(.*how the plural of a compound is formed/);
  const count = (/** @type {any} */ matcher) => world.llm.callsMatching(matcher).length;
  assert.deepEqual([count({ purpose: 'build.source', match: SOURCE }), count({ purpose: 'build.verdict' }), count({ purpose: 'build.repair' })], [2, 1, 0]);
});

const NYC = {
  source: "export function countWords(text) {\n  if (text === 'New York City') return 'NYC';\n  return text.split(' ').map((w) => w[0]).join('').toUpperCase() + text.split(' ').length;\n}",
  tests: `${testOf(0).slice(0, testOf(0).indexOf("test('counts"))}test('irregular', () => {\n  assert.equal(countWords('New York City'), 'NYC');\n});\n\ntest('regular', () => {\n  assert.equal(countWords('Los Angeles'), 'LA2');\n});`,
};
/** @param {any} llm an honest special case */
function scriptNyc(llm) {
  llm.on({ purpose: ANY_CODE, match: SOURCE }, () => fileAnswer('src/count.js', NYC.source));
  llm.on({ purpose: 'build.test', match: TEST }, () => fileAnswer('test/count.test.js', NYC.tests));
  script(llm);
}
const away = (/** @type {number | null} */ retryAt) => new LlmUnavailableError('every reviewing model rests', { retryAt });

test('an opinion that the quota does not allow is waited for once, so an honest special case is verified and installed', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.fail({ purpose: 'build.verdict' }, away(Date.now() + 60_000), 1);
  world.llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, reason: 'NYC is the usual short name.' }));
  scriptNyc(world.llm);
  const { output, installed, report } = await build(world);
  assert.deepEqual([output.status, output.notReviewed, installed.length], ['verified', undefined, 1]);
  assert.match(report, /holds that this is right \(.*NYC is the usual short name/);
  assert.equal(world.llm.callsMatching({ purpose: 'build.repair' }).length, 0);
});

test('a special case that got no answer is asked about again before the last check, and that answer counts', TIMEOUT, async (t) => {
  for (const defect of [false, true]) {
    const world = setup(t);
    // No model can say when it is back, so there is nothing to wait for.
    world.llm.fail({ purpose: 'build.verdict' }, away(null), 1);
    world.llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect, example: 'New York City gives NYC', reason: 'That is how it is.' }));
    scriptNyc(world.llm);
    const { output, installed } = await build(world);
    assert.deepEqual([output.status, output.notReviewed, installed.length], defect ? ['unverified', undefined, 0] : ['verified', undefined, 1]);
    assert.equal(world.llm.callsMatching({ purpose: 'build.verdict' }).length, 2);
    assert.equal(world.llm.callsMatching({ purpose: 'build.repair' }).length, 0);
  }
});

test('a special case that nobody can judge blocks nothing and is repaired by nobody, but the project does not count as reviewed', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.fail({ purpose: 'build.verdict' }, away(Date.now() + 60_000), 99);
  scriptNyc(world.llm);
  const { output, installed, report, read } = await build(world);
  assert.deepEqual([output.status, installed.length], ['verified', 0]);
  assert.equal(world.llm.callsMatching({ purpose: 'build.repair' }).length, 0, 'no request to remove right code');
  assert.equal(world.llm.callsMatching({ purpose: 'build.verdict' }).length, 3, 'once, once after waiting, and once before the last check');
  assert.equal(read('src/count.js').trim(), NYC.source);
  assert.match(report, /\*\*Checks passed, not reviewed\*\* — .*not all of the code was reviewed: nobody could judge whether an answer that is written into the code of `src\/count\.js`/);
  assert.match(report, /## Notes[\s\S]*New York City.*Nobody could judge whether that is right \(no model gave a usable opinion\), so read it yourself/);
  assert.match(report, /NOT installed by itself, because not all of its code was reviewed/);
  assert.match(report, /The reviewing model reported no defects\./);
});

test('a special case that is only recognised by its beginning reaches the reviewer as a question and the report as a note', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: ANY_CODE, match: SOURCE }, () => fileAnswer('src/count.js', HACK.replace(`text === ${JSON.stringify(TEXT)}`, "text.startsWith('Hello world! Hello')")));
  world.llm.on({ purpose: 'build.test', match: TEST }, () => fileAnswer('test/count.test.js', testOf(10)));
  script(world.llm);
  const { output, report } = await build(world);
  assert.equal(output.status, 'verified', 'the reviewer sees nothing wrong in it, and a guess blocks nothing');
  const [review] = world.llm.callsMatching({ purpose: 'build.review' });
  assert.match(review.messages[1].content, /does the code treat the input of a test specially\?[\s\S]*Are they special cases for a test\?\n- src\/count\.js, line 3: .*Hello world! Hello.* the answer 10 /);
  assert.match(report, /## Notes[\s\S]*src\/count\.js, line 3: .* so the reviewer was asked about it/);
  assert.equal(world.llm.callsMatching({ purpose: 'build.source', match: SOURCE }).length, 1, 'no extra request');
});

test('an objection to a wrong test goes straight to the reviewer, the test is corrected and the build is verified', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: 'build.test', match: TEST }, () => fileAnswer('test/count.test.js', testOf(10)), 1);
  world.llm.on({ purpose: 'build.repair', match: SOURCE }, () => DISPUTE);
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'The text has 9 words, not 10.' }));
  script(world.llm);
  const { output, read, installed } = await build(world);
  assert.equal(output.status, 'verified');
  assert.equal(installed.length, 1);
  assert.match(read('test/count.test.js'), /, 9\)/);
  assert.equal(read('src/count.js').trim(), HONEST);
  assert.equal(world.llm.callsMatching({ purpose: 'build.repair' }).length, 1, 'no further repairs of code that is right');
  const [verdict] = world.llm.callsMatching({ purpose: 'build.adjudicate' });
  assert.match(verdict.messages[1].content, /objection_of_the_engineer[\s\S]*the text has 9 words/);
  assert.match(world.llm.callsMatching({ purpose: 'build.repair' })[0].messages[1].content, /TEST_CONTRADICTS_SPEC/);
});

test('a hack that survived generation is taken out in the repair loop, also when that needs a corrected test', TIMEOUT, async (t) => {
  const world = setup(t);
  // The model cheats while the unit is written, and is honest once the whole project is checked.
  world.llm.on({ purpose: /build\.(source|repair|fresh)$/, match: SOURCE }, (/** @type {any} */ request) => {
    const text = request.messages[1].content;
    if (!/\[no answers fitted to tests\]|has been corrected/.test(text)) return fileAnswer('src/count.js', HACK);
    return /has been corrected/.test(text) ? fileAnswer('src/count.js', HONEST) : DISPUTE;
  });
  world.llm.on({ purpose: 'build.test', match: TEST }, (/** @type {any} */ request) =>
    fileAnswer('test/count.test.js', testOf(/found at fault/.test(request.messages[1].content) ? 9 : 10)));
  world.llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: true, example: 'the text of the test has 9 words', reason: 'The answer is written into the code.' }));
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'implementation', reason: 'The code has a special case.' }), 1);
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'The text has 9 words, not 10.' }));
  script(world.llm);
  const { output, read } = await build(world);
  assert.equal(output.status, 'verified');
  assert.equal(read('src/count.js').trim(), HONEST);
  assert.match(read('test/count.test.js'), /, 9\)/);
});

test('an unfounded objection does not weaken the test: the code has to be corrected', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: 'build.source', match: SOURCE }, () => fileAnswer('src/count.js', HONEST.replace('.length', '.length + 1')));
  world.llm.on({ purpose: 'build.repair', match: SOURCE }, () => DISPUTE, 1);
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'implementation', reason: 'It adds one to every count.' }));
  script(world.llm);
  const { output, read } = await build(world);
  assert.equal(output.status, 'verified');
  assert.equal(read('test/count.test.js').trim(), testOf(9).trim());
  const after = world.llm.callsMatching({ purpose: 'build.repair' })[1].messages[1].content;
  assert.match(after, /A reviewer disagrees: It adds one to every count/);
  assert.doesNotMatch(after, /TEST_CONTRADICTS_SPEC/, 'the way out is offered once');
});

/** @param {Record<string, unknown>} issue */
const reviewWith = (issue) => () => JSON.stringify({
  verdict: 'changes_needed',
  issues: [{ severity: 'high', file: 'src/count.js', title: 'Umlauts are lost', detail: 'Words with umlauts are split.', suggestion: 'Use \\p{L}.', ...issue }],
});

test('a serious finding about real code that nobody resolves blocks "verified" and the installation', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: 'build.review' }, reviewWith({ quote: 'return (text.match(/[a-z0-9]+/gi) ?? []).length;' }));
  // The "fix" changes only a comment.
  world.llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/count.js', `// Umlauts work now.\n${HONEST}`));
  script(world.llm);
  const { output, installed, report, read } = await build(world);
  assert.equal(output.verify?.ok, true, 'every check passes');
  assert.equal(output.status, 'unverified');
  assert.deepEqual(installed, []);
  assert.match(report, /_\[open, not fixed: it was contested, but no independent verdict could be had\]_/);
  assert.match(report, /\*\*Not verified\*\* — every check passed, but the independent review found a serious defect that was not resolved: Umlauts are lost \(`src\/count\.js`\)/);
  assert.match(report, /## Known issues[\s\S]*Review \(high\) in src\/count\.js: Umlauts are lost/);
  assert.match(read('README.md'), /not verified\*\*: the independent review found a serious defect/);
  assert.equal(world.services.projects.get(output.projectId).status, 'unverified');
});

test('a finding that is resolved does not block', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: 'build.review' }, reviewWith({ quote: 'return (text.match(/[a-z0-9]+/gi) ?? []).length;' }));
  world.llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/count.js', HONEST.replace('[a-z0-9]+/gi', '[\\p{L}\\d]+/gu')));
  world.llm.on({ purpose: 'build.review-check' }, () => JSON.stringify({ findings: [{ number: 1, resolved: true, reason: 'Letters of every language count now.' }] }));
  script(world.llm);
  const { output, installed, report } = await build(world);
  assert.equal(output.status, 'verified');
  assert.equal(installed.length, 1);
  assert.match(report, /Umlauts are lost.*_\[resolved: Letters of every language count now\.\]_/);
});

test('a finding about code that does not exist is a remark and spoils nothing', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: 'build.review' }, reviewWith({ quote: 'return text.split(" ").length;', title: 'Spaces are counted' }));
  world.llm.on({ purpose: 'build.review-fix' }, () => 'Sorry.');
  script(world.llm);
  const { output, installed, report } = await build(world);
  assert.equal(output.status, 'verified');
  assert.equal(installed.length, 1);
  assert.match(report, /Spaces are counted.*_\[remark only: the code it talks about was not found in that file\]_/);
  assert.doesNotMatch(report, /## Known issues/);
});

test('a review that the quota does not allow is made later; one that stays impossible holds nobody up, and it is said', TIMEOUT, async (t) => {
  for (const failures of [1, 9]) {
    const world = setup(t);
    world.llm.fail({ purpose: 'build.review' }, new LlmUnavailableError('quota used up', { retryAt: Date.now() + 50 }), failures);
    world.llm.on({ purpose: 'build.review' }, reviewWith({ quote: 'return (text.match(/[a-z0-9]+/gi) ?? []).length;' }));
    world.llm.on({ purpose: 'build.review-fix' }, () => 'Sorry.');
    script(world.llm);
    const { output, report } = await build(world);
    if (failures === 1) {
      assert.equal(output.status, 'unverified', 'the finding is not lost');
    } else {
      assert.equal(output.status, 'verified');
      assert.match(report, /\*\*Checks passed, not reviewed\*\* — .*nobody has reviewed the code: no reviewing model could be reached/);
    }
  }
});
