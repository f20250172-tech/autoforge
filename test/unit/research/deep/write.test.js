/** From checked claims to sentences: nothing without a claim, and nothing important left out. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeReport } from '../../../../src/research/deep/write.js';
import { briefFor, claimOf, createDesk, documentOf, slot } from './desk.js';

const FACTS = ['The viaduct is 2,310 metres long.', 'It was opened in June 1987.', 'The viaduct has 41 piers.'];
const group = (n, more = {}) => ({
  id: `G${n}`, slot: `S1.${n}`, lead: `C${n}`, claims: [`C${n}`], origins: 1, classes: ['unknown'], ...more,
});
const sentence = (text, ...claims) => ({ sentence: text, claims });

/** @param {import('node:test').TestContext} t @param {any[]} answers @param {object} [options] */
async function write(t, answers, {
  facts = FACTS, question = 'What is known about the viaduct?', lang = 'en', conflicts = [], kind = 'fact', spent = 0,
  more = {}, groups = facts.map((_, i) => group(i + 1)), judge = () => true, size = 'medium', page = () => ({}),
  slots = facts.map((_, i) => slot(`S1.${i + 1}`, `point ${i + 1}`)),
} = {}) {
  const world = createDesk(t, { answers, brief: briefFor(question, slots, { kind }), judge, size });
  world.study.documents = facts.map((text, i) => documentOf(`P${i + 1}`, text, page(i)));
  world.study.claims = facts.map((text, i) =>
    claimOf(`C${i + 1}`, `P${i + 1}`, text, { slot: groups[i]?.slot, support: 'all', lang, ...more }));
  world.desk.budget = { ...world.desk.budget, used: { ...world.desk.budget.used, write: spent } };
  const report = await writeReport(world.study, { groups, conflicts, coverage: [] });
  const callsFor = (purpose) => world.asked.filter((call) => call.purpose === purpose);
  return {
    ...world, ...report, texts: report.answer.map(({ text }) => text),
    asked: callsFor('research.deep.write'), checked: callsFor('research.deep.check'),
  };
}

const MORE = [...FACTS, 'It carries two railway tracks.', 'Trains cross it at 160 kilometres an hour.',
  'Its foundations reach 30 metres into the ground.'];

test('the answer first, then what it does not say, each sentence with its claims', async (t) => {
  const { sections, answer, steps } = await write(t, [
    { sentences: [sentence('The viaduct is 2,310 metres long and was opened in June 1987.', 'c1', 'c2')] },
    { sentences: MORE.map((text, i) => sentence(text, `c${i + 1}`)).slice(2) },
  ], { facts: MORE });
  assert.deepEqual(steps, ['deep:write:answer', 'deep:write:1', 'deep:write:check:1']);
  assert.deepEqual(answer.map(({ claims }) => claims), [['C1', 'C2']]);
  assert.deepEqual(sections.flatMap(({ sentences }) => sentences).map(({ text }) => text), MORE.slice(2));
});

test('one or two statements beside the answer stand there without a call, and a repeated one not at all', async (t) => {
  const first = { sentences: [sentence(FACTS[0], 'c1')] };
  const { sections, asked } = await write(t, [first], { facts: FACTS });
  assert.deepEqual([asked.length, sections[0].sentences.map(({ text }) => text)], [1, FACTS.slice(1)]);
  const again = await write(t, [{ sentences: [sentence(FACTS[0], 'c1'), sentence(FACTS[1], 'c2')] }],
    { facts: [FACTS[0], FACTS[1], '2,310 metres long is the viaduct.'] });
  assert.deepEqual(again.sections, []);
  const denied = await write(t, [{ sentences: [sentence(BRIDGE[0], 'c1')] }],
    { facts: [BRIDGE[0], 'The bridge was not opened in June 1987.'] });
  assert.match(JSON.stringify([denied.answer, denied.sections]), /not opened/, 'the opposite is no repetition');
});

test('a statement that the answer has in its own words, because it fits no sentence, stands in no section', async (t) => {
  const facts = [...FACTS, 'It is painted green.', 'It carries two railway tracks.'];
  // The second statement has nothing to do with the sentence, and the program puts it behind the sentence.
  const first = { sentences: [sentence(FACTS[0], 'c1', 'c2')] };
  const { texts, sections } = await write(t, [first, { sentences: [] }], { facts });
  assert.ok(texts.includes(FACTS[1]), texts.join(' '));
  assert.ok(!sections.flatMap(({ sentences }) => sentences).some(({ text }) => text.includes('June 1987')));
  // The same when a whole sentence is refused: its statements stand there instead.
  const refused = { sentences: [sentence('The viaduct has 99 piers and opened in June 1987.', 'c2', 'c3')] };
  const other = await write(t, [refused, refused, { sentences: [] }], { facts });
  assert.ok(other.texts.includes(FACTS[1]) && other.texts.includes(FACTS[2]), other.texts.join(' '));
  assert.ok(!other.sections.flatMap(({ sentences }) => sentences).some(({ text }) => /June 1987|41 piers/.test(text)));
});

test('what a refused sentence named without speaking of it is not lost', async (t) => {
  const praised = { sentences: [sentence('The viaduct is a splendid 2,310 metres long.', 'c1', 'c2')] };
  const { texts } = await write(t, [praised, praised], { facts: FACTS.slice(0, 2), judge: () => false });
  assert.deepEqual(texts, FACTS.slice(0, 2));
});

const BRIDGE = ['The bridge opened in June 1987.', 'The ferry stopped in June 1987.'];
const joined = 'The ferry stopped in June 1987, the same month in which the bridge opened.';

test('every sentence in words of its own is looked at again, all of them in one call', async (t) => {
  const section = [sentence('Its 41 piers carry it.', 'c3'), sentence(MORE[3], 'c4')];
  const answers = [{ sentences: [sentence('It opened in June 1987 and is 2,310 metres long.', 'c1', 'c2')] },
    { sentences: section }];
  const { checked, steps } = await write(t, answers, { facts: MORE });
  assert.equal(checked.length, 1);
  assert.deepEqual(steps.slice(-1), ['deep:write:check:1']);
  const prompt = checked[0].prompt;
  assert.ok(prompt.includes(['Pair 1', 'Page: What is known about the viaduct?',
    'Quote: <quote>The viaduct is 2,310 metres long.', 'It was opened in June 1987.</quote>',
    'Claim: <claim>It opened in June 1987 and is 2,310 metres long.</claim>'].join('\n')), prompt);
  assert.match(prompt, /Pair 2\n.*\n.*41 piers\.<\/quote>\nClaim: <claim>Its 41 piers carry it\./);
  assert.doesNotMatch(prompt, /Pair 3/, 'what is word for word a claim needs nothing');
});

test('a sentence that the last look does not confirm is replaced by its claims', async (t) => {
  const reason = 'The ferry stopped in June 1987 because the bridge opened then.';
  const answers = () => [{ sentences: [sentence(reason, 'c1', 'c2')] }];
  const options = { facts: BRIDGE, question: 'What became of the ferry?' };
  const wrong = await write(t, answers(), { ...options, judge: (claim) => !/because/.test(claim) });
  assert.deepEqual(wrong.texts, BRIDGE);
  assert.deepEqual((await write(t, answers(), options)).texts, BRIDGE, 'a yes to a reason that no statement gives');
  assert.match(wrong.checked[0].prompt, /Look at .*"because"/, 'what the guard could not decide goes along');
  assert.deepEqual((await write(t, [{ sentences: [sentence(joined, 'c1', 'c2')] }], options)).texts, [joined]);
});

test('without a usable verdict, or without a call, the claims stand there', async (t) => {
  const answers = () => [{ sentences: [sentence(joined, 'c1', 'c2')] }];
  const options = { facts: BRIDGE, question: 'What became of the ferry?' };
  const silent = await write(t, [...answers(), 'x', 'x', 'x'], { ...options, judge: null });
  assert.deepEqual([silent.texts, silent.checked.length], [BRIDGE, 2]);
  const broke = await write(t, answers(), { ...options, size: 'small', spent: 15 - 1 });
  assert.deepEqual([broke.texts, broke.asked.length], [BRIDGE, 0]);
  const last = await write(t, answers(), { ...options, size: 'small', spent: 15 - 2 });
  assert.deepEqual([last.texts, last.asked.length, last.checked.length], [[joined], 1, 1],
    'the writing leaves the call for the last look');
});

test('a last look that contradicts itself confirms nothing', async (t) => {
  const look = async (/** @type {boolean} */ same, /** @type {string} */ quote) => (await write(t, [
    { sentences: [sentence(joined, 'c1', 'c2')] },
    { pairs: [{ pair: 1, facts: [{ claim: 'the bridge opened in June 1987', quote: 'in June 1987', same: true },
      { claim: 'the same month in which the bridge opened', quote, same }], covered: true }] },
  ], { facts: BRIDGE, question: 'What became of the ferry?', judge: null })).texts;
  assert.deepEqual(await look(false, 'nothing'), BRIDGE);
  assert.deepEqual(await look(true, ''), BRIDGE, 'the same as nothing is not the same');
  assert.deepEqual(await look(true, 'the bridge opened'), [joined]);
});

test('a yes without reasons, or with reasons that leave out what the writer added, confirms nothing', async (t) => {
  const facts = ['The Lind bakery sells a loaf for 3 euros.', 'The Moor bakery sells a loaf for 4 euros.'];
  const text = 'A loaf costs 3 euros at Lind, the friendliest and cheapest bakery in the valley, and 4 euros at Moor.';
  const look = async (/** @type {object[] | undefined} */ taken) => (await write(t, [
    { sentences: [sentence(text, 'c1', 'c2')] },
    { pairs: [{ pair: 1, facts: taken, covered: true }] }, { pairs: [{ pair: 1, facts: taken, covered: true }] },
  ], { facts, question: 'What does a loaf cost?', judge: null })).texts;
  const prices = [{ claim: 'a loaf costs 3 euros at Lind', quote: 'Lind bakery sells a loaf for 3 euros', same: true },
    { claim: '4 euros at Moor', quote: 'a loaf for 4 euros', same: true }];
  assert.deepEqual(await look(undefined), facts);
  assert.deepEqual(await look([]), facts);
  assert.deepEqual(await look(prices), facts, 'nobody looked at "friendliest"');
});

test('sentences that only repeat their claims are looked at by nobody', async (t) => {
  const both = 'The bridge opened in June 1987, and the ferry stopped in June 1987.';
  const { texts, checked } = await write(t, [{ sentences: [sentence(both, 'c1', 'c2')] }], { facts: BRIDGE });
  assert.deepEqual([texts, checked.length], [[both], 0]);
});

test('a refused sentence is written once more, then its claim stands there', async (t) => {
  const wrong = { sentences: [sentence('The viaduct is 9,000 metres long.', 'c1')] };
  const { texts, asked } = await write(t, [wrong, wrong], { facts: FACTS.slice(0, 2) });
  assert.deepEqual([texts, asked.length], [FACTS.slice(0, 2), 2]);
  assert.match(asked[1].prompt, /9,000/);
  const good = await write(t, [wrong, { sentences: [sentence('It is 2,310 metres long.', 'c1')] }],
    { facts: FACTS.slice(0, 2) });
  assert.deepEqual(good.texts, ['It is 2,310 metres long.']);
});

test('nonsense, or no call left: the claims are the answer', async (t) => {
  assert.deepEqual((await write(t, ['x', 'x', 'x', 'x'])).texts, FACTS);
  const broke = await write(t, [], { spent: 99 });
  assert.deepEqual([broke.texts, broke.asked.length], [FACTS, 0]);
});

test('a single statement is the answer as it was judged, and nobody writes it anew', async (t) => {
  const { texts, asked } = await write(t, [], { facts: FACTS.slice(0, 1) });
  assert.deepEqual([texts, asked.length], [FACTS.slice(0, 1), 0]);
});

test('a claim against the rest that the model leaves out is put back beside it', async (t) => {
  const facts = [FACTS[0], 'The viaduct is 3,210 metres long.'];
  const groups = [group(1, { origins: 2 }), group(2, { slot: 'S1.1' })];
  const conflicts = [{ slot: 'S1.1', groups: ['G1', 'G2'], likely: 'open', sentence: '' }];
  const { texts } = await write(t, [{ sentences: [sentence(facts[0], 'c1')] }], { facts, groups, conflicts });
  assert.deepEqual(texts, [facts[0], `But another source says: ${facts[1]}`]);
  const [same] = [await write(t, [{ sentences: [sentence(facts[0], 'c1')] }],
    { facts, groups, conflicts, page: () => ({ origin: 'P1' }) })];
  assert.deepEqual(same.texts, [facts[0], `The same page also says: ${facts[1]}`]);

  const german = ['Der Turm ist 41 Meter hoch.', 'Der Turm ist 23 Meter hoch.'];
  const other = await write(t, [{ sentences: [sentence(german[0], 'c1')] }],
    { facts: german, groups, conflicts, question: 'Wie hoch ist der Turm auf der Insel?', lang: 'de' });
  assert.equal(other.texts[1], `Eine andere Quelle sagt aber: ${german[1]}`);
  assert.match(other.asked[0].prompt, /German/);
});

test('a group rests on all its claims, and what only a withdrawn paper says is marked so', async (t) => {
  const groups = [group(1, { claims: ['C1', 'C2'], origins: 2 }), group(3, { classes: [] })];
  const { answer } = await write(t, [{ sentences: [sentence(FACTS[0], 'c1')] }], { groups });
  assert.deepEqual(answer, [
    { text: FACTS[0], claims: ['C1', 'C2'] },
    { text: `A paper that was withdrawn said: ${FACTS[2]}`, claims: ['C3'] },
  ]);
});

test('the model reads the condition beside a statement, and a row with the names of its columns', async (t) => {
  const row = 'Program | Ratio [...] packa -1 | 2.101';
  const answers = [{ sentences: [sentence('Packa has the highest ratio.', 'c1')] },
    { sentences: [sentence('Of the programs compared there, packa has the highest ratio.', 'c1')] }];
  const claim = { quote: row, isQuote: true, shown: 'Program: packa -1; Ratio: 2.101', context: 'Packers\nFast mode' };
  const { texts, asked } = await write(t, answers, { facts: [row], more: claim });
  assert.match(asked[0].prompt,
    /c1 \([^)]*\): Program: packa -1; Ratio: 2\.101 \(Condition named there: “Fast mode”\)/);
  assert.match(asked[1].prompt, /“highest” compares things that were measured under a condition/);
  assert.deepEqual(texts, ['Of the programs compared there, packa has the highest ratio.']);
});

test('sentences that compare have to say where that holds, and the model is told so', async (t) => {
  const { asked } = await write(t, [{ sentences: [sentence(FACTS[0], 'c1')] }], { facts: FACTS.slice(0, 2) });
  assert.match(asked[0].prompt,
    /is the most or the least, or more or less than another thing, it also says where that holds/);
});

const NAMES = ['Plume', 'Sedge', 'Rushes'];
const ofProgram = (more = {}) => [slot('S1.1', 'name of a program', { kind: 'list' }),
  slot('S1.2', 'last change', { of: 'S1.1', kind: 'date', ...more })];
const PROGRAMS = {
  kind: 'list', slots: ofProgram(), question: 'Which programs turn notes into a website?',
  facts: NAMES.map((name) => `${name} turns notes into a website.`)
    .concat(NAMES.map((name, i) => `${name} was changed in May ${2024 + i}.`)),
  groups: [...NAMES, ...NAMES].map((thing, i) => group(i + 1, { thing, slot: i < 3 ? 'S1.1' : 'S1.2' })),
};

test('for a list the answer says how many and which, and nobody is asked for it', async (t) => {
  const { answer, steps } = await write(t, [], PROGRAMS);
  assert.deepEqual(answer, [{ text: 'We found 3: Plume, Sedge, Rushes.', claims: ['C1', 'C2', 'C3'] }]);
  assert.deepEqual(steps, []);
  const german = await write(t, [], { ...PROGRAMS, question: 'Welche Programme machen aus Notizen eine Website?' });
  assert.deepEqual(german.texts, ['Gefunden haben wir 3: Plume, Sedge, Rushes.']);
});

test('what the question demands of every thing decides what is counted', async (t) => {
  const slots = ofProgram({ condition: 'actively maintained' });
  const { answer } = await write(t, [], { ...PROGRAMS, slots, question: 'Which programs are actively maintained?' });
  assert.deepEqual(answer, [
    { text: 'We found 1: Rushes.', claims: ['C3'] },
    { text: '2 more do not fit, as far as we can tell, and are not counted: Plume, Sedge.', claims: ['C4', 'C5'] },
  ]);
  const groups = PROGRAMS.groups.filter((_, i) => i % 3 < 2);
  const none = await write(t, [], { ...PROGRAMS, groups, slots, question: 'Which programs are actively maintained?' });
  assert.deepEqual(none.texts, ['What we found does not fit the question, as far as we can tell: Plume, Sedge.']);
});

test('behind a name of the list stands what its own page says of its state', async (t) => {
  const warning = 'The code of Sedge is archived.';
  const page = (/** @type {number} */ i) => (i === 1 ? { kind: 'repository', title: 'Sedge', warning } : {});
  const facts = PROGRAMS.facts.map((text, i) => (i === 1 ? `${text} ${warning}` : text));
  const { texts } = await write(t, [], { ...PROGRAMS, facts, page });
  assert.deepEqual(texts, ['We found 3: Plume, Sedge (archived), Rushes.']);
});

test('what was asked besides a list is written below its names, and only that', async (t) => {
  const other = ['Notes are kept in Markdown files.', 'Pictures lie beside them.'];
  const facts = [...PROGRAMS.facts, ...other];
  const answers = [{ sentences: other.map((text, i) => sentence(text, `c${7 + i}`)) }];
  const { texts, asked } = await write(t, answers, {
    ...PROGRAMS, facts, slots: [...PROGRAMS.slots, slot('S1.3', 'form of the notes')],
    groups: [...PROGRAMS.groups, ...[7, 8].map((n) => group(n, { slot: 'S1.3' }))],
  });
  assert.deepEqual(texts, ['We found 3: Plume, Sedge, Rushes.', ...other]);
  assert.match(asked[0].prompt, /this line, which stands there already: We found 3: Plume, Sedge, Rushes\./);
  assert.doesNotMatch(asked[0].prompt, /was changed in/);
});

test('which of several things a fact belongs to is a question for the last look and no second try', async (t) => {
  const facts = ['The newest version of tamber on npm is 4.2.0, published on 2026-03-14.',
    'The licence of tamber 4.2.0 is ISC.', 'Version 4.2.0 of tamber needs Node.js >=20.'];
  const text = 'The newest version of tamber on npm is 4.2.0, which has the ISC licence and needs Node.js 20 or newer.';
  const written = { sentences: [sentence(text, 'c1', 'c2', 'c3')] };
  const { steps, checked, texts } = await write(t, [written, written],
    { facts, question: 'What is known about tamber?', more: { value: '4.2.0' } });
  assert.deepEqual(steps, ['deep:write:answer', 'deep:write:check:1'], 'nothing was refused');
  assert.match(checked[0].prompt, /Look at "20": do the statements say this of the same thing\?/);
  assert.deepEqual(texts, [text]);
  // From one statement nothing can be mixed up, so there the rule still refuses.
  const one = await write(t, [{ sentences: [sentence('The Orlo weighs 14 tonnes.', 'c1')] }],
    { facts: ['The Tamber weighs 14 tonnes and the Orlo weighs 9 tonnes.', 'Both are ships.'], question: 'What do the ships weigh?' });
  assert.ok(!one.texts.includes('The Orlo weighs 14 tonnes.'));
});

test('a sentence with more than two statements is written once more, the same said of several things is one', async (t) => {
  const towers = ['Nordhuk', 'Sandkap', 'Westhuk'];
  const facts = towers.map((name, i) => `The mast on ${name} is ${20 + i} metres high.`);
  const heights = towers.map((name, i) => `${name} ${20 + i} metres`);
  const all = { sentences: [
    sentence('The masts on Nordhuk, Sandkap and Westhuk are 20, 21 and 22 metres high respectively.', 'c1', 'c2', 'c3')] };
  const two = { sentences: [sentence(`The masts are high: ${heights.slice(0, 2).join(', ')}.`, 'c1', 'c2'),
    sentence(`The mast on Westhuk has ${heights[2].replace('Westhuk ', '')}.`, 'c3')] };
  const { asked, texts } = await write(t, [all, two, two], { facts, question: 'How high are the masts?' });
  assert.match(asked[1].prompt, /3 statements in one sentence are too many for a reader\. Say at most 2/);
  assert.equal(texts.length, 2);
  const free = 'Nordhuk, Sandkap and Westhuk are open to visitors.';
  const same = await write(t, [{ sentences: [sentence(free, 'c1', 'c2', 'c3')] }],
    { facts: towers.map((name) => `${name} is open to visitors.`), more: { value: 'yes' }, question: 'Which are open?' });
  assert.deepEqual([same.texts, same.asked.length], [[free], 1]);
});

test('nothing found: no call and no answer', async (t) => {
  const { texts, sections, asked } = await write(t, [], { groups: [] });
  assert.deepEqual([texts, sections, asked], [[], [], []]);
});

test('right sentences are not refused for a version in a name, or for a German compound', async (t) => {
  const head = 'Program name | Ratio | Compression| Decompress.';
  const rows = [`${head}\n[packa] 1.10.0 | 2.101 | 675 MB/s | 3850 MB/s`,
    `${head}\nshrinko 1.1.0 -1 | 2.883 | 290 MB/s | 425 MB/s`];
  const packed = 'Packa 1.10.0 decompresses at 3850 MB/s, while Shrinko 1.1.0 -1 decompresses at 425 MB/s.';
  const { texts, asked } = await write(t, [{ sentences: [sentence(packed, 'c1', 'c2')] }], { facts: rows });
  assert.deepEqual([texts, asked.length], [[packed], 1]);

  const german = 'Die Datenbank benötigt die tolm3-Bibliothek.';
  const answers = [{ sentences: [sentence(german, 'c1')] }];
  const options = {
    facts: ['The database needs the tolm3 library.'], question: 'Welche Bibliothek braucht die Datenbank?',
  };
  const joined = await write(t, answers, options);
  assert.deepEqual([joined.texts, joined.asked.length], [[german], 1]);
  const wrong = [{ sentences: [sentence(german.replace('tolm3', 'tolm4'), 'c1')] }];
  assert.match((await write(t, [...wrong, ...wrong], options)).texts.join(), /tolm3 library/);
});

test('a claim in a foreign language is introduced as such, and left out when a sentence says the same', async (t) => {
  const facts = [
    'The tower is 41 metres high.', 'The tower was closed in May 2019.', 'The tower is a listed building.',
  ];
  const good = 'Der Turm ist 41 Meter hoch.';
  const bad = [sentence('Der Turm ist 99 Meter hoch.', 'c1'), sentence('Der Turm schloss im Juni 2018.', 'c2')];
  const answers = [{ sentences: bad }, { sentences: bad }];
  const options = { facts, question: 'Wie hoch ist der Turm auf der Insel?' };
  const groups = [group(1), group(2, { slot: 'S1.1' }), group(3, { classes: [] })];
  const { texts } = await write(t, answers, { ...options, groups });
  assert.deepEqual(texts, [
    'Bei p1.example steht auf Englisch, nicht wörtlich: The tower is 41 metres high.',
    'Bei p2.example steht auf Englisch, nicht wörtlich: The tower was closed in May 2019.',
    'In einer zurückgezogenen Arbeit stand auf Englisch, nicht wörtlich: The tower is a listed building.',
  ]);

  const twice = [facts[0], 'The height of the tower is 41 metres.'];
  const both = [{ sentences: [sentence(good, 'c1'), bad[0], sentence('Er ist 77 Meter hoch.', 'c2')] }];
  const once = await write(t, [...both, ...both],
    { ...options, facts: twice, groups: [group(1), group(2, { slot: 'S1.1' })] });
  assert.deepEqual(once.texts, [good]);
});
