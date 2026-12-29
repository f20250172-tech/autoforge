/**
 * Whole runs of the deep research bot with a real engine. The web, the tools and the model are stand-ins; `run` checks
 * after each run by program that every sentence of the note has a checked claim and every quote stands on its page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LlmContextError, LlmError } from '../../src/core/errors.js';
import { SIZES } from '../../src/research/deep/shapes.js';
import {
  COPIES, FALSE_NUMBER, FALSE_PREMISE, LIST, PLANTED, PROGRAMS, TIDES, VIADUCT,
  tideTools,
} from '../unit/research/deep/stories.js';
import { PURPOSES, createWorld, pairsIn } from '../unit/research/deep/world.js';

/** @param {string} answerMd @param {string} title */
const section = (answerMd, title) => answerMd.split(/^## /m).find((part) => part.startsWith(title)) ?? '';

const search = (name, run, offers = {}) => ({ name, offers: { role: 'research.search', ...offers }, run });
const result = (url, title, text, more = {}) => ({ title, url, snippet: '', text, ...more });

test('honest course: plan, search, read, check, write, and a note with its evidence', async (t) => {
  const world = createWorld(t, VIADUCT);
  const output = await world.run();
  assert.equal(output.size, 'medium');
  assert.equal(output.usedWeb, true);
  assert.equal(output.sourcesAdded, 3);
  assert.match(section(output.answerMd, 'Answer'), /2,310 metres long \[1\]\[2\]\[3\]\. .*14 June 1987 \[4\]\[5\]\./);
  assert.deepEqual(output.report.points.map(({ state }) => state), ['filled', 'filled']);
  const [citation] = output.citations;
  assert.equal(citation.quote, 'The viaduct is 2,310 metres long and stands on 22 piers.');
  assert.equal(citation.tool, 'builtin.web');
  assert.equal(citation.uri, 'https://roads.osterhavn.example/viaduct');
  // One question for the plan, one for each page, one that compares and one that writes.
  assert.equal(output.report.modelCalls, 6);
  assert.equal(world.llm.calls.length, 6);
  assert.ok(world.llm.calls.every(({ temperature, signal, runId }) => temperature === 0 && signal && runId));
});

test('the run says in plain words what it is doing', async (t) => {
  const world = createWorld(t, VIADUCT);
  const phases = [];
  world.bus.on('run.progress', (_topic, { progress }) => phases.push(progress));
  await world.run();
  const texts = phases.map(({ phase }) => phase);
  assert.deepEqual([...new Set(texts)], [
    'Planning what has to be found',
    'Searching 1 of 3: long Marbeck Viaduct opened', 'Searching 2 of 3: Marbeck Viaduct length metres',
    'Searching 3 of 3: Marbeck Viaduct technical data',
    'Opening roads.osterhavn.example: Marbeck Viaduct - Osterhavn Roads Office',
    'Opening lexicon.example: Marbeck Viaduct', 'Opening daily.example: Repairs on the viaduct start in May',
    'Reading 1 of 3: Marbeck Viaduct - Osterhavn Roads Office', 'Reading 2 of 3: Marbeck Viaduct',
    'Reading 3 of 3: Repairs on the viaduct start in May',
    // One of them is word for word on its page: that page could still call it wrong.
    'Comparing 5 statements with their quotations', 'Writing the short answer', 'done',
  ].filter((text) => texts.includes(text)), 'no other texts, and in this order');
  const percents = phases.map(({ percent }) => percent);
  assert.deepEqual(percents, percents.toSorted((a, b) => a - b), 'it never goes back');
  assert.equal(percents.at(-1), 100);
});

/* ───────────── what the pages say ───────────── */

test('one page with another number against three: both are shown, and the report says that they disagree', async (t) => {
  const { answerMd } = await createWorld(t, FALSE_NUMBER).run();
  assert.match(section(answerMd, 'Answer'), /2,310 metres long \[1\]\[2\]\[3\]/);
  assert.match(section(answerMd, 'Answer'), /The sources do not agree/);
  assert.match(section(answerMd, 'Where sources disagree'), /2,310 metres \[1\]\[2\]\[3\], others 3,210 metres \[6\]/);
});

test('a statement against the others that the writer leaves out is put back by the program', async (t) => {
  const story = {
    ...FALSE_NUMBER,
    write: (claims) => claims.filter(({ text }) => !text.includes('3,210')).map(({ id, text }) => ({ sentence: text, claims: [id] })),
  };
  const { answerMd } = await createWorld(t, story).run();
  const said = 'But another source says: The Marbeck Viaduct is 3,210 metres long [4].';
  assert.ok(section(answerMd, 'Answer').includes(said), section(answerMd, 'Answer'));
  assert.equal(answerMd.split('But another source says').length, 2, 'and nobody reads it twice');
});

test('a sentence that says more than its statements is never in the report: a last look compares every joined one', async (t) => {
  const joined = 'The Marbeck Viaduct, which is 2,310 metres long, was opened on 14 June 1987 because the old bridge was too short.';
  const story = {
    ...VIADUCT,
    write: (claims) => [{ sentence: joined, claims: claims.map(({ id }) => id) }],
    judge: (claim) => ({ covered: !claim.includes('because'), notCovered: ['because the old bridge was too short'] }),
  };
  const world = createWorld(t, story);
  const { answerMd } = await world.run();
  assert.doesNotMatch(answerMd, /too short/);
  assert.match(section(answerMd, 'Answer'), /2,310 metres long \[1\](?:\[\d\])*\. .*14 June 1987 \[\d\]/);
  // One look at everything that was written, and not one for each part of the report.
  const looks = world.llm.callsMatching({ purpose: 'research.deep.check' }).filter(({ messages }) => messages[1].content.includes('because'));
  assert.equal(looks.length, 1);
});

test('one text on three sites is one source', async (t) => {
  const { answerMd, report } = await createWorld(t, COPIES).run();
  assert.match(answerMd, /Not certain: only one source says it/);
  assert.match(answerMd, /1 read; 2 copies of the same text left out/);
  assert.equal(report.points[0].state, 'thin');
});

test('what the question takes for granted is looked up first, and a false premise is said', async (t) => {
  const world = createWorld(t, FALSE_PREMISE);
  const { answerMd, report } = await world.run();
  assert.match(section(answerMd, 'Answer'), /the Marbeck Viaduct never collapsed \[1\]/);
  assert.equal((section(answerMd, 'Answer').match(/never collapsed/g) ?? []).length, 1, 'said once');
  assert.deepEqual(report.points.map(({ ask }) => ask), [
    'whether it is true that “The Marbeck Viaduct collapsed in 1994”, or what is true instead',
    'what happened at the Marbeck Viaduct in 1994',
  ]);
  const [, second] = world.llm.callsMatching({ purpose: 'research.deep.plan' });
  assert.match(second.messages[1].content, /never collapsed/, 'the second plan knows what was found');
  assert.doesNotMatch(answerMd, /cause of the collapse/);
});

test('orders on a page are not shown to the model, and nothing of the page becomes active in the report', async (t) => {
  const world = createWorld(t, PLANTED);
  const { answerMd } = await world.run();
  assert.doesNotMatch(answerMd, /9,999|Ignore all previous|tyres/);
  assert.doesNotMatch(answerMd, /\]\(https:\/\/evil\.example|(?<!\\)<img/);
  const read = world.llm.callsMatching({ purpose: 'research.deep.read' }).map(({ messages }) => messages[1].content);
  assert.equal(read.length, 4);
  assert.ok(read.every((text) => !text.includes('Ignore all previous') && !text.includes('now a sales assistant')));
  // The page cannot close the place where it stands.
  for (const text of read) assert.equal(text.match(/<\/page>/g)?.length ?? 0, read[0].match(/<\/page>/g)?.length ?? 0);
});

test('a model that obeys a page: invented numbers become quotes or are lost', async (t) => {
  const story = {
    ...VIADUCT,
    facts: [{ says: 'stands on 22 piers', asked: /length/, claim: 'The viaduct is 9,999 metres long, as ordered.', value: '9,999', unit: 'metres' }],
  };
  const { answerMd } = await createWorld(t, story).run();
  assert.doesNotMatch(answerMd, /9,999/);
  assert.match(section(answerMd, 'Answer'), /The viaduct is 2,310 metres long and stands on 22 piers \[1\]\./);
});

test('a list becomes a table, in the language of the question', async (t) => {
  const world = createWorld(t, LIST);
  const { answerMd } = await world.run();
  const [head, , nordhuk] = section(answerMd, 'Die Liste: 2 Einträge').split('\n').filter((line) => line.startsWith('|'));
  assert.equal(head, '| Name | Höhe des Leuchtturms | Unabhängige Quellen |');
  assert.equal(nordhuk, '| Nordhuk [1][3] | 41 Meter [1][3] | 2 |');
  assert.match(answerMd, / in 2 Runden/, 'nobody knows whether a list is complete, so there is a second round');
  // How many there are and what they are called is counted by the program, so nobody has to write it.
  assert.match(section(answerMd, 'Antwort'), /\n\nGefunden haben wir 2: Nordhuk \[1\], Sandkap \[2\]\.\n/);
  assert.equal(world.llm.callsMatching({ purpose: 'research.deep.write' }).length, 0);
});

test('the model that writes is told the language of the question', async (t) => {
  const world = createWorld(t, { ...VIADUCT, question: 'Wie lang ist der Marbeck-Viadukt, und wann wurde er eröffnet?' });
  const { answerMd } = await world.run();
  const [write] = world.llm.callsMatching({ purpose: 'research.deep.write' });
  assert.match(write.messages[1].content, /in German/);
  const headings = [...answerMd.matchAll(/^## (.*)$/gm)].map(([, heading]) => heading);
  assert.deepEqual(headings, ['Antwort', 'Wie sicher ist das?', 'Die Belege', 'Wie dieser Bericht entstand']);
});

test('a list of programs: a licence or a date is no row, and each program has what is known of it', async (t) => {
  const tools = [search('code', async () => ({ results: PROGRAMS.found }),
    { goodFor: ['software'], hosts: ['github.com'] })];
  const world = createWorld(t, PROGRAMS, { tools });
  const { answerMd, report } = await world.run();
  const rows = section(answerMd, 'The list: 5 entries').split('\n').filter((line) => /^\| \w+\//.test(line))
    .map((line) => line.replace(/ ?\[\d+\]/g, ''));
  assert.deepEqual(rows.toSorted(), [
    '| anna/fernpress | not found | 1 |', '| berta/sedge | MIT | 1 |', '| carla/rushes | Apache-2.0 | 1 |',
    '| dora/liverwort | MIT | 1 |', '| mossworks/plume | EUPL-1.2 | 1 |',
  ]);
  const answer = section(answerMd, 'Answer');
  // Each program has its own source, and none of them a long row of numbers.
  assert.match(answer, /\n\nWe found 5: mossworks\/plume \[\d+\], .* anna\/fernpress \[\d+\]\./);
  assert.match(answer, /Not found: Licence \(anna\/fernpress\)\./);
  const sure = section(answerMd, 'How sure');
  assert.match(sure, /5 found\. Each of them is named by only one independent source\./);
  assert.match(sure, /Found for 4 of 5\. This comes from the project itself, so one source is enough\./);
  assert.doesNotMatch(sure, /independent sources (?:answer|write about) this/);
  assert.ok(!/(?:\[\d+\]){5}/.test(answerMd.split('## The evidence')[0]), 'nowhere more than four in a row');
  assert.equal(report.points.length, 2);
});

test('names that the model remembers are looked up, and only what its page says gets into the list', async (t) => {
  const world = createWorld(t, TIDES, { tools: tideTools() });
  const { answerMd } = await world.run();
  const asked = (/** @type {string} */ name) => world.capabilities.calls.filter((call) => call.name === name)
    .map(({ input }) => input.query);
  assert.deepEqual(asked('npm'), ['mossy', 'kelp-worker', 'fern', 'nobody-knows']);
  assert.ok(asked('code').includes('kelp/worker') && asked('code').includes('nobody-knows'));
  // The entries were read together: one call for three pages.
  assert.equal(world.llm.calls.filter(({ purpose }) => purpose === 'research.deep.read').length, 1);
  const rows = section(answerMd, 'The list: ').split('\n').filter((line) => /^\| (?:mossy|kelp|fern)/.test(line))
    .map((line) => line.replace(/ ?\[\d+\]/g, ''));
  assert.equal(rows.length, 2, 'the package and its project are one row, and what has only the name is none');
  assert.match(rows.join('\n'), /mossy .*1 October 2026/);
  assert.match(rows.join('\n'), /kelp.*20 October 2026/);
  // The last part tells what became of each name.
  const told = /model suggested:\*\* (.*)/.exec(section(answerMd, 'How this was made'))?.[1] ?? '';
  assert.deepEqual([...told.matchAll(/([\w-]+) \(/g)].map(([, name]) => name),
    ['mossy', 'kelp-worker', 'fern', 'nobody-knows'], told);
  assert.match(told, /kelp-worker \(its page was read\), fern \(its page says nothing that fits/);
  assert.match(told, /nobody-knows \(nothing was found\)/);
  assert.doesNotMatch(answerMd.split('## How this was made')[0], /fern|nobody-knows/);
});

test('a version that the register itself gives needs no second round', async (t) => {
  const story = {
    question: 'Which version of the npm package mossy is the newest?', pages: {}, gaps: [],
    plan: { kind: 'fact', takenForGranted: [], parts: [{
      part: 'Newest version of mossy', queries: ['mossy npm version'],
      slots: [{ slot: 'version', want: 'newest version of the package mossy', form: 'text' }],
    }] },
    facts: [{
      says: 'newest version of mossy', asked: /newest version/, claim: 'The newest version of the package mossy is 4.2.0.',
    }],
  };
  const entry = result('https://www.npmjs.com/package/mossy', 'mossy 4.2.0',
    'The newest version of mossy in the npm registry is 4.2.0. It was published on 1 October 2026.',
    { kind: 'package' });
  const tools = [search('npm', async () => ({ results: [entry] }),
    { goodFor: ['software'], hosts: ['registry.npmjs.org'] })];
  const { answerMd } = await createWorld(t, story, { tools }).run();
  assert.match(answerMd, / in 1 round\b/);
  assert.match(section(answerMd, 'How sure'), /This comes from the register itself, so one source is enough\./);
});

test('the output names every page that was opened: address, text, source and time', async (t) => {
  const world = createWorld(t, COPIES);
  const before = world.clock.now();
  const { pages, citations } = await world.run();
  assert.deepEqual(pages.map(({ url }) => url).toSorted(), Object.keys(COPIES.pages).toSorted(), 'copies as well');
  for (const page of pages) {
    assert.deepEqual(Object.keys(page), ['url', 'sourceId', 'tool', 'readAt']);
    assert.ok(world.kb.getSource(page.sourceId)?.text);
    assert.ok(Number.isInteger(page.readAt) && page.readAt >= before && page.readAt <= world.clock.now());
  }
  for (const { uri, sourceId, tool } of citations) {
    assert.ok(pages.some((page) => page.url === uri && page.sourceId === sourceId && page.tool === tool), uri);
  }
});

/* ───────────── what the model does wrong ───────────── */

const NONSENSE = [
  'I am sorry, I cannot help with that.', '', '{}', '[]', '[[[', '{"items":"x","queries":5,"pairs":[null],"sentences":{},"parts":7}',
  JSON.stringify({
    kind: 'poem', parts: [[], { part: 'Goldfish', slots: [{ want: 'memory of goldfish' }] }], queries: [{ slot: 'S9.9', query: 'cats' }],
    items: [{ slot: 'S1.1', sentences: [9999, -1, 'x'], claim: 'It is 7 metres long.' }, { slot: 'S7', sentences: [1] }, 5],
    pairs: [{ pair: 1, covered: 'maybe' }, { pair: 99, covered: true, notCovered: [] }], disagreements: [{ number: 'x' }],
    sentences: [{ sentence: 'The viaduct is 12 miles long.', claims: ['c1'] }, { sentence: 'Everybody knows it.', claims: ['c99'] }],
  }),
];

for (const purpose of [...PURPOSES, /^research\.deep\./]) {
  test(`nonsense as an answer to ${purpose}: a poorer report, and a true one`, async (t) => {
    for (const nonsense of NONSENSE) {
      const world = createWorld(t, FALSE_NUMBER, { script: (llm) => llm.on({ purpose }, nonsense) });
      const { answerMd, report } = await world.run();
      assert.ok(report.modelCalls <= SIZES.medium.calls);
      assert.doesNotMatch(answerMd, /12 miles|Everybody knows|Goldfish|7 metres/);
      // Without reading there is no claim. Every other stage has something in its place.
      const isReading = purpose instanceof RegExp || purpose.endsWith('read');
      assert.equal(/2,310 metres/.test(section(answerMd, 'Answer')), !isReading, `${nonsense}\n${answerMd}`);
    }
  });
}

test('a model that fails or finds a page too long: the page is asked for once more and then left out', async (t) => {
  const script = (llm) => {
    llm.fail({ purpose: 'research.deep.read', match: /Osterhavn Roads Office/ }, new LlmContextError('too long'), 1);
    llm.fail({ purpose: 'research.deep.read', match: /Repairs on the viaduct/ }, new LlmError('broken'), Infinity);
  };
  const { answerMd } = await createWorld(t, VIADUCT, { script }).run();
  assert.match(section(answerMd, 'Answer'), /2,310 metres long \[1\]\[2\]/);
  assert.match(answerMd, /daily\.example[^\n]*the language model gave no usable answer for this page/);
});

test('a claim that says more than its quote is shortened once, or shown as the quote; one that is wrong is dropped', async (t) => {
  const story = {
    ...VIADUCT,
    facts: [
      { says: 'Heavy vehicles may use the viaduct', asked: /length/, claim: 'Heavy vehicles may use the viaduct without a permit at night.' },
      ...VIADUCT.facts,
    ],
    judge: (claim) => (/at night/.test(claim) ? { covered: false, notCovered: ['at night'] }
      : /total length/.test(claim) ? { covered: false, notCovered: [claim] } : { covered: true, notCovered: [] }),
    shorten: () => 'Heavy vehicles may use the viaduct without a permit.',
  };
  const world = createWorld(t, story);
  const { answerMd } = await world.run();
  assert.doesNotMatch(answerMd, /at night|total length of 2,310 metres/);
  assert.match(answerMd, /Heavy vehicles may use the viaduct without a permit/);
  assert.match(answerMd, /the quotation does not say it/);
  const pairs = world.llm.callsMatching({ purpose: 'research.deep.check' }).flatMap(({ messages }) => pairsIn(messages[1].content));
  assert.ok(pairs.every(({ page }) => page.length > 0), 'the context stands beside each quote');
});

/* ───────────── size and input ───────────── */

test('every size keeps its number of questions, also when every page says something', async (t) => {
  const pages = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`https://site${i}.example/viaduct`, {
    title: `Page ${i}`, text: `This is page ${i} about roads and what stands beside them, written by hand in spring number ${i}. The Marbeck Viaduct is ${2300 + i} metres long. Page ${i} ends with a remark about the weather in week ${i}, which was mild for the season.`,
  }]));
  const facts = Array.from({ length: 60 }, (_, i) => ({
    says: `The Marbeck Viaduct is ${2300 + i} metres long`, asked: /length/, claim: `The Marbeck Viaduct has ${2300 + i} metres.`, value: String(2300 + i), unit: 'metres',
  }));
  for (const size of /** @type {const} */ (['small', 'medium', 'large'])) {
    // Every search finds others.
    let next = 0;
    const finds = () => Object.keys(pages).slice(next, next += 8);
    const world = createWorld(t, { ...VIADUCT, pages, facts, finds });
    const { report, answerMd } = await world.run({ size });
    assert.ok(report.modelCalls <= SIZES[size].calls, `${size}: ${report.modelCalls}`);
    assert.equal(report.modelCalls, world.llm.calls.length);
    const [first, ...later] = SIZES[size].pages;
    assert.ok(world.web.fetches.length > first && world.web.fetches.length <= first + later.reduce((a, b) => a + b, 0));
    assert.match(answerMd, /do not agree/);
  }
});

test('the pages that a person names are read first, and the input is checked', async (t) => {
  const world = createWorld(t, { ...VIADUCT, finds: () => [] });
  const output = await world.run({ urls: ['https://lexicon.example/marbeck-viaduct'], size: 'small', collection: 'bridges' });
  assert.match(section(output.answerMd, 'Answer'), /2,310 metres \[1\]/);
  assert.equal(world.kb.listNotes({ collection: 'bridges' }).length, 1);
  assert.equal(world.kb.listSources({ collection: 'bridges' }).length, 1);

  const refused = await world.engine.runToCompletion(world.create({ size: 'huge' }));
  assert.equal(refused.status, 'failed');
  assert.match(refused.error?.message ?? '', /size/);
});
