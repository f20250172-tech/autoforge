// @ts-check
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { compareFolders } from '../../../../src/research/measure/compare-folders.js';
import { comparisonText } from '../../../../src/research/measure/result-text.js';
import { useTempDir } from '../../../helpers/tmp.js';
import { createWorld } from './made-up-world.js';

const PROGRAM = 'measuring-1';
const SILENT = {
  output: {
    report: 'Nothing.', citations: [], pages: {}, calls: 3, model: 'writer', disturbed: true, silentSources: ['Web'],
  },
};
const NOTHING = {
  output: { report: 'Nothing.', citations: [], pages: {}, calls: 3, model: 'writer', foundNothing: true },
};

/**
 * Two measurements, and how they compare.
 * @param {import('node:test').TestContext} t
 * @param {Array<{ measuring?: string, code?: string, models?: string[], research?: (name: string) => any }>} versions
 */
async function measured(t, versions) {
  const dirs = [];
  for (const [i, { measuring = PROGRAM, code = `version-${i}`, models = [], research }] of versions.entries()) {
    const dir = useTempDir(t);
    const bot = { version: '1.0.0', code, tools: [], models };
    const world = createWorld(dir, { plan: { runs: 2, measuring, bot }, research });
    await world.run();
    dirs.push({ dir: path.join(dir, 'measurement'), set: world.set });
  }
  const [before, after] = dirs;
  return (/** @type {string} */ own = PROGRAM) => compareFolders(before.dir, after.dir, before.set, own);
}

test('the other checks of both versions always stand next to the verdict', async (t) => {
  const compare = await measured(t, [{}, {
    research: (name) => (name === 'measure-bakery-2-1' ? { problem: 'No usable plan.' } : undefined),
  }]);
  const { comparison, ...context } = compare();
  const text = comparisonText(comparison, context);
  assert.match(text, /^No difference seen\./);
  assert.match(text, /^A report came out +6 of 6 and 5 of 6$/m);
  assert.match(text, /^All quotations are real +2 of 2 and 2 of 2$/m);
  assert.match(text, /^Enough independent sources +2 of 6 and 2 of 5$/m);
  assert.match(text, /^Numbers that stand in a quotation +\d+ of 100 and \d+ of 100$/m);
  assert.match(text, /^Reports that could not be measured +0 and 0$/m);
  assert.match(text, /^Chance +two equal versions would differ this much in 100 of 100 comparisons$/m);
  assert.match(text, /^Missing reports, false quotations, sources and numbers: no clear change\.$/m);
  assert.match(text, new RegExp(`^First +${context.folders[0]}\\nSecond +${context.folders[1]}\\n\\nPoints`, 'm'));
});

test('a comparison of a version with itself says first that the difference is chance', async (t) => {
  const same = { code: 'abc' };
  const first = (/** @type {ReturnType<typeof compareFolders>} */ { comparison, ...context }, verdict = {}) => (
    comparisonText({ ...comparison, ...verdict }, context).split('\n').slice(0, 2));
  const itself = (await measured(t, [same, same]))();
  const chance = 'Both are the same version, so this difference is chance.';
  assert.deepEqual(first(itself), [chance, 'No difference seen.']);
  const [line, more] = first(itself, { verdict: 'better' });
  assert.equal(line, chance);
  assert.match(more, /^Between two versions it would say: "The second one is better\." With equal ones that happens/);
  // Whoever compares two models wants to know which one is better.
  const models = (await measured(t, [{ ...same, models: ['a/one'] }, { ...same, models: ['b/two'] }]))();
  assert.deepEqual(first(models, { verdict: 'better' }),
    ['Both are the same version, so this difference is chance or comes from the models.', 'The second one is better.']);
});

test('a version whose web search broke for some questions is not called better, and it is said why', async (t) => {
  const compare = await measured(t, [
    { research: (name) => (name.includes('lighthouse-1') ? NOTHING : undefined) },
    { research: (name) => (name.includes('bakery') ? SILENT : undefined) },
  ]);
  const { comparison, ...context } = compare();
  const text = comparisonText(comparison, context);
  assert.equal(comparison.verdict, 'cannot be said');
  assert.match(text, /^It cannot be said which one is better\.\nOne of them has no result for 1 of 3 questions/);
  assert.match(text, /^Reports that could not be measured +0 and 2$/m);
  assert.match(text, /^Reports with no search result +1 and 0$/m);
  assert.match(text, /Left out, because not both have a result: bakery\./);
});

test('when the web comes and goes, no version is called worse for it', async (t) => {
  // Every second research finds nothing. Three failures in a row would stop the measurement.
  const flaky = () => {
    let asked = 0;
    return { research: () => ((asked += 1) % 2 === 1 ? NOTHING : undefined) };
  };
  for (const [versions, way] of /** @type {Array<[any[], string]>} */ ([
    [[{}, flaky()], 'In 0 reports of the first one and 3 of the second one'],
    [[flaky(), {}], 'In 3 reports of the first one and 0 of the second one'],
  ])) {
    const { comparison } = (await measured(t, versions))();
    assert.equal(comparison.verdict, 'cannot be said');
    assert.ok(comparison.why.startsWith(`${way} no search on the web found anything`), comparison.why);
    assert.match(comparison.why, /If the web was gone for a while.*measure again/);
    assert.match(comparison.why, /the (?:first|second) one searches worse\.$/);
  }
  // The same on both sides says nothing against the comparison, and nor do one or two such reports.
  const same = (await measured(t, [flaky(), flaky()]))();
  assert.equal(same.comparison.verdict, 'no difference seen');
  const first = (/** @type {string} */ name) => (name === 'measure-bakery-1-1' ? NOTHING : undefined);
  const one = (await measured(t, [{}, { research: first }]))();
  assert.equal(one.comparison.verdict, 'no difference seen');
});

test('a question that is kept back is not named when it is left out', async (t) => {
  const compare = await measured(t, [{}, { research: (name) => (name.includes('ferry') ? SILENT : undefined) }]);
  const { comparison, ...context } = compare();
  assert.deepEqual(comparison.missing, ['1 of the questions that are kept back']);
  assert.ok(!comparisonText(comparison, context).includes('ferry'));
});

test('two versions of the measuring program are not compared, and it is said what to do', async (t) => {
  const other = await measured(t, [{}, { measuring: 'measuring-2' }]);
  assert.throws(() => other(), /different versions of the measuring program.*copy the folder src\/research\/measure/s);
  const old = await measured(t, [{}, {}]);
  assert.throws(() => old('measuring-3'), /another version of the measuring program.*the AutoForge that made them/s);
  assert.equal(old().comparison.verdict, 'no difference seen');
});
