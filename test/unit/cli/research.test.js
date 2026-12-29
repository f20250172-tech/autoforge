// @ts-check
/** forge research ask --depth deep, forge research sources, forge research wake. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeRoadmap } from '../../helpers/roadmap.js';
import { VIADUCT } from '../research/deep/stories.js';
import { createWorld } from '../research/deep/world.js';
import { createApp } from '../../../src/app.js';
import { createEventPrinter } from '../../../src/cli/follow.js';
import { ConfigError } from '../../../src/core/errors.js';
import { countCalls } from '../../../src/research/measure/measure.js';
import { readQuestionSet } from '../../../src/research/measure/questions.js';
import { useCli } from './helpers.js';

const TIMEOUT = { timeout: 60_000 };
const DEEP = ['research', 'ask', VIADUCT.question, '--depth', 'deep', '--size', 'small'];

/**
 * The real program with the model and the web of a story.
 * @param {import('node:test').TestContext} t @param {{ web?: object, script?: (llm: any) => void }} [options]
 */
function inStory(t, { web, script } = {}) {
  const world = createWorld(t, VIADUCT, { script });
  return /** @type {import('../../../src/cli/context.js').CliDeps} */ ({
    async createApp(options) {
      const app = await createApp({ ...options, llm: world.llm });
      Object.assign(app.services.web, web ?? world.web);
      return app;
    },
  });
}

/** @param {ReturnType<typeof useCli>} cli @param {string} name @param {Record<string, unknown>} row */
const addTool = (cli, name, row) => cli.withApp(({ services: { db } }) => {
  const offers = { role: 'research.search', goodFor: ['general'], hosts: ['moss.example'], contract: 'x', limits: { perDay: 9 } };
  db.run(
    `INSERT INTO capabilities (name, version, kind, dir, manifest, status, origin, installed_at)
     VALUES (?, '1.0.0', 'tool', '', ?, 'active', '{"projectId":"prj_1"}', 0)`,
    [name, JSON.stringify({ name, title: `${name} search`, kind: 'tool', tools: [{ name: 'search', offers }] })],
  );
  const values = { tool: `cap.${name}.search`, ...row };
  db.run(`INSERT INTO research_sources (${Object.keys(values).join()}) VALUES (${Object.keys(values).map(() => '?').join()})`,
    Object.values(values));
});

test('a deep research is asked with its size, and shows its progress and the report', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const queued = await cli.forgeJson(DEEP);
  assert.deepEqual(queued.json.run.input, { question: VIADUCT.question, depth: 'deep', size: 'small' });

  const { code, out, err } = await cli.forge([...DEEP, '--wait'], { deps: inStory(t) });
  assert.equal(code, 0, err);
  const all = `${out}${err}`;
  assert.match(all, /\[ +2%\] Planning what has to be found/);
  assert.match(all, /Reading 1 of 3: Marbeck Viaduct/);
  // Not a window: the report as it was written, so that it can be kept in a file.
  assert.match(out, /## Answer[\s\S]*2,310 metres long[\s\S]*## The evidence\n\n\| No\. \|[\s\S]*\| 1 \| .*Marbeck Viaduct/);
  assert.match(out, /6 of at most 15/);
  assert.doesNotMatch(out, /^Sources:/m, 'the evidence names every source already');
  for (const step of ['Planning what has to be found', 'Reading 1 of 3: Marbeck Viaduct', 'Writing the short answer']) {
    assert.equal(all.split(step).length, 2, `once: ${step}`);
  }
});

test('in a window the quotations of a deep report stand one below the other', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const deps = inStory(t);
  const { out } = await cli.forge([...DEEP, '--wait'], { deps, tty: true });
  assert.match(out, /\n\[1\] .*\n {4}"The viaduct is 2,310 metres long and stands on 22 piers\."\n.* {4}Marbeck Viaduct - Osterhavn Roads Office/);
  assert.doesNotMatch(out, /\| No\. \||^Sources:|\*\*|^## /m);
  assert.ok(out.split('\n').every((line) => line.length <= 110), 'the window has 100 columns, and colours are not seen');
  const notes = await cli.forge(['research', 'notes'], { deps, tty: true });
  assert.match(notes.out, /The evidence[\s\S]*\n\[1\] /);
  const { json } = await cli.forgeJson(['research', 'notes'], { deps });
  assert.match(json.notes[0].answerMd, /\| No\. \| What it says \|/);
});

test('steps of a run that another process works on are shown once each, in their order', TIMEOUT, async (t) => {
  const cli = useCli(t);
  await cli.withApp((app) => {
    /** @type {string[]} */
    const lines = [];
    const ctx = /** @type {any} */ ({ out: { info: (/** @type {string} */ line) => lines.push(line.replace(/^\d\d:\d\d:\d\d {2}/, '')) } });
    const progress = { phase: 'Reading 2 of 2', percent: 40 };
    /** @type {any[]} */
    const events = [];
    const log = (/** @type {string} */ message, /** @type {string} */ level = 'info') =>
      events.push({ id: events.length + 1, type: 'log', level, message, ts: 0 });
    const engine = {
      getRun: () => ({ id: 'run_1', progress }), listRuns: () => [],
      listEvents: (/** @type {string} */ _id, /** @type {{ afterId: number }} */ { afterId }) => events.slice(afterId),
    };
    const printer = createEventPrinter(ctx, /** @type {any} */ ({ services: { ...app.services, engine } }), 'run_1');
    for (const text of ['Planning', 'Reading 1 of 2', 'Reading 2 of 2']) log(text);
    printer.pump();
    // The next step is known before its line in the log is, and a warning is always shown.
    Object.assign(progress, { phase: 'Writing', percent: 90 });
    printer.pump();
    log('Writing');
    log('Writing', 'warn');
    Object.assign(progress, { phase: 'done', percent: 100 });
    printer.pump();
    assert.deepEqual(lines, ['Planning', 'Reading 1 of 2', '[ 40%] Reading 2 of 2', '[ 90%] Writing', 'warning: Writing', '[100%] done']);
  });
});

test('a deep research that finds nothing still ends, and one that breaks says so with its exit code', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const web = { search: async () => [], fetchPage: async () => { throw new Error('no page'); } };
  const { code, out } = await cli.forge([...DEEP, '--wait'], { deps: inStory(t, { web }) });
  assert.equal(code, 0);
  assert.match(out, /did not find an answer/);

  const script = (/** @type {any} */ llm) => llm.on({}, () => { throw new ConfigError('No model provider is set up.'); });
  const broken = await cli.forge([...DEEP, '--wait'], { deps: inStory(t, { script }) });
  assert.equal(broken.code, 1);
  assert.match(broken.out, /It did not work: No model provider is set up\./);
});

test('the help of the measurement names the calls it takes, and they are right', async (t) => {
  const cli = useCli(t);
  const { out } = await cli.forge(['research', 'measure', '--help']);
  const set = readQuestionSet();
  const calls = (/** @type {'smoke' | 'all'} */ kind, /** @type {number} */ runs) =>
    countCalls(set, { kind, runs, size: 'medium', judges: ['a/b'] });
  assert.match(out, new RegExp(`\\n${calls('smoke', 1).calibration} +to test the judge`));
  assert.match(out, new RegExp(`\\n${calls('smoke', 1).total} +for the short test \\(--smoke\\)`));
  assert.match(out, new RegExp(`\\n${calls('all', 3).total.toLocaleString('en')} +for all questions, three times each`));
  assert.match((await cli.forge(['help', 'research'])).out, /research measure .*\n? +Measure how good the deep research is/);
});

test('without a model the next step is to set one up, and not to start AutoForge', async (t) => {
  const cli = useCli(t, { llm: null });
  writeRoadmap(cli.root, { name: 'deep-research' });
  for (const command of [DEEP, ['roadmap', 'start', 'deep-research']]) {
    const { out, err } = await cli.forge(command);
    assert.match(`${out}${err}`, /No language model is set up yet, .*forge setup/);
    assert.doesNotMatch(`${out}${err}`, /forge start\b/);
  }
  const ready = await useCli(t).forge(DEEP);
  assert.match(`${ready.out}${ready.err}`, /Start AutoForge with: .*forge start\n.*Read it later with: .*research notes/);
});

test('a long question becomes a title that ends with a whole word', async (t) => {
  const cli = useCli(t);
  const { json } = await cli.forgeJson(['research', 'ask', `Which of the many ${'kinds of moss '.repeat(9)}grow on roofs?`]);
  assert.match(json.run.title, /^Which of the many .* (?:kinds|of|moss)…$/);
  assert.ok(json.run.title.length <= 80);
  assert.match(json.run.input.question, /grow on roofs\?$/);
});

test('the size belongs to a deep research only', TIMEOUT, async (t) => {
  const cli = useCli(t);
  for (const argv of [['--size', 'small'], ['--size', 'large', '--depth', 'quick']]) {
    const { code, err } = await cli.forge(['research', 'ask', 'What is moss?', ...argv]);
    assert.equal(code, 1);
    assert.match(err, /Add --depth deep, or leave --size out/);
  }
  assert.match((await cli.forge([...DEEP.slice(0, -1), 'huge'])).err, /small.*medium.*large/);
  const { out } = await cli.forge(['help', 'research', 'ask']);
  assert.match(out, /small +at most 15 [\s\S]*medium +at most 40 [\s\S]*large +at most 100[\s\S]*several\s+days/);
});

test('the sources are listed with their work, and AutoForge offers to build the first tool', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const plain = await cli.forge(['research', 'sources']);
  assert.equal(plain.code, 0);
  assert.match(plain.out, /Web search +search +part of AutoForge +0 +0 +0 +ready/);
  assert.match(plain.out, /Page reader +page reader/);
  assert.doesNotMatch(`${plain.out}${plain.err}`, /can build search tools/);
  writeRoadmap(cli.root, { name: 'deep-research' });
  const offered = await cli.forge(['research', 'sources']);
  assert.match(`${offered.out}${offered.err}`, /AutoForge can build search tools for you: .*roadmap start deep-research/);

  await addTool(cli, 'moss', { calls: 7, results: 31, claims: 4 });
  const { out, err } = await cli.forge(['research', 'sources']);
  assert.match(out, /moss search +search +built by AutoForge +0 of 9 +31 +4 +ready/);
  assert.doesNotMatch(`${out}${err}`, /can build search tools/);
  const { json } = await cli.forgeJson(['research', 'sources']);
  assert.equal(json.sources.at(-1).id, 'cap.moss.search');

  await cli.withApp(({ services }) => services.settings.set('research', { webEnabled: false }));
  const off = await cli.forge(['research', 'sources']);
  assert.match(`${off.out}${off.err}`, /Your research base[\s\S]*Web access is turned off/);
  assert.doesNotMatch(off.out, /Web search/);
});

test('a resting source says why, and can be woken', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const now = Date.now();
  await addTool(cli, 'moss', { rest_until: now + 600_000, failures: 3, last_error: 'It fell\nover.' });
  await addTool(cli, 'fern', { calls_today: 9, day: new Date(now).toISOString().slice(0, 10) });
  const { out, err } = await cli.forge(['research', 'sources']);
  assert.match(out, /moss search +search +built by AutoForge .* resting until \d/);
  assert.match(out, /moss search is resting until .*\. It failed 3 times in a row\.\n {2}Last problem: It fell over\./);
  assert.match(`${out}${err}`, /research wake cap\.moss\.search/);
  assert.match(out, /fern search is resting until .*only 9 times a day/);
  assert.doesNotMatch(`${out}${err}`, /research wake cap\.fern/);

  assert.match((await cli.forge(['research', 'wake', 'cap.moss.search'])).out, /Ready: moss search/);
  assert.match((await cli.forge(['research', 'sources'])).out, /moss search .* ready/);
  const used = await cli.forge(['research', 'wake', 'cap.fern.search']);
  assert.equal(used.code, 1);
  assert.match(used.err, /goes on by itself on the next day/);
  const wrong = await cli.forge(['research', 'wake', 'cap.mos.search']);
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /Did you mean "cap\.moss\.search"\?/);
});
