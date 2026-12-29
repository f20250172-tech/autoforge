/** The plan of a run: what code makes of a good, a poor and a useless answer of the model. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { planBrief, planByCode } from '../../../../src/research/deep/brief.js';
import { premiseFirst } from '../../../../src/research/deep/premise.js';
import { planPrompt } from '../../../../src/research/deep/prompts-plan.js';
import { briefFor, createDesk, slot } from './desk.js';

const TODAY = '2026-11-03';
const slotOf = (want, form = 'text') => ({ slot: want.replaceAll(' ', '_'), want, form });
/** @param {import('node:test').TestContext} t */
async function plan(t, question, answers, { size, first, registers, hasProjects } = {}) {
  const world = createDesk(t, { size, answers: [answers].flat() });
  const made = await planBrief(world.desk, { question, today: TODAY, key: 'deep:plan', first, registers, hasProjects });
  return { made, ...world };
}
const asks = ({ brief }) => brief.parts.slice(1).map(({ slots }) => slots.map(({ ask }) => ask));

test('a good plan: numbered parts and points, and S0 is the question', async (t) => {
  const question = 'How long is the Marbeck Viaduct, and when was it opened?';
  const { made } = await plan(t, question, {
    kind: 'fact', takenForGranted: [], fields: ['places', 'nonsense'],
    parts: [
      { part: 'Length of the viaduct', slots: [slotOf('length in metres', 'number')], queries: ['Marbeck length'] },
      { part: 'Opening of the viaduct', slots: [slotOf('date of opening', 'date')], queries: ['Marbeck opened'] },
    ],
  });
  assert.deepEqual(made.brief.parts.map(({ id, question: ask }) => [id, ask]),
    [['S0', question], ['S1', 'Length of the viaduct'], ['S2', 'Opening of the viaduct']]);
  assert.deepEqual(made.brief.parts[2].slots.map(({ id, kind }) => [id, kind]), [['S2.1', 'date']]);
  assert.deepEqual(made.brief.parts[1].fields, ['general']);
  assert.deepEqual(made.queries, [
    { query: 'Marbeck length', slots: ['S1.1'] }, { query: 'Marbeck opened', slots: ['S2.1'] },
  ]);
});

test('too much is limited, twice the same is left out, one part is enough', async (t) => {
  const many = (n) => Array.from({ length: n }, (_, i) => slotOf(`viaduct measure ${'abcdefghijkl'[i]}${i}`));
  const parts = Array.from({ length: 9 }, (_, i) => ({ part: `Viaduct ${'abcdefghi'[i]}side`, slots: many(9), queries: [] }));
  const { made } = await plan(t, 'What about the viaduct?', { kind: 'fact', parts });
  assert.ok(made.brief.parts.length - 1 <= 4, `${made.brief.parts.length - 1} parts`);
  assert.equal(asks(made).flat().length, 16);
  assert.ok(asks(made).every(({ length }) => length > 0));
  assert.equal(made.brief.leftOut.length, 9 * 9 - 16, 'what has no place is kept by name');

  const twice = [slotOf('length of the viaduct'), slotOf('the length of the viaduct')];
  const one = await plan(t, 'What about the viaduct?',
    { kind: 'fact', parts: [{ part: 'The viaduct', slots: twice }] });
  assert.deepEqual(asks(one.made), [['length of the viaduct']]);
  // One other word is another point.
  const both = ['Mossy', 'Ferny'].map((name) => slotOf(`statement of the maker on the speed of ${name}`));
  const two = await plan(t, 'Is Mossy or Ferny faster?',
    { kind: 'comparison', parts: [{ part: 'Speed of both', slots: both }] });
  assert.equal(asks(two.made)[0].length, 2);
});

test('a comparison keeps its points, also those of a part too many, and two parts with one name for a point', async (t) => {
  const facts = ['licence', 'newest version', 'last change', 'number of downloads'];
  const question = 'Compare Mossy, Kelp, Fern and Sedge: licence, newest version, last change and number of downloads.';
  const names = ['Mossy', 'Kelp', 'Fern', 'Sedge'];
  const { made } = await plan(t, question, { kind: 'comparison', parts: names.slice(0, 2).map((name) => (
    { part: name, slots: facts.map((fact) => slotOf(`${fact} of ${name}`)), queries: [name] })) }, { size: 'small' });
  assert.deepEqual(asks(made).map(({ length }) => length), [4, 4]);
  const one = await plan(t, question, { kind: 'comparison', parts: [{ part: 'Mossy and Kelp', queries: ['Mossy'],
    slots: names.slice(0, 2).flatMap((name) => facts.map((fact) => slotOf(`${fact} of ${name}`))) }] }, { size: 'small' });
  assert.equal(asks(one.made)[0].length, 8);
  assert.equal(one.made.brief.leftOut, undefined);
  const four = await plan(t, question, { kind: 'comparison', parts: names.map((name) => (
    { part: name, slots: facts.map((fact) => slotOf(fact)), queries: [name] })) }, { size: 'small' });
  // Three facts about all four, and not all facts about three of them.
  assert.equal(asks(four.made).flat().length, 12);
  assert.equal(asks(four.made)[1][0], 'licence (Kelp)');
  assert.deepEqual(four.made.brief.leftOut, names.map((name) => `number of downloads (${name})`));
});

test('two things with six points each fit into the smallest run, in one part as well', async (t) => {
  const facts = ['licence', 'newest version', 'day of the newest version', 'last change of the code', 'number of stars',
    'version of Node.js needed'];
  const question = `Compare Mossy and Kelp: ${facts.join(', ')}.`;
  const slots = ['Mossy', 'Kelp'].flatMap((name) => facts.map((fact) => slotOf(`${fact} of ${name}`)));
  const { made } = await plan(t, question,
    { kind: 'comparison', parts: [{ part: 'Mossy and Kelp', queries: ['Mossy'], slots }] }, { size: 'small' });
  assert.equal(asks(made)[0].length, 12);
  assert.equal(made.brief.leftOut, undefined);
});

test('the words of the plan say nothing that only a source could say', async (t) => {
  const { made } = await plan(t, 'How high is the Orm Tower?', { kind: 'fact', parts: [{
    part: 'Why the Orm Tower is unsafe and was closed in 2019', queries: ['Orm Tower height'], slots: [
      slotOf('height of the Orm Tower, which is 99 metres high', 'number'), slotOf('reason for the closure of the Orm Tower'),
      slotOf('year in which the Orm Tower was finished', 'date'), slotOf('owner of the Orm Tower since 2004', 'name'),
    ] }] });
  assert.deepEqual(asks(made), [['height of the Orm Tower', 'year in which the Orm Tower was finished', 'owner of the Orm Tower']]);
  assert.equal(made.brief.parts[1].question, 'height of the Orm Tower, year in which the Orm Tower was finished');
});

test('what the question takes for granted is a point of its own, and is looked up first', async (t) => {
  const { made } = await plan(t, 'Why did the Marbeck Viaduct collapse in 1994?', {
    kind: 'explanation', takenForGranted: ['the Marbeck Viaduct collapsed in 1994.', 'viaducts exist'],
    parts: [
      { part: 'Check whether the Marbeck Viaduct collapsed', queries: ['Marbeck Viaduct collapse'],
        slots: [slotOf('whether it collapsed in 1994', 'yes or no')] },
      { part: 'Cause of the collapse', slots: [slotOf('cause of the collapse')], queries: ['Marbeck cause'] },
    ],
  });
  assert.deepEqual(made.premises, ['the Marbeck Viaduct collapsed in 1994.']);
  const [point] = made.brief.parts[1].slots;
  assert.equal(point.about, 'premise');
  assert.equal(point.ask,
    'whether it is true that “the Marbeck Viaduct collapsed in 1994”, or what is true instead');
  const first = premiseFirst(made);
  assert.deepEqual(first.brief.parts.map(({ id }) => id), ['S0', 'S1']);
  assert.deepEqual(first.queries.map(({ query }) => query), ['Marbeck Viaduct collapse']);

  // The rest is planned with what was found. The part that was looked up keeps its numbers.
  const rest = await plan(t, made.brief.question, {
    kind: 'explanation', parts: [{ part: 'What happened at the viaduct', slots: [slotOf('what happened in 1994')] }],
  }, { first: { brief: first.brief, known: ['It never collapsed.'] } });
  assert.match(rest.asked[0].prompt, /It never collapsed\./);
  assert.deepEqual(rest.made.brief.parts.map(({ id }) => id), ['S0', 'S1', 'S2']);
  assert.equal(rest.made.brief.parts[1].slots[0].about, 'premise');
});

test('a question that takes nothing for granted has nothing to look up first', async (t) => {
  const { made } = await plan(t, 'How long is the viaduct?',
    { kind: 'fact', takenForGranted: ['viaducts exist'],
      parts: [{ part: 'Length of the viaduct', slots: ['length'] }] });
  assert.equal(premiseFirst(made), null);
});

test('a list is one table: one point names the things, the others are facts about each of them', async (t) => {
  const { made } = await plan(t, 'Which lighthouses are on Tolm?', { kind: 'list', parts: [
    { part: 'Lighthouses on Tolm', slots: [slotOf('name', 'name'), slotOf('height', 'number')], queries: ['Tolm a'] },
    { part: 'Age of the lighthouses', slots: [slotOf('year')], queries: ['Tolm b'] },
  ] });
  // "Name" alone would fit every tower, and the reader sees only this.
  assert.deepEqual(asks(made), [['name (“Which lighthouses are on Tolm”)', 'height', 'year']]);
  assert.deepEqual(made.brief.parts[1].slots.map(({ kind, of, label }) => [kind, of, label]),
    [['list', undefined, 'Name'], ['number', 'S1.1', 'Height'], ['explanation', 'S1.1', 'Year']]);
  assert.equal(made.queries.length, 2);
});

test('a plan for a list that asks only for facts gets a point for the names', async (t) => {
  const { made } = await plan(t, 'Which moss programs are there, what do they need as a store, and which licence?',
    { kind: 'list', parts: [{ part: 'Moss programs with store and licence', queries: ['moss programs'], slots: [
      { slot: 'store', want: 'store or database required by the moss program', form: 'name' },
      { slot: 'licence', want: 'licence of the moss program', form: 'name' }] }] });
  assert.deepEqual(made.brief.parts[1].slots.map(({ id, ask, kind, of, label }) => [id, ask, kind, of, label]), [
    ['S1.1', 'names of moss programs', 'list', undefined, undefined],
    ['S1.2', 'store or database required by the moss program', 'name', 'S1.1', 'Store'],
    ['S1.3', 'licence of the moss program', 'name', 'S1.1', 'Licence'],
  ]);
});

test('"the second one" is one more thing of a list, and a question about each thing stays one', async (t) => {
  const { made } = await plan(t, 'Which programs turn moss notes into a website, and are they still changed?', {
    kind: 'list', takenForGranted: [], parts: [{ part: 'Programs for moss notes', queries: [], slots: [
      slotOf('name of the first program', 'name'), slotOf('name of the second program', 'name'),
      { slot: 'still_changed', want: 'whether the program was changed this year', form: 'yes or no' },
    ] }],
  });
  assert.deepEqual(made.brief.parts[1].slots.map(({ id, kind, of }) => [id, kind, of]),
    [['S1.1', 'list', undefined], ['S1.2', 'yes or no', 'S1.1']]);
});

test('whoever asks for the newest gets only what is not old', async (t) => {
  const { made } = await plan(t, 'What is the latest version of mossy?',
    { kind: 'fact', parts: [{ part: 'Version of mossy', slots: [slotOf('version number of mossy')] }] });
  assert.deepEqual([made.brief.kind, made.brief.parts[1].slots[0].maxAgeMonths], ['latest', 12]);
});

test('no plan: nonsense twice, or a plan for another question; the question itself goes on', async (t) => {
  const question = 'How long is the Marbeck Viaduct?';
  const other = { kind: 'fact', parts: [{ part: 'Best pizza recipe', slots: [slotOf('oven temperature')] }] };
  for (const answer of ['no idea', {}, [], { parts: 7 }, { parts: [null, 3, {}] }, other]) {
    const { made, asked, steps } = await plan(t, question, [answer, answer]);
    assert.equal(made, null, JSON.stringify(answer));
    assert.deepEqual([asked.length, steps], [2, ['deep:plan', 'deep:plan:again']]);
  }
  const { brief, queries } = planByCode({ question, today: TODAY });
  assert.deepEqual(brief.parts[1].slots.map(({ id, ask, kind }) => [id, ask, kind]), [['S1.1', question, 'number']]);
  assert.deepEqual([brief.kind, queries[0].query], ['fact', 'How long is the Marbeck Viaduct']);
  assert.equal(planByCode({ question: 'Wer baute den Turm?', today: TODAY }).brief.parts[1].slots[0].kind, 'name');
});

const REGISTERS = [{ place: 'npm', holds: 'JavaScript and Node.js' }, { place: 'PyPI', holds: 'Python' }];

test('packages are asked for only when a register is there that knows them', async (t) => {
  const question = 'Which Node.js does Mossy 5 need?';
  const answer = { kind: 'fact', parts: [{ part: 'Node.js for Mossy', slots: [slotOf('version of Node.js')] }],
    packages: [{ name: 'mossy', version: '5.0.0', place: 'npm' }, { name: 'kelp', version: '', place: 'npm' }] };
  const { made, asked } = await plan(t, question, answer, { registers: REGISTERS });
  assert.deepEqual(made.packages, [{ name: 'mossy', version: '5', place: 'npm' }]);
  const without = await plan(t, question, answer);
  assert.deepEqual(without.made.packages, []);
  // The rest of the prompt is the same: only the points at the end are new.
  const [added] = /\n8\. packages: [^\n]*\n9\. suggested: [^\n]*/.exec(asked[0].prompt) ?? [''];
  assert.match(added, /npm \(JavaScript and Node\.js\) or PyPI \(Python\)/);
  const { schema, ...rest } = planPrompt({ question, today: TODAY, parts: 4, known: [], registers: REGISTERS });
  const { schema: old, ...measured } = planPrompt({ question, today: TODAY, parts: 4, known: [] });
  const none = { packages: undefined, suggested: undefined };
  assert.deepEqual({ ...rest, user: rest.user.replace(added, ''), example: { ...rest.example, ...none } },
    { ...measured, example: { ...measured.example, ...none } });
  assert.deepEqual(schema.properties.packages.items.properties.place.enum, ['npm', 'PyPI']);
  assert.ok(!('packages' in old.properties) && !('suggested' in old.properties));
  assert.doesNotMatch(measured.user, /packages:|suggested:/);
  // A site for code can be asked for a name when there is no register at all.
  const alone = planPrompt({ question, today: TODAY, parts: 4, known: [], hasProjects: true });
  assert.match(alone.user, /\n8\. suggested: /);
  assert.deepEqual([alone.schema.required.includes('packages'), alone.schema.required.includes('suggested')],
    [false, true]);
});

test('one point asks for one thing, also when the plan joins four of them', async (t) => {
  const joined = { slot: 'zod_facts', form: 'text', want: 'current version, license, release date of first version, '
    + 'and npm download/star count for Mossy' };
  const { made } = await plan(t, 'Which version, license and popularity has Mossy, and who keeps it?', {
    kind: 'fact', parts: [{ part: 'Facts about Mossy', slots: [joined, slotOf('names of the people who keep Mossy')] }],
  });
  assert.deepEqual(made.brief.parts[1].slots.map(({ id, ask, kind }) => [id, ask, kind]), [
    ['S1.1', 'current version for Mossy', 'explanation'], ['S1.2', 'license for Mossy', 'explanation'],
    ['S1.3', 'release date of first version for Mossy', 'date'],
    ['S1.4', 'npm download/star count for Mossy', 'number'],
    ['S1.5', 'names of the people who keep Mossy', 'explanation'],
  ]);
});

const HARBOURS = 'Which open source tide programs are actively maintained and free, and what do they run on?';
const facts = ({ brief }) => brief.parts[1].slots.map(({ kind, label, condition }) =>
  [kind, label, ...(condition ? [condition] : [])].join(' | '));

test('what a question demands of every thing of a list is looked for about each of them', async (t) => {
  const part = (...slots) => [{ part: 'Tide programs', queries: [], slots }];
  // The plan does not think of it at all.
  const forgotten = await plan(t, HARBOURS, { kind: 'list', demands: ['open source', 'free', 'popular'],
    parts: part(slotOf('names of tide programs', 'name'), slotOf('system it runs on')) });
  assert.deepEqual(facts(forgotten.made), ['list | Names of tide programs', 'explanation | System it runs on',
    'yes or no | Free | free', 'date | Last change | actively maintained']);
  // It asks in a form that no register can answer, and for more than a table has room for.
  const full = await plan(t, HARBOURS, { kind: 'list', parts: [
    ...part(slotOf('names of tide programs', 'name'), slotOf('system it runs on'), slotOf('licence of the program'),
      slotOf('language of the program')),
    ...part({ slot: 'maintained', want: 'whether the program is actively maintained', form: 'yes or no' },
      slotOf('size of the program', 'number')),
  ] });
  assert.deepEqual(facts(full.made), ['list | Names of tide programs', 'explanation | System it runs on',
    'explanation | Licence of the program', 'explanation | Language of the program',
    'date | Maintained | actively maintained']);
  // A question for one fact demands nothing of anybody.
  const one = await plan(t, 'Is Mossy still maintained?', { kind: 'claim check', demands: ['still maintained'],
    parts: [{ part: 'State of Mossy', slots: [slotOf('whether Mossy is maintained', 'yes or no')] }] });
  assert.deepEqual(facts(one.made), ['yes or no | Whether Mossy is maintained']);
});

test('names that the plan suggests are leads, and only a question for things of a kind has any', async (t) => {
  const answer = { kind: 'list', packages: [],
    parts: [{ part: 'Tide programs for Python', slots: [slotOf('tide programs', 'name')] }],
    suggested: [{ name: 'kelp', place: 'npm' }, { name: 'Fern Pot', place: '' }] };
  const { made } = await plan(t, 'Which tide programs are there for Python?', answer, { registers: REGISTERS });
  assert.deepEqual([made.packages, made.leads],
    [[], [{ name: 'kelp', place: 'PyPI' }, { name: 'Fern-Pot', place: 'PyPI' }]]);
  assert.ok(!JSON.stringify(made.brief).includes('kelp'), 'nothing in the plan rests on them');
  const fact = await plan(t, 'When was the first tide program written?', { ...answer, kind: 'fact' },
    { registers: REGISTERS });
  assert.deepEqual(fact.made.leads, []);
});

test('what was found about the premise may name a package too', async (t) => {
  const brief = briefFor('Why did it stop?', [slot('S1.1', 'whether it stopped')]);
  const answer = { kind: 'explanation', packages: [{ name: 'kelp-py', version: '', place: 'PyPI' }],
    parts: [{ part: 'Why the tool stopped', slots: [slotOf('why the tool stopped')] }] };
  const { made } = await plan(t, 'Why did the Python tool stop?', answer,
    { first: { brief, known: ['kelp-py stopped.'] }, registers: REGISTERS });
  assert.deepEqual(made.packages.map(({ name }) => name), ['kelp-py']);
});
