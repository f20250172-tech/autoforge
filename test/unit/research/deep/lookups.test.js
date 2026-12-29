/** Asking by name: the register for each name, and the site for code with the address that the register gives. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { gatherForReading, gatherPages } from '../../../../src/research/deep/pages.js';
import { searchAll } from '../../../../src/research/deep/search.js';
import { suggestedIn } from '../../../../src/research/deep/leads.js';
import { briefFor, createDesk, slot } from './desk.js';

const LIST = [
  slot('S1.1', 'names of tide programs', { kind: 'list' }),
  slot('S1.2', 'licence of each program', { of: 'S1.1' }),
];
const QUESTION = 'Which tide programs for Node.js are there?';
const LISTED = briefFor(QUESTION, LIST, { kind: 'list' });

/** What the two sources have. `home`: where the code lies, as the register says. */
const REGISTER = {
  mossy: { about: 'High and low tides', home: 'moss/mossy.js', day: '2026-10-01' },
  'kelp-worker': { about: 'Tide tables for harbours', home: 'kelp/worker', day: '2024-05-01' },
  fern: { about: 'Colours for the terminal', home: 'fern/fern', day: '2026-09-01' },
  dune: { about: 'Tides for sailors', home: '', day: '2026-08-01' },
};
const PROJECTS = ['moss/mossy.js', 'someone/mossy', 'kelp/worker', 'other/kelp-worker', 'shore/shore', 'copy/shore',
  'reef/reef', 'dune/dune'];
const LANGUAGES = { 'reef/reef': 'Ruby', 'shore/shore': 'TypeScript', 'kelp/worker': 'Rust' };

/** @param {string} id @param {(input: any) => any} call @param {object} [more] */
const source = (id, call, more = {}) => ({
  id, role: 'research.search', title: id, goodFor: ['software'], asks: 'name', hosts: ['registry.npmjs.org'],
  schema: null, limits: { pauseMs: 0, perDay: null }, timeoutMs: 1_000, built: false,
  call: async (input) => call(input), ...more,
});

/**
 * @param {import('node:test').TestContext} t
 * @param {{ leads?: string[], size?: 'small' | 'medium', brief?: object, sources?: object[] }} [options]
 */
function world(t, { leads = [], size = 'medium', brief = LISTED, sources = [] } = {}) {
  /** @type {Record<string, string[]>} */
  const asked = { npm: [], code: [] };
  const npm = source('cap.npm', ({ query }) => {
    asked.npm.push(query);
    const entry = REGISTER[query];
    return { results: !entry ? [] : [{
      title: `${query} 1.0.0`, url: `https://www.npmjs.com/package/${query}`, kind: 'package', snippet: entry.about,
      date: entry.day, text: `The newest version of ${query} on npm is 1.0.0, published on ${entry.day}. `
        + `The description of ${query} on npm is "${entry.about}".${entry.home
          && ` The address https://github.com/${entry.home} holds the source code of ${query}.`}`,
    }] };
  });
  const code = source('cap.code', ({ query }) => {
    asked.code.push(query);
    const wanted = query.toLowerCase().split(/[\s/]+/);
    return { results: PROJECTS.filter((name) => wanted.every((word) => name.toLowerCase().includes(word)))
      .map((name) => ({ title: name, url: `https://github.com/${name}`, kind: 'repository', snippet: 'Tide tables',
        date: '2026-11-01', text: `The description of ${name} on GitHub is "Tide tables".${LANGUAGES[name]
          ? ` The main language of ${name} is ${LANGUAGES[name]}.` : ''}` })) };
  }, { asks: 'few words', hosts: ['api.github.com'] });
  const made = createDesk(t, { size, brief, sources: [npm, code, ...sources] });
  made.study.leads = leads.map((name) => ({ name, place: 'npm' }));
  return { ...made, asked };
}

test('each remembered name is one question to its register, and its project is found by its address', async (t) => {
  const { study, asked } = world(t, { leads: ['mossy', 'kelp-worker', 'none'] });
  await searchAll(study, [], 1);
  assert.deepEqual(asked.npm, ['mossy', 'kelp-worker', 'none']);
  // The register does not know the last one: its project is looked up by its name.
  assert.deepEqual(asked.code, ['none', 'moss/mossy.js', 'kelp/worker']);
  assert.deepEqual([...study.candidates.values()].map(({ title }) => title),
    ['mossy 1.0.0', 'kelp-worker 1.0.0', 'moss/mossy.js', 'kelp/worker'], 'no copy, and no other one of that name');
  // They are read before anything that a search finds, in the order in which they were named.
  const pages = await gatherPages(study, 1, 9);
  assert.deepEqual(pages.map(({ page }) => [page.title, page.home, page.about]), [
    ['mossy 1.0.0', 'moss/mossy.js', undefined], ['kelp-worker 1.0.0', 'kelp/worker', undefined],
    ['moss/mossy.js', undefined, undefined], ['kelp/worker', undefined, 'kelp-worker'],
  ]);
});

test('a name without an entry in any register: only a project that is called so, and only one', async (t) => {
  const { study, asked } = world(t, { leads: ['shore'] });
  study.leads[0].place = '';
  await searchAll(study, [], 1);
  assert.deepEqual([asked.npm, asked.code], [[], ['shore']]);
  assert.deepEqual([...study.candidates.keys()], ['https://github.com/shore/shore']);
});

test('no guess: a package without an address, and a project in another language', async (t) => {
  const { study, asked } = world(t, { leads: ['dune', 'reef', 'shore'] });
  await searchAll(study, [], 1);
  // The register has "dune" and does not say where its code lies.
  assert.deepEqual(asked.code, ['reef', 'shore']);
  assert.deepEqual([...study.candidates.values()].map(({ title }) => title), ['dune 1.0.0', 'shore/shore']);
  assert.deepEqual(suggestedIn(study).map(({ state }) => state), ['not read', 'nothing found', 'not read']);
});

test('something else under a remembered name is not read, and the report can say so', async (t) => {
  // Also when it is asked for the best one, and there is no list to keep it from.
  const best = briefFor('What is the best tide program for Node.js?', [slot('S1.1', 'the best tide program')]);
  for (const brief of [LISTED, best]) {
    const { study } = world(t, { leads: ['fern', 'mossy'], brief });
    study.sources = study.sources.slice(0, 1);
    await searchAll(study, [], 1);
    assert.deepEqual((await gatherPages(study, 1, 9)).map(({ page }) => page.title), ['mossy 1.0.0']);
    assert.deepEqual(suggestedIn(study).map(({ state }) => state), ['not fitting', 'not read']);
  }
});

test('nothing is asked twice, and the next round looks up the projects that are left', async (t) => {
  const { study, asked, steps } = world(t, { size: 'small', leads: ['mossy', 'kelp-worker', 'fern', 'dune', 'none'] });
  REGISTER.dune.home = 'dune/dune';
  t.after(() => { REGISTER.dune.home = ''; });
  await searchAll(study, [], 1);
  assert.deepEqual(asked.code, ['none', 'moss/mossy.js', 'kelp/worker', 'fern/fern'], 'three with an address');
  await searchAll(study, [{ query: 'mossy kelp worker licence', slots: ['S1.2'] }], 2);
  assert.deepEqual(asked.code.slice(4), ['dune/dune'], 'and the query names only what was asked before');
  assert.equal(asked.npm.length, 5);
  assert.equal(new Set(steps).size, steps.length);
});

test('asked for what is still maintained, the project with an old version comes first', async (t) => {
  const last = slot('S1.3', 'day of the last change', { kind: 'date', of: 'S1.1', condition: 'still maintained' });
  const { study, asked } = world(t, { size: 'small', leads: ['mossy', 'kelp-worker'],
    brief: briefFor(QUESTION, [...LIST, last], { kind: 'list' }) });
  await searchAll(study, [], 1);
  assert.deepEqual(asked.code, ['kelp/worker', 'moss/mossy.js']);
});

test('what the question takes for granted is looked up without remembered names', async (t) => {
  const { study, asked } = world(t, { leads: ['mossy'] });
  await searchAll(study, [], 0);
  assert.deepEqual([asked.npm, asked.code], [[], []]);
});

test('a package that the question names: the register, then its project, and nothing about others', async (t) => {
  const brief = briefFor('Which licence has mossy?', [slot('S1.1', 'licence of mossy')]);
  const { study, asked } = world(t, { brief });
  study.packages = [{ name: 'mossy', version: '', place: 'npm' }];
  await searchAll(study, [{ query: 'moss mossy github releases frequency', slots: ['S1.1'] }], 1);
  assert.deepEqual([asked.npm, asked.code], [['mossy'], ['moss/mossy.js']]);
});

test('a source for few words gets one question for each thing that a query names', async (t) => {
  const { study, asked } = world(t, { leads: [] });
  study.packages = ['mossy', 'kelp-worker', 'dune'].map((name) => ({ name, version: '', place: 'npm' }));
  study.told.set('cap.npm\nmossy', []); // the register is not what this is about
  const query = 'mossy kelp worker dune queue license';
  await searchAll(study, [{ query, slots: ['S1.2'] }], 1);
  const words = asked.code.filter((question) => !question.includes('/'));
  assert.deepEqual(words, ['mossy queue', 'mossy', 'kelp-worker queue', 'kelp-worker', 'dune queue', 'dune']);
  // Without anything that it could find it is not asked at all.
  const before = asked.code.length;
  await searchAll(study, [{ query: 'npm package licence 2026', slots: ['S1.2'] }], 2);
  assert.equal(asked.code.length, before);
});

test('a project that a search found is looked up in the register, when only that knows the answer', async (t) => {
  const day = (ask) => briefFor(QUESTION, [...LIST, slot('S1.3', ask, { kind: 'date', of: 'S1.1' })], { kind: 'list' });
  const run = async (brief) => {
    const { study, asked } = world(t, { brief });
    await searchAll(study, [{ query: 'mossy', slots: ['S1.1'] }], 1);
    return { study, asked };
  };
  const { study, asked } = await run(day('date when each program was last published'));
  // Two projects are called so, and the register gives the address of one of them.
  assert.deepEqual(asked.npm, ['mossy.js', 'mossy']);
  const pages = await gatherPages(study, 1, 9);
  assert.deepEqual(pages.map(({ page, readFor }) => [page.title, [...readFor]]),
    [['mossy 1.0.0', []], ['moss/mossy.js', ['S1.3']], ['someone/mossy', ['S1.3']]]);
  assert.deepEqual((await run(LISTED)).asked.npm, [], 'nothing that only the register knows');
  assert.deepEqual((await run(day('day of the last change'))).asked.npm, []);
  assert.deepEqual((await run(briefFor('Which tide programs are there?', day('last published').parts[1].slots,
    { kind: 'list' }))).asked.npm, [], 'no word about the register that they are in');
});

test('asked for packages, projects are looked up, and a name may lead to another package', async (t) => {
  const { study, asked } = world(t, { brief: briefFor('Which npm packages know the tides?', LIST, { kind: 'list' }) });
  REGISTER.shore = { about: 'Sand for the terminal', home: 'sand/shore', day: '2026-08-01' };
  t.after(() => { delete REGISTER.shore; });
  await searchAll(study, ['mossy', 'kelp worker', 'shore'].map((query) => ({ query, slots: ['S1.1'] })), 1);
  // "Kelp/worker" is written in Rust, and nobody looks it up by its name.
  assert.deepEqual(asked.npm.toSorted(), ['kelp-worker', 'mossy', 'mossy.js', 'shore']);
  // "someone/mossy" and "other/kelp-worker" are no packages, and what the register has as "shore" is about sand.
  assert.deepEqual((await gatherPages(study, 1, 9)).map(({ page }) => page.title).toSorted(),
    ['kelp-worker 1.0.0', 'kelp/worker', 'moss/mossy.js', 'mossy 1.0.0']);
  // Its address would be asked for later, as if it were the home of something that is wanted.
  assert.ok(!study.candidates.has('https://www.npmjs.com/package/shore'));
});

test('something else that is called like a project is not taken from the register', async (t) => {
  const last = slot('S1.3', 'newest version of each', { of: 'S1.1' });
  const { study, asked } = world(t, { brief: briefFor(QUESTION, [...LIST, last], { kind: 'list' }) });
  await searchAll(study, [{ query: 'copy shore', slots: ['S1.1'] }, { query: 'reef', slots: ['S1.1'] }], 1);
  REGISTER.shore = { about: 'Tides', home: 'shore/shore', day: '2026-08-01' };
  t.after(() => { delete REGISTER.shore; });
  await searchAll(study, [{ query: 'other kelp worker', slots: ['S1.1'] }], 2);
  // "Reef" is written in Ruby, and what the register has as "kelp-worker" lies elsewhere.
  assert.deepEqual(asked.npm, ['shore', 'kelp-worker']);
  assert.deepEqual([...study.candidates.values()].map(({ title }) => title),
    ['copy/shore', 'reef/reef', 'other/kelp-worker']);
});

test('projects in another language than the one that is asked about are read last', async (t) => {
  const { study } = world(t);
  await searchAll(study, [{ query: 'reef', slots: ['S1.1'] }, { query: 'shore', slots: ['S1.1'] }], 1);
  for (const candidate of study.candidates.values()) candidate.score = candidate.title === 'reef/reef' ? 0.02 : 0.015;
  assert.deepEqual((await gatherPages(study, 1, 9)).map(({ page }) => page.title),
    ['shore/shore', 'copy/shore', 'reef/reef']);
});

test('a problem report on a site for code is not read before the projects themselves', async (t) => {
  const results = [
    { title: 'Tide programs crash', url: 'https://github.com/x/y/issues/3', snippet: 'tide programs for Node.js' },
    { title: 'Tide programs', url: 'https://tides.example/', snippet: 'tide programs for Node.js' },
  ];
  const { study } = world(t, { sources: [source('cap.reports', () => ({ results }), { asks: 'words', hosts: [] })] });
  await searchAll(study, [{ query: 'tide programs', slots: ['S1.1'] }], 1);
  const [report, page] = ['https://github.com/x/y/issues/3', 'https://tides.example/']
    .map((url) => study.candidates.get(url)?.score ?? 0);
  assert.ok(page > report);
});

test('entries share a reading call, and pages keep up to half of the calls', async (t) => {
  const web = source('cap.web', () => ({ results: [1, 2, 3].map((n) => ({
    title: `Page ${n}`, url: `https://w${n}.example/`, snippet: 'tide programs',
    text: `Page ${n} is about ${'tides '.repeat(n * 9)}`,
  })) }), { asks: 'words', hosts: [] });
  const titles = (documents) => documents.map(({ page }) => page.title.split(' ')[0]);
  const { study } = world(t, { leads: ['mossy', 'kelp-worker', 'dune'], sources: [web] });
  await searchAll(study, [{ query: 'tide programs', slots: ['S1.1'] }], 1);
  const { entries, pages } = await gatherForReading(study, 1, { calls: 3, perCall: 2 });
  assert.deepEqual([titles(entries), titles(pages)], [['mossy', 'kelp-worker', 'dune', 'moss/mossy.js'], ['Page']]);
  // No page is left out for a call that nobody uses.
  const rest = await gatherForReading(study, 2, { calls: 3, perCall: 2 });
  assert.deepEqual([rest.entries.length, rest.pages.length], [1, 2]);
  // For any other question every page is read alone, in the old order.
  const alone = world(t, { leads: ['mossy'], sources: [web] });
  await searchAll(alone.study, [{ query: 'tide programs', slots: ['S1.1'] }], 1);
  const all = await gatherForReading(alone.study, 1, { calls: 4, perCall: 1 });
  assert.deepEqual([all.entries.length, titles(all.pages)], [0, ['mossy', 'moss/mossy.js', 'Page', 'Page']]);
});
