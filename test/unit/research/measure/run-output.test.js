// @ts-check
/**
 * Whole runs of the real bot in a made-up world, handed over to the checks. When the form of its result changes, this
 * is where it shows.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ForgeError } from '../../../../src/core/errors.js';
import { createEventBus } from '../../../../src/core/events.js';
import { finishResearch } from '../../../../src/research/measure/bot.js';
import { checkByCode } from '../../../../src/research/measure/code-checks.js';
import { runOutput } from '../../../../src/research/measure/run-output.js';
import { LANGUAGES } from '../../../../src/research/deep/phrases.js';
import { COPIES, LIST, VIADUCT } from '../deep/stories.js';
import { createWorld } from '../deep/world.js';

/** @param {ReturnType<typeof createWorld>} world @returns {any} */
const servicesOf = ({ engine, kb, db, clock }) => ({ engine, research: kb, db, clock, bus: createEventBus() });

/**
 * @param {import('node:test').TestContext} t
 * @param {import('../deep/world.js').Story} story
 */
async function measured(t, story) {
  const world = createWorld(t, story);
  const result = await finishResearch(servicesOf(world), world.create({ collection: 'measure-x-1-1' }));
  assert.ok('output' in result, JSON.stringify(result));
  return { world, output: result.output, checks: checkByCode(result.output, story.question) };
}

test('a real research hands over everything the checks need, and its evidence is real', async (t) => {
  const { output, checks } = await measured(t, VIADUCT);
  assert.ok(output.citations.length >= 2);
  for (const { url, quote } of output.citations) assert.ok(output.pages[url] && quote, url);
  assert.deepEqual(checks.problems, []);
  assert.deepEqual(checks.citationsExist, { good: output.citations.length, of: output.citations.length });
  assert.deepEqual(checks.quotesReal, checks.citationsExist);
  assert.deepEqual(checks.unprovenNumbers, []);
  assert.ok(checks.independentSources >= 2);
  assert.ok(output.calls > 0);
  assert.equal(typeof output.model, 'string');
  assert.deepEqual([output.silentSources, output.disturbed, output.foundNothing], [[], false, false]);
});

test('the report that a judge sees does not hold the list of quotations, nor how it was made', async (t) => {
  const { output } = await measured(t, VIADUCT);
  assert.ok(!/## (The evidence|How this was made)/.test(output.report));
  assert.match(output.report, /2,310 metres/);
  assert.ok(!/## How sure is this\?/.test(output.statements ?? ''));
  assert.match(output.statements ?? '', /2,310 metres/);
});

/** @param {string} markdown a report @returns {string} with the headings that a German one has */
function withGermanHeadings(markdown) {
  const { en, de } = LANGUAGES;
  return Object.entries(en.headings).reduce((text, [key, heading]) => (
    text.replace(`## ${heading}\n`, `## ${de.headings[/** @type {keyof typeof en.headings} */ (key)]}\n`)), markdown);
}

test('the parts of a German report are found as well', async (t) => {
  const world = createWorld(t, LIST);
  const run = /** @type {any} */ (structuredClone(await world.engine.runToCompletion(world.create())));
  const answerMd = withGermanHeadings(run.output.answerMd);
  assert.match(answerMd, /^## Wie sicher ist das\?$.*^## Die Belege$.*^## Wie dieser Bericht entstand$/ms);
  const { report, statements = '' } = runOutput({ ...run, output: { ...run.output, answerMd } }, servicesOf(world));
  assert.doesNotMatch(report, /^## (Die Belege|Wie dieser Bericht entstand)/m);
  assert.match(report, /^## Wie sicher ist das\?/m);
  assert.doesNotMatch(statements, /^## (Wie sicher ist das|Was wir nicht gefunden haben)/m);
  assert.match(statements, /Nordhuk/);
});

test('a page that an earlier research had stored was opened by this one, too', async (t) => {
  const world = createWorld(t, VIADUCT);
  const [first, second] = [1, 2].map(() => world.create({ collection: 'shared' }));
  await world.engine.runToCompletion(first);
  const run = /** @type {any} */ (await world.engine.runToCompletion(second));
  const output = runOutput(run, servicesOf(world));
  assert.ok(run.output.pages.length > 0 && output.citations.length > 0);
  for (const { url } of run.output.pages) assert.ok(output.pages[url]?.length > 0, url);
  const { citationsExist, quotesReal } = checkByCode(output, VIADUCT.question);
  assert.deepEqual([citationsExist.good, quotesReal.good], [citationsExist.of, quotesReal.of]);
});

test('a research from before the list of opened pages can still be measured', async (t) => {
  const world = createWorld(t, VIADUCT);
  const run = /** @type {any} */ (structuredClone(await world.engine.runToCompletion(world.create())));
  delete run.output.pages;
  const { quotesReal } = checkByCode(runOutput(run, servicesOf(world)), VIADUCT.question);
  assert.ok(quotesReal.of > 0 && quotesReal.good === quotesReal.of);
});

test('one text in three papers is one source', async (t) => {
  const { output, checks } = await measured(t, COPIES);
  assert.ok(output.citations.length > 0);
  assert.equal(checks.independentSources, 1);
});

test('a quotation that was changed after the research is found', async (t) => {
  const world = createWorld(t, VIADUCT);
  const id = world.create({ collection: 'measure-x-1-1' });
  const run = /** @type {any} */ (structuredClone(await world.engine.runToCompletion(id)));
  run.output.citations[0].quote = 'The viaduct is 2,410 metres long';
  const { checks } = { checks: checkByCode(runOutput(run, servicesOf(world)), VIADUCT.question) };
  assert.equal(checks.quotesReal.good, checks.quotesReal.of - 1);
});

test('pages of another research are not taken for pages of this one', async (t) => {
  const world = createWorld(t, VIADUCT);
  const run = /** @type {any} */ (structuredClone(await world.engine.runToCompletion(world.create())));
  assert.throws(() => runOutput({ ...run, output: { ...run.output, answerMd: '# Only a title' } }, servicesOf(world)),
    /no part "The evidence"/);
  const other = runOutput({ ...run, id: 'run_other', output: { ...run.output, pages: [] } }, servicesOf(world));
  assert.deepEqual(other.pages, {});
  assert.throws(() => runOutput({ ...run, output: { answerMd: 'x' } }, servicesOf(world)), /can be measured/);
});

test('when no source on the web works, the research is marked as disturbed', async (t) => {
  const { output } = await measured(t, { ...VIADUCT, finds: () => { throw new Error('no connection'); } });
  assert.equal(output.disturbed, true);
  assert.equal(output.silentSources?.length, 1);
});

test('when the web works and has nothing, that counts', async (t) => {
  const { output } = await measured(t, { ...VIADUCT, finds: () => [] });
  assert.deepEqual([output.disturbed, output.foundNothing, output.citations], [false, true, []]);
  assert.equal(output.openedNothing, false, 'no page was asked for');
});

test('when the search works and no page can be opened, the research came to nothing', async (t) => {
  const noPages = Object.fromEntries(Object.keys(VIADUCT.pages)
    .map((url) => [url, new ForgeError('fetch failed', { code: 'E_FETCH' })]));
  let searches = 0;
  for (const story of [
    { ...VIADUCT, pages: noPages },
    { ...VIADUCT, finds: () => ['https://gone.example/1', 'https://gone.example/2'] },
    // The internet goes away between the first search and the first page.
    {
      ...VIADUCT, pages: noPages,
      finds() {
        if ((searches += 1) > 1) throw new Error('no connection');
        return Object.keys(VIADUCT.pages);
      },
    },
  ]) {
    const { output } = await measured(t, story);
    assert.deepEqual([output.openedNothing, output.foundNothing, output.disturbed], [true, false, false]);
    assert.deepEqual(output.silentSources, ['Page reader']);
  }
});

test('a report that quotes what a source gave by itself did not come to nothing', async (t) => {
  const world = createWorld(t, VIADUCT);
  const run = /** @type {any} */ (structuredClone(await world.engine.runToCompletion(world.create())));
  assert.equal(runOutput(run, servicesOf(world)).openedNothing, false);
  const reader = run.output.report.sources.find((/** @type {any} */ { tool }) => tool === 'builtin.page');
  reader.results = 0;
  const { openedNothing, silentSources } = runOutput(run, servicesOf(world));
  assert.deepEqual([openedNothing, silentSources], [false, ['Page reader']]);
});

/* ───────────── two texts for one address ───────────── */

const [ROADS] = Object.keys(VIADUCT.pages);
const NEW_PAGE = 'The Marbeck Viaduct has a new page. With 2,310 metres it is the longest of the coast road. The '
  + 'bridge was opened on 14 June 1987 after five years of work. People who live in the valley may use the path below.';
const SUMMARY = 'Summary. This paper about the Marbeck Viaduct reports a length of 2,310 metres and describes how the '
  + 'office for roads inspects the bearings. The authors compared the deck with the old drawings of the engineer.';

/** @type {Array<[string, import('../deep/world.js').Story, object]>} */
const TWO_TEXTS = [
  ['a page that changed between two links to it', {
    ...VIADUCT,
    pages: {
      [ROADS]: VIADUCT.pages[ROADS],
      'https://short.example/v': { url: ROADS, title: 'Marbeck Viaduct', text: NEW_PAGE },
    },
  }, {}],
  ['the summary that a tool gives, and the page', {
    ...VIADUCT,
    pages: { 'https://doi.org/10.1000/marbeck': { url: ROADS, ...VIADUCT.pages[ROADS] } },
    facts: [...VIADUCT.facts, {
      says: 'reports a length of 2,310 metres', asked: /length|How long/, value: '2,310', unit: 'metres',
      claim: 'The Marbeck Viaduct has a length of 2,310 metres.',
    }],
  }, {
    tools: [{
      name: 'paper-finder', offers: { role: 'research.search' },
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      run: async () => ({ results: [{ title: 'Marbeck Viaduct', url: ROADS, snippet: '', text: SUMMARY }] }),
    }],
  }],
];

for (const [name, story, options] of TWO_TEXTS) {
  // Which of the two texts is stored last is a matter of chance, so one good run would prove nothing.
  test(`a real quotation is never called false because of ${name}`, async (t) => {
    let hasTwoTexts = false;
    for (let i = 0; i < 8; i += 1) {
      const world = createWorld(t, story, options);
      const result = await finishResearch(servicesOf(world), world.create({ collection: 'measure-x-1-1' }));
      assert.ok('output' in result, JSON.stringify(result));
      const { pages } = result.output;
      hasTwoTexts ||= Object.values(pages).some((texts) => texts.length > 1);
      assert.deepEqual(checkByCode(result.output, story.question).problems, []);
    }
    assert.ok(hasTwoTexts, 'the made-up world gives one address two texts');
  });
}

test('the text that a citation names comes first', async (t) => {
  const [, story, options] = TWO_TEXTS[0];
  const world = createWorld(t, story, options);
  const id = world.create({ collection: 'measure-x-1-1' });
  const run = /** @type {any} */ (await world.engine.runToCompletion(id));
  const { pages, citations } = runOutput(run, servicesOf(world));
  for (const [i, { url }] of citations.entries()) {
    const texts = /** @type {string[]} */ (pages[url]);
    assert.ok(texts.includes(world.kb.getSource(run.output.citations[i].sourceId)?.text ?? 'none'), url);
  }
});

test('a research that is stopped goes on in the next start with the same run', async (t) => {
  const stop = new AbortController();
  const world = createWorld(t, VIADUCT, {
    script: (llm) => llm.on({ purpose: 'research.deep.read' }, async ({ signal }) => {
      stop.abort();
      signal?.throwIfAborted();
      return '';
    }, 1),
  });
  const id = world.create({ collection: 'measure-x-1-1' });
  await assert.rejects(finishResearch(servicesOf(world), id, { signal: stop.signal }), /stopped/);
  assert.equal(world.engine.getRun(id)?.status, 'queued');
  const plans = () => world.llm.calls.filter(({ purpose }) => purpose === 'research.deep.plan').length;
  const before = plans();
  const next = await finishResearch({ ...servicesOf(world), engine: world.newEngine() }, id);
  assert.ok('output' in next && next.output.citations.length > 0);
  assert.equal(plans(), before, 'the plan is not made again');
});
