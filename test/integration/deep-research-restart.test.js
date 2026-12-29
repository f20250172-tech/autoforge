/**
 * Deep research runs that are stopped: by the person, by the end of the program, by the daily limit of the free models.
 * They have to go on where they were, pay nothing twice, and end with the same report as a run that nobody disturbed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForgeError, LlmUnavailableError } from '../../src/core/errors.js';
import { FALSE_NUMBER, FALSE_PREMISE, LIST, WITHDRAWN } from '../unit/research/deep/stories.js';
import { checkNote, createWorld } from '../unit/research/deep/world.js';

const paper = (n, text) =>
  ({ url: `https://doi.org/10.1234/moss.${n}`, title: `Moss tea ${n}`, snippet: '', text, kind: 'paper' });
/** Tools of all roles, one of them broken. */
const TOOLS = [
  {
    name: 'papers', offers: { role: 'research.search', goodFor: ['science'] },
    run: async () => ({ results: [
      paper(1, 'Moss tea reduced sea sickness in 40 sailors who took part in the trial.'),
      paper(2, 'Moss tea had no effect on sea sickness in 300 passengers of the ferry.'),
    ] }),
  },
  { name: 'broken', offers: { role: 'research.search' }, run: async () => { throw new ForgeError('no answer'); } },
  {
    name: 'notices', offers: { role: 'research.check' },
    run: async ({ id }) => ({ state: id.endsWith('moss.1') ? 'withdrawn' : 'found', date: '2024-03' }),
  },
];

/** Between them these runs pass every kind of step. @type {Array<[string, object, object?]>} */
const RUNS = [
  ['sources that disagree, and a claim that has to be shortened', {
    ...FALSE_NUMBER,
    judge: (claim) => (/of 2,310/.test(claim)
      ? { covered: false, notCovered: ['total'] } : { covered: true, notCovered: [] }),
    shorten: () => 'The Marbeck Viaduct has a length of 2,310 metres.',
    // The first text has a number of its own, the second is right.
    write: (claims, prompt) => (/9,000/.test(prompt)
      ? claims : [{ id: claims[0].id, text: 'The viaduct is 9,000 metres long.' }])
      .map(({ id, text }) => ({ sentence: text, claims: [id] })),
  }],
  ['a false premise, looked up before the rest is planned', FALSE_PREMISE],
  ['a list with two rounds', LIST],
  ['tools, one of them broken, and a withdrawn paper', WITHDRAWN, { tools: TOOLS }],
];

/** What must be equal: ids are made new in every run. */
const comparable = ({ answerMd, citations, report, sourcesAdded, usedWeb }) =>
  ({ answerMd, report, sourcesAdded, usedWeb, citations: citations.map(({ sourceId, ...citation }) => citation) });
const asked = ({ llm, web, capabilities }) => ({
  model: llm.calls.map(({ messages }) => messages.map(({ content }) => content)), searches: web.searches,
  pages: web.fetches, tools: capabilities.calls,
});

for (const [name, story, options] of RUNS) {
  test(`paused after every step: ${name}`, async (t) => {
    const calm = createWorld(t, story, options);
    const expected = comparable(await calm.run());

    const world = createWorld(t, story, options);
    const id = world.create();
    const stopped = new Set();
    world.bus.on('run.event', (_topic, { message }) => {
      if (!String(message).startsWith('done ') || stopped.has(message)) return;
      stopped.add(message);
      world.engine.pauseRun(id);
    });
    let run = await world.engine.runToCompletion(id);
    for (let n = 0; run.status === 'paused' && n < 200; n++) {
      world.engine.resumeRun(id);
      run = await world.engine.runToCompletion(id);
    }
    assert.equal(run.status, 'succeeded', run.error?.message);
    assert.ok(stopped.size > 8, `${stopped.size} stops`);
    assert.deepEqual(comparable(run.output), expected);
    assert.deepEqual(asked(world), asked(calm), 'nothing was asked twice');
    assert.equal(world.kb.listNotes().length, 1);
  });

  test(`the program ends in the middle of every step: ${name}`, async (t) => {
    const calm = createWorld(t, story, options);
    const expected = comparable(await calm.run());
    const steps = calm.engine.listSteps(calm.engine.listRuns({ kind: 'research' })[0].id).length;

    const world = createWorld(t, story, options);
    const id = world.create();
    const stopped = new Set();
    let { engine } = world;
    /** @type {Promise<void> | null} */
    let ending = null;
    world.bus.on('run.event', (_topic, { message }) => {
      if (!String(message).startsWith('start ') || stopped.has(message) || ending) return;
      stopped.add(message);
      ending = engine.shutdown();
    });
    let run = await engine.runToCompletion(id);
    for (let n = 0; run.status !== 'succeeded' && n < 200; n++) {
      await ending;
      ending = null;
      engine = world.newEngine();
      run = await engine.runToCompletion(id);
      assert.notEqual(run.status, 'failed', run.error?.message);
    }
    assert.equal(run.status, 'succeeded');
    assert.ok(stopped.size > steps / 2, `${stopped.size} of ${steps} steps`);
    assert.deepEqual(comparable(run.output), expected);
    assert.equal(world.kb.listNotes().length, 1);
  });

  test(`the daily limit ends before every question: ${name}`, async (t) => {
    const calm = createWorld(t, story, options);
    const expected = comparable(await calm.run());

    const world = createWorld(t, story, options);
    const { complete } = world.llm;
    const refused = new Set();
    world.llm.complete = (request) => {
      const { cacheSalt } = request;
      if (refused.has(cacheSalt)) return complete(request);
      // A question whose step has another name each time would be refused for ever.
      if (refused.size > 60) throw new ForgeError('Too many different questions.');
      refused.add(cacheSalt);
      const retryAt = world.clock.now() + 3_600_000;
      return Promise.reject(new LlmUnavailableError('The daily limit is used up.', { retryAt }));
    };
    const run = await world.engine.runToCompletion(world.create());
    assert.equal(run.status, 'succeeded', run.error?.message);
    // The day in the report is the day on which the run began.
    assert.deepEqual(comparable(run.output), expected);
    assert.deepEqual(asked(world), asked(calm), 'no page and no question twice');
    checkNote(run.output, { kb: world.kb, confirmed: world.confirmed, question: story.question });
  });
}

test('cancelled while a source, a page or the model hangs: the run ends at once', async (t) => {
  const forever = (signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason ?? new Error('stopped')), { once: true });
  });
  const hang = {
    'a search': (world) => { world.web.search = (_query, { signal }) => forever(signal); },
    'a page': (world) => { world.web.fetchPage = (_url, { signal }) => forever(signal); },
    'the model': (world) => {
      const { complete } = world.llm;
      world.llm.complete = (request) =>
        (request.purpose === 'research.deep.read' ? forever(request.signal) : complete(request));
    },
  };
  for (const [what, prepare] of Object.entries(hang)) {
    const world = createWorld(t, FALSE_NUMBER);
    prepare(world);
    const id = world.create();
    const ending = world.engine.runToCompletion(id);
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.equal(world.engine.getRun(id).status, 'running', what);
    const before = performance.now();
    world.engine.cancelRun(id);
    const run = await ending;
    assert.equal(run.status, 'cancelled', what);
    assert.ok(performance.now() - before < 1_000, what);
    assert.equal(world.kb.listNotes().length, 0);
  }
});

// Every quotation in the note has to stand on the page whose address it is given.
test('goes on after an update that numbers the pages in another way', async (t) => {
  const world = createWorld(t, FALSE_NUMBER);
  const id = world.create();
  world.bus.on('run.event', (_topic, { message }) => {
    if (message === 'done deep:r1:read:1') world.engine.pauseRun(id);
  });
  assert.equal((await world.engine.runToCompletion(id)).status, 'paused');
  // What the first page said was stored under a number that another page has now.
  const { changes } = world.db.run(
    `UPDATE run_steps SET result = replace(result, '"page":"P1"', '"page":"P2"') WHERE run_id = ? AND key = ?`,
    [id, 'deep:r1:read:1']);
  assert.equal(changes, 1);
  world.engine.resumeRun(id);
  const { status, output, error } = await world.engine.runToCompletion(id);
  assert.equal(status, 'succeeded', error?.message);
  checkNote(output, { kb: world.kb, confirmed: world.confirmed, question: FALSE_NUMBER.question });
});
