/** Names that the model remembers: which of them are looked up, what fits the question, and what became of them. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isOfKind, leadsOf, suggestedIn } from '../../../../src/research/deep/leads.js';
import { briefFor, claimOf, createDesk, documentOf, slot } from './desk.js';

const REGISTERS = /** @type {any} */ (['npm', 'PyPI'].map((place) => ({ place, holds: '' })));
const leads = (suggested, question, { kind = 'list', packages = [], registers = REGISTERS } = {}) =>
  leadsOf({ suggested }, { brief: briefFor(question, [], { kind }), packages, registers })
    .map(({ name, place }) => `${name}|${place}`);
const TIDES = 'Which tide programs are there?';

test('names are looked up where they belong', () => {
  const said = [['mossy', 'npm'], ['Kelp Worker', 'PyPI'], ['Fern Pot', '']].map(([name, place]) => ({ name, place }));
  assert.deepEqual(leads(said, TIDES), ['mossy|npm', 'Kelp-Worker|PyPI', 'Fern Pot|']);
  // The question speaks of one language, whatever the model says.
  assert.deepEqual(leads(said, 'Which tide programs are there for Python?'),
    ['mossy|PyPI', 'Kelp-Worker|PyPI', 'Fern-Pot|PyPI']);
  assert.deepEqual(leads(said, TIDES, { registers: [] }), ['mossy|', 'Kelp Worker|', 'Fern Pot|']);
});

test('at most eight, each once, and nothing that is no name or that the question names itself', () => {
  const many = 'abcdefghijkl'.split('').map((letter) => ({ name: `tide-${letter}`, place: 'npm' }));
  assert.equal(leads(many, TIDES).length, 8);
  assert.deepEqual(leads([{ name: 'mossy' }, { name: 'mossy.js', place: 'npm' }, { name: '42' }, { name: null }, 7,
    { name: 'x'.repeat(90) }, { name: 'fern' }], 'Which programs like Fern are there?'), ['mossy|']);
  assert.deepEqual(leads('mossy', TIDES), []);
});

test('two packages of one register whose names are alike are two', () => {
  const said = [['tidex', 'npm'], ['node-tidex', 'npm'], ['Tidex', 'npm'], ['tidex.js', '']];
  assert.deepEqual(leads(said.map(([name, place]) => ({ name, place })), TIDES), ['tidex|npm', 'node-tidex|npm']);
});

test('only a question for things of a kind, or for the best one, has leads', () => {
  const said = [{ name: 'mossy', place: 'npm' }];
  const found = (question, kind, packages = []) => leads(said, question, { kind, packages }).length;
  assert.equal(found('What is the best tide program?', 'advice'), 1);
  assert.equal(found('Which tide program should I use for a small harbour?', 'explanation'), 1);
  assert.equal(found('Welches Gezeitenprogramm empfiehlt sich für einen Hafen?', 'explanation'), 1);
  assert.equal(found('When is high tide in Tolm?', 'fact'), 0);
  assert.equal(found('Which is better, Kelp or Fern?', 'comparison'), 0);
  const named = [{ name: 'kelp', version: '', place: 'npm' }];
  assert.equal(found('Is Kelp the best tide program?', 'explanation', named), 0);
});

/** @param {import('node:test').TestContext} t */
function studyOf(t) {
  const list = slot('S1.1', 'names of the programs', { kind: 'list' });
  const brief = briefFor('Which tide programs for Node.js are there?', [list], { kind: 'list' });
  const { study } = createDesk(t, { brief });
  study.planned = ['node tide table harbour'];
  study.leads = ['mossy', 'fern', 'kelp', 'dune', 'shore', 'none'].map((name) => ({ name, place: 'npm' }));
  return study;
}
const entry = (title, snippet) => ({ title, snippet, text: `The description of ${title} is "${snippet}".` });

test('an entry with none of the words that were asked for is another thing of the same name', (t) => {
  const study = studyOf(t);
  assert.ok(isOfKind(study, entry('mossy', 'High and low tides for any harbour')));
  assert.ok(isOfKind(study, entry('fern', 'All harbours of the north')), 'another form of the same word');
  assert.ok(!isOfKind(study, entry('kelp', 'Colours for the terminal, for Node.js')), 'the language alone is no sign');
  // The name itself is no sign either: what is called "tide" can be about shirts.
  for (const name of ['tide', 'harbour-table']) study.leads.push({ name, place: 'npm' });
  assert.ok(!isOfKind(study, entry('tide 1.0.0', 'Counts washed shirts')));
  assert.ok(!isOfKind(study, entry('harbour-table 1.0.0', 'A menu for a restaurant')));
  // A word of the question that also stands in some name says as much as before.
  assert.ok(isOfKind(study, entry('dune 4.0.0', 'Draws a table')));
  study.planned = [];
  study.brief = briefFor('What is the best one?', []);
  assert.ok(isOfKind(study, entry('kelp', 'Colours for the terminal')), 'nothing was said that could tell');
});

test('the words that our tools say about everything do not make a thing fit', (t) => {
  const study = studyOf(t);
  const about = (/** @type {string} */ what, /** @type {string} */ words) => ({ title: 'example/moss', snippet: what, text: [
    `The description of example/moss on GitHub is "${what}".`, `The makers of example/moss gave it the topics "${words}".`,
    'The code of example/moss was last changed on 2026-05-04.', 'The repository example/moss was created on 2014-03-01.',
    'The repository example/moss has 12 stars on GitHub.', 'The main language of example/moss is Ruby.',
    'The first day of moss on npm was 2014-03-01.', 'The address https://github.com/example/moss holds the source code of moss.',
  ].join(' ') });
  for (const [question, what, words] of [
    ['Which packages create PDF files?', 'Creates a PDF', 'print, pdf'],
    ['Which packages extract keywords from a text?', 'Keywords of a text', 'nlp, keywords'],
    ['Which packages do topic modelling?', 'Finds the topics of letters', 'lda, topic-model'],
    ['Which packages find an address on a map?', 'A map of streets', 'address, geocoding'],
  ]) {
    study.brief = briefFor(question, []);
    study.planned = [];
    assert.ok(!isOfKind(study, about('A shop for shirts', 'shop, shirts')), question);
    assert.ok(isOfKind(study, about(what, 'shop')), `${question} by its description`);
    assert.ok(isOfKind(study, about('A small helper', words)), `${question} by its topics`);
  }
});

test('what became of each name', (t) => {
  const study = studyOf(t);
  const found = (title, snippet) =>
    study.candidates.set(title, /** @type {any} */ ({ kind: 'package', ...entry(title, snippet) }));
  const read = (id, title) => study.documents.push(documentOf(id, 'text', { kind: 'package', title }));
  found('mossy 1.0.0', 'tides'); read('P1', 'mossy 1.0.0');
  study.claims.push(claimOf('C1', 'P1', 'Mossy shows tides.'));
  found('fern 2.0.0', 'tides'); read('P2', 'fern 2.0.0');
  study.claims.push(claimOf('C2', 'P2', 'Fern shows tides.', { support: 'no' }));
  found('kelp 3.0.0', 'Colours for the terminal');
  found('dune 4.0.0', 'tides');
  study.looked = new Set(['mossy', 'fern', 'kelp', 'dune', 'shore']);
  assert.deepEqual(suggestedIn(study).map(({ name, state }) => `${name}: ${state}`), ['mossy: used',
    'fern: not fitting', 'kelp: not fitting', 'dune: not read', 'shore: nothing found', 'none: not asked']);
});

test('another package whose name is alike does not count for a name', (t) => {
  const study = studyOf(t);
  study.leads = ['tidex', 'node-tidex'].map((name) => ({ name, place: 'npm' }));
  study.looked = new Set(['tidex', 'node-tidex']);
  study.documents.push(documentOf('P1', 'text', { kind: 'package', title: 'tidex 1.0.0' }));
  study.claims.push(claimOf('C1', 'P1', 'It shows tides.'));
  assert.deepEqual(suggestedIn(study).map(({ state }) => state), ['used', 'nothing found']);
});

test('a project that is called otherwise than its package counts for the name of the package', (t) => {
  const study = studyOf(t);
  study.leads = [{ name: 'kelp-worker', place: 'npm' }];
  const page = { kind: 'repository', title: 'kelp/worker', about: 'kelp-worker' };
  study.documents.push(documentOf('P1', 'text', page));
  study.claims.push(claimOf('C1', 'P1', 'It shows tides.'));
  assert.deepEqual(suggestedIn(study), [{ name: 'kelp-worker', state: 'used' }]);
});
