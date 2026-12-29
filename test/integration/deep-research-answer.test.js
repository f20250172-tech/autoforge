/**
 * What a person who reads only the answer believes afterwards. Whole runs with a real engine; the web, the tools and
 * the model are stand-ins. In each story every single statement is right, and the answer would mislead all the same.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  packageEntry, pageOf, planOf, point, projectEntry, registerOf, yesOrNo,
} from '../unit/research/deep/plain-stories.js';
import { createWorld } from '../unit/research/deep/world.js';

/** @param {string} answerMd @param {...string} titles of the same part in each language */
const section = (answerMd, ...titles) => (answerMd.split(/^## /m)
  .find((part) => titles.some((title) => part.startsWith(`${title}\n`))) ?? '').split('\n').slice(1).join('\n').trim();
const answerIn = (/** @type {string} */ md) => section(md, 'Answer', 'Antwort');
const sureIn = (/** @type {string} */ md) => section(md, 'How sure is this?', 'Wie sicher ist das?');
const SMALL = { size: 'small' };

/* ───────────── a question for yes or no ───────────── */

test('a question for yes or no that nobody answers: the answer says so first, then what was found', async (t) => {
  const berth = 'A berth for a houseboat costs 9 euros a night.';
  const { answerMd } = await createWorld(t, yesOrNo('May houseboats stay in Tolm harbour?',
    'whether houseboats may stay in Tolm harbour', 'Houseboats in Tolm harbour', berth, berth)).run(SMALL);
  assert.match(answerIn(answerMd), /^The question itself stayed open: none of the sources we read says yes or no\. /);
  assert.match(answerIn(answerMd), /about it:\n\nA berth for a houseboat costs 9 euros a night \[1\]\./);
  assert.match(sureIn(answerMd), /Still open: none of the sources we read says yes or no\./);
  assert.doesNotMatch(sureIn(answerMd), /[Ss]upported|itself says this/);

  const german = 'Ein Liegeplatz für ein Hausboot kostet 9 Euro.';
  const other = await createWorld(t, yesOrNo('Dürfen Hausboote im Hafen von Tolm liegen?',
    'ob Hausboote im Hafen von Tolm liegen dürfen', 'Hausboote im Hafen', german, german)).run(SMALL);
  assert.match(answerIn(other.answerMd),
    /^Die Frage selbst bleibt offen: Keine der gelesenen Quellen sagt Ja oder Nein\./);
});

test('a yes is the answer, and nothing stands before it', async (t) => {
  const says = 'Houseboats may stay in Tolm harbour for a week.';
  const { answerMd } = await createWorld(t, yesOrNo('May houseboats stay in Tolm harbour?',
    'whether houseboats may stay in Tolm harbour', 'Houseboats in Tolm harbour', says, says, 'yes')).run(SMALL);
  assert.match(answerIn(answerMd), /^Houseboats may stay in Tolm harbour for a week \[1\]\.\n/);
});

/* ───────────── what a question takes for granted ───────────── */

const SALTMARSH = { name: 'saltmarsh', version: '', place: 'npm' };
/** @param {string} question @param {string} want @param {object} [more] @returns {any} */
const why = (question, want, more = {}, packages = [SALTMARSH]) => ({
  question, gaps: [], pages: {}, facts: [],
  plan: planOf('explanation', [[want, [point(want, 'text')], [want]]], { fields: ['software'], packages }),
  ...more,
});

test('nothing says what the question takes for granted: the entry of the register stands against it', async (t) => {
  const tools = [registerOf({ saltmarsh: packageEntry('saltmarsh', '5.1.0', '2026-10-06') })];
  const story = why('Why was the npm package saltmarsh given up?', 'reason why saltmarsh was given up');
  const world = createWorld(t, story, { tools });
  const { answerMd, report } = await world.run(SMALL);
  assert.equal(answerIn(answerMd).split('\n\n**')[0],
    'The question takes something for granted, and we found nothing that says so. The register or the project itself '
    + 'shows this:\n\nThe register npm shows version 5.1.0 of saltmarsh, published on 6 October 2026 [1].');
  assert.equal(world.llm.callsMatching({ purpose: 'research.deep.write' }).length, 0, 'the program writes this itself');
  assert.equal(report.points.find(({ ask }) => ask.includes('given up')).state, 'empty');

  // The plan of a weak model forgets the package, and nothing in it hints at a doubt.
  const german = why('Seit wann wird das npm-Paket saltmarsh nicht mehr gepflegt?', 'Ende der Pflege von saltmarsh',
    {}, []);
  const other = await createWorld(t, german, { tools }).run(SMALL);
  assert.match(answerIn(other.answerMd),
    /^Die Frage setzt etwas voraus, und wir haben nichts gefunden, das es bestätigt\./);
  assert.match(answerIn(other.answerMd),
    /\n\nIm Register npm steht Version 5\.1\.0 von saltmarsh, veröffentlicht am 6\. Oktober 2026 \[1\]\./);
});

test('what others say about a package stands beside what the register shows, after the answer', async (t) => {
  const tools = [registerOf({ saltmarsh: packageEntry('saltmarsh', '5.1.0', '2026-10-06') })];
  const says = 'It is not developed any more, so we move away from saltmarsh.';
  const claim = 'Saltmarsh is not developed any more.';
  const story = { ...yesOrNo('Is the npm package saltmarsh still developed?', 'whether saltmarsh is still developed',
    'saltmarsh', says, claim, 'no') };
  story.plan.packages = [SALTMARSH];
  const { answerMd } = await createWorld(t, story, { tools }).run(SMALL);
  assert.equal(answerIn(answerMd).split('\n\n**')[0], `${claim.slice(0, -1)} [1].\n\n`
    + 'Compare this with what the register or the project itself shows:\n\n'
    + 'The register npm shows version 5.1.0 of saltmarsh, published on 6 October 2026 [2].');
  const { answerMd: alone } = await createWorld(t, story).run(SMALL);
  assert.doesNotMatch(alone, /Compare this with/, 'without an entry there is nothing to compare');
});

test('the same for a project, and an end that the project tells itself is said in its words', async (t) => {
  const story = why('When did the project reedbed/tern stop?', 'day on which reedbed/tern stopped', {}, []);
  const run = async (/** @type {string} */ more) => {
    const entry = { ...projectEntry('reedbed/tern', '2026-10-21', more && ` ${more}`),
      ...(more && { warning: more }) };
    const tools = [registerOf({ 'reedbed/tern': entry }, 'api.github.com')];
    return answerIn((await createWorld(t, story, { tools }).run(SMALL)).answerMd);
  };
  assert.match(await run(''),
    /found nothing that says so.*\n\nThe code of reedbed\/tern was last changed on 21 October 2026 \[1\]\./);
  const ended = await run('The project reedbed/tern is archived: its owner has closed it, and nothing in it changes.');
  assert.match(ended,
    /^We found no source that answers the question itself\. The register or the project itself says this/);
  assert.match(ended, /reedbed\/tern is archived/);
  assert.doesNotMatch(ended, /takes something for granted/);
});

test('a question that got its answer: the answer comes first, and no line casts doubt on it', async (t) => {
  const says = 'Saltmarsh was given up because its author went to sea.';
  const story = why('Why was the npm package saltmarsh given up?', 'reason why saltmarsh was given up', {
    pages: { 'https://news.example/saltmarsh': pageOf('Saltmarsh', says) },
    facts: [{ says: 'because its author went to sea', asked: /reason/, claim: says }],
  });
  const tools = [registerOf({ saltmarsh: packageEntry('saltmarsh', '5.1.0', '2023-10-06') })];
  const { answerMd } = await createWorld(t, story, { tools }).run(SMALL);
  assert.match(answerIn(answerMd), /^Saltmarsh was given up because its author went to sea \[1\]\./);
  assert.doesNotMatch(answerIn(answerMd), /takes something for granted|found no source/);
});

/* ───────────── what was left out ───────────── */

test('every point that the plan had to leave out is named, in the answer and below', async (t) => {
  const programs = ['alder', 'birch', 'cedar', 'dogwood', 'elm'];
  const parts = programs.map((name) => /** @type {[string, object[], string[]]} */ ([`About ${name}`,
    ['licence', 'newest version', 'number of stars'].map((what) => point(`${what} of ${name}`, 'text', what)),
    [`${name} licence`]]));
  const story = {
    question: 'How do alder, birch, cedar, dogwood and elm compare: licence, newest version, number of stars?',
    gaps: [], plan: planOf('comparison', parts), facts: [{ says: 'alder is MIT', asked: /licence of alder/,
      claim: 'The licence of alder is MIT.', value: 'MIT' }],
    pages: { 'https://trees.example/alder': pageOf('Alder', 'The licence of alder is MIT.') },
  };
  const { answerMd, report } = await createWorld(t, story).run(SMALL);
  assert.equal(report.points.length, 10, 'the same two points about each of the five');
  assert.match(answerIn(answerMd),
    /We did not look for “number of stars of alder”, .*“number of stars of dogwood” and “number of stars of elm”/);
  assert.match(section(answerMd, 'What we did not find'),
    /\*\*number of stars of elm:\*\* The plan had more points than one research can look for\./);
});

test('names that nobody confirms do not read like the list', async (t) => {
  const says = 'A room at the Curlew costs 60 euros, and one at the Plover costs 75 euros.';
  const story = {
    question: 'Which inns on Tolm take dogs, and what does a room cost?', gaps: [],
    plan: planOf('list', [['Inns on Tolm that take dogs', [
      point('name of an inn on Tolm that takes dogs', 'name', 'name'),
      point('price of a room', 'number', 'price')], ['inns Tolm dogs']]]),
    pages: { 'https://tolm.example/inns': pageOf('Inns on Tolm', says) },
    facts: [['Curlew', '60'], ['Plover', '75']].map(([thing, value]) => ({
      says: 'A room at the Curlew', asked: /price/, claim: `A room at the ${thing} costs ${value} euros.`, thing, value,
      unit: 'euros',
    })),
  };
  const { answerMd } = await createWorld(t, story).run(SMALL);
  assert.match(answerIn(answerMd),
    /^We found no source that names what was asked for: name of an inn on Tolm that takes dogs\./);
  assert.match(answerIn(answerMd), /It is not the list\./);
});

test('a list whose only entry does not fit says so, and counts nothing', async (t) => {
  const names = 'The Heron Pool is a swimming pool in Marlow.';
  const denies = 'The Heron Pool has no sauna.';
  const story = {
    question: 'Which swimming pools in Marlow have a sauna?', gaps: [],
    plan: { ...planOf('list', [['Pools in Marlow', [point('name of a swimming pool in Marlow', 'name', 'name'),
      point('whether the pool has a sauna', 'yes or no', 'sauna')], ['swimming pools Marlow sauna']]]),
    demands: ['have a sauna'] },
    pages: { 'https://marlow.example/pools': pageOf('Pools in Marlow', `${names} ${denies}`) },
    facts: [{ says: names, asked: /name/, claim: names, value: 'Heron Pool', thing: 'Heron Pool' },
      { says: denies, asked: /sauna/, claim: denies, value: 'no', thing: 'Heron Pool' }],
  };
  const { answerMd } = await createWorld(t, story).run(SMALL);
  assert.match(answerIn(answerMd), /^What we found does not fit the question/);
  assert.doesNotMatch(answerIn(answerMd), /We found 1/);
});

/* ───────────── old pages ───────────── */

test('what stands on a page of an old season gets its year in the sentence and is not called certain', async (t) => {
  const says = 'A day on the ice rink of Tolm costs 5 euros.';
  const story = {
    question: 'What does a day on the ice rink of Tolm cost?', gaps: [],
    plan: planOf('fact', [['Price', [point('price of a day on the ice rink of Tolm', 'number')],
      ['ice rink Tolm price']]]),
    pages: { 'https://rink.example/prices': pageOf('Ice rink of Tolm: prices 2013', says) },
    facts: [{ says, asked: /price/, claim: says, value: '5', unit: 'euros' }],
  };
  const { answerMd } = await createWorld(t, story).run(SMALL);
  assert.match(answerIn(answerMd), /^A day on the ice rink of Tolm costs 5 euros \(as of 2013\) \[1\]\./);
  assert.match(answerIn(answerMd), /is not certain/);
  assert.match(sureIn(answerMd), /Not certain: this comes from a page of the year 2013/);
  assert.doesNotMatch(sureIn(answerMd), /Newest source/);
});

/* ───────────── searches and calls ───────────── */

test('a simple question that the register answers opens no other page', async (t) => {
  const pages = Object.fromEntries([1, 2, 3].map((n) =>
    [`https://blog${n}.example/salt`, pageOf(`Salt ${n}`, `Saltmarsh ${n}.0 was new long ago.`, n)]));
  const story = {
    question: 'What is the newest version of the npm package saltmarsh?', gaps: [], pages,
    plan: planOf('fact', [['Version', [point('newest version of saltmarsh', 'name')],
      ['saltmarsh npm newest version']]],
      { fields: ['software'], packages: [SALTMARSH] }),
    facts: [{ says: 'The newest version of saltmarsh', asked: /newest version/, value: '5.1.0',
      claim: 'The newest version of saltmarsh is 5.1.0.' }],
  };
  const world = createWorld(t, story,
    { tools: [registerOf({ saltmarsh: packageEntry('saltmarsh', '5.1.0', '2026-10-06') })] });
  const { answerMd, report } = await world.run(SMALL);
  assert.match(answerIn(answerMd), /^The newest version of saltmarsh is 5\.1\.0 \[1\]\.$/);
  assert.match(sureIn(answerMd), /This comes from the register itself, so one source is enough\./);
  assert.equal(world.llm.callsMatching({ purpose: 'research.deep.read' }).length, 1);
  assert.deepEqual(world.web.fetches, []);
  assert.ok(report.modelCalls <= 3, `${report.modelCalls} calls`);
});

/** A source that wants a pause between two questions. @param {number} pauseMs */
const slow = (pauseMs) => ({
  name: 'tidebook', offers: { role: 'research.search', goodFor: ['general'], hosts: ['tides.example'],
    limits: { pauseMs } },
  run: async (/** @type {{ query: string }} */ { query }) => ({ results: [/low/.test(query)
    ? { title: 'Low tide', url: 'https://tides.example/low', snippet: '',
      ...pageOf('Low tide', 'Low tide at Tolm is at 5:20.') }
    : { title: 'High tide', url: 'https://tides.example/high', snippet: '',
      ...pageOf('High tide', 'High tide at Tolm is at 11:40.', 3) }] }),
});
const TIDE = {
  question: 'When is high tide and when is low tide at Tolm?', gaps: [], pages: {}, finds: () => [],
  plan: planOf('fact', [['High tide', [point('time of high tide at Tolm', 'text')], ['Tolm tide table morning']],
    ['Low tide', [point('time of low tide at Tolm', 'text')], ['ebb at noon beach low']]]),
  facts: [{ says: 'High tide at Tolm', asked: /high/, claim: 'High tide at Tolm is at 11:40.' },
    { says: 'Low tide at Tolm', asked: /low/, claim: 'Low tide at Tolm is at 5:20.' }],
};

test('a search that had to wait is done when the pause is over', async (t) => {
  const world = createWorld(t, TIDE, { tools: [slow(20_000)] });
  // Each answer of the model takes a while, and in that time the pause ends.
  const complete = world.llm.complete.bind(world.llm);
  world.llm.complete = async (request) => { world.clock.advance(15_000); return complete(request); };
  const { answerMd } = await world.run(SMALL);
  assert.match(answerIn(answerMd), /High tide at Tolm is at 11:40 \[\d\]\. Low tide at Tolm is at 5:20 \[\d\]\./);
});

test('searches for which no time was left are counted, without a time of the clock', async (t) => {
  const { answerMd } = await createWorld(t, TIDE, { tools: [slow(3_600_000)] }).run(SMALL);
  const made = section(answerMd, 'How this was made');
  assert.match(made, /tidebook: \d search(?:es were|\s?was) left out there, because it allows only a few in a time/);
  assert.doesNotMatch(answerMd, /rests until|\d\d:\d\d UTC/);
});

/* ───────────── a German report ───────────── */

test('a German report has German names for the sources and says in German what went wrong', async (t) => {
  const says = 'Der Steg von Tolm ist 80 Meter lang.';
  const story = {
    question: 'Wie lang ist der Steg von Tolm?', gaps: [],
    plan: planOf('fact', [['Länge des Stegs', [point('Länge des Stegs von Tolm', 'number')], ['Steg Tolm Länge']]]),
    pages: { 'https://tolm.example/steg': pageOf('Der Steg', says) },
    facts: [{ says, asked: /Länge/, claim: says, value: '80', unit: 'Meter' }],
  };
  const tools = [{ name: 'karten', offers: { role: 'research.search', goodFor: ['general'], hosts: ['karten.example'] },
    run: async () => { throw Object.assign(new Error('no answer'), { name: 'TimeoutError' }); } }];
  const { answerMd } = await createWorld(t, story, { tools }).run(SMALL);
  const made = section(answerMd, 'Wie dieser Bericht entstand');
  assert.match(made, /Websuche \(\d Treffer\)/);
  assert.doesNotMatch(answerMd, /Web search|Page reader|research base|could not|did not/);
});
