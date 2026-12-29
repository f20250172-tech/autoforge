/** What is typed into the search engines: no invented names or numbers, and no search twice. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fewQuestions, fewWords, keyWords, questionQuery, usableQueries,
} from '../../../../src/research/deep/queries.js';

const QUESTION = 'How long is the Marbeck Viaduct?';
const usable = (queries, more = {}) => usableQueries(queries.map((query) => ({ query, slots: ['S1.1'] })), {
  question: QUESTION, known: 'length of the Marbeck Viaduct', tried: [], today: '2026-11-03', most: 6, ...more,
}).map(({ query }) => query);

test('key words: without small words, names of programs stay whole', () => {
  assert.deepEqual(keyWords('What is the size of @acme/lib-x in C++ and node.js?'),
    ['size', 'acme/lib-x', 'C++', 'node.js']);
  assert.deepEqual(keyWords('Wie hoch ist der Leuchtturm?'), ['hoch', 'Leuchtturm']);
});

test('few words: names and words with digits first, then those that stand first', () => {
  const few = {
    'fastest library for reading CSV files in Rust 2026': 'reading CSV Rust',
    'lightweight job queue Redis alternative Python': 'job Redis Python',
    'markdown to PDF converter command line without LaTeX': 'markdown PDF converter',
    'What is the minimum Node.js version that Mossy 5 needs?': 'Node.js Mossy',
    'graph neural networks molecular property prediction benchmark': 'graph neural networks molecular',
    'terminal spreadsheet editor csv vim keys': 'terminal spreadsheet editor csv',
    'Welche Alternativen gibt es zu Mossy für kleine Vereine?': 'Mossy kleine Vereine',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(few).map((query) => [query, fewWords(query)])), few);
  assert.equal(fewWords('lightweight job queue Redis alternative Python', { isSecondTry: true }), 'Redis Python');
  assert.equal(fewWords('graph neural networks molecular property', { isSecondTry: true }), 'graph neural');
  // When nothing says much, two words are still better than one.
  assert.equal(fewWords('queue software'), 'queue software');
  assert.deepEqual([fewWords('Mossy'), fewWords('')], ['Mossy', '']);
});

test('few words: what no description has is never asked, not even when nothing else is left', () => {
  const few = {
    'mossy github tags releases frequency': 'mossy',
    'tide tables licence stars commits 2026': 'tide tables',
    'kelp npm weekly downloads count': 'kelp',
    'latest release date': '', 'npm package licence 2026': '', 'Lizenz Version 2025': '',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(few).map((query) => [query, fewWords(query)])), few);
});

test('a query that names several things becomes one question for each of them', () => {
  const names = ['mossy', 'fern', 'kelp-worker', 'tolm', '@acme/pot', 'fern-board'];
  // The words that are left belong to each of them, and "kelp worker" is the name of one.
  assert.deepEqual(fewQuestions('mossy fern kelp worker tolm queue licence', { names }),
    [['mossy queue', 'mossy'], ['fern queue', 'fern'], ['kelp-worker queue', 'kelp-worker']]);
  assert.deepEqual(fewQuestions('acme pot bundle size', { names }), [['acme/pot bundle', 'acme/pot']]);
  // "fern" is no second thing in "fern-board".
  assert.deepEqual(fewQuestions('reedbed/tern stopped'), [['reedbed/tern stopped', 'reedbed/tern']],
    'the address of a project is found by itself');
  assert.deepEqual(fewQuestions('fern-board dashboard', { names }), [['fern-board dashboard', 'fern-board']]);
  // Without a known name it stays one question, and without any word that counts there is none.
  assert.deepEqual(fewQuestions('tide tables offline', { names }), [['tide tables offline', 'tide tables']]);
  assert.deepEqual(fewQuestions('licence version 2026', { names }), []);
});

test('a project whose address is known is asked for by its address, unless more is wanted of it', () => {
  const known = { names: ['mossy', 'fern'], homes: new Map([['mossy', 'moss/mossy.js'], ['fern', '']]) };
  assert.deepEqual(fewQuestions('moss mossy github releases frequency', known), [['moss/mossy.js']]);
  assert.deepEqual(fewQuestions('mossy fern licence', known), [['moss/mossy.js'], ['fern']]);
  assert.deepEqual(fewQuestions('mossy crash upload', known), [['mossy crash', 'mossy']]);
});

test('few words: the name of a package that is known comes before all others, with one word more', () => {
  const names = ['mossy', '@fern/kelp'];
  const few = {
    'Node.js Python publication date newest version mossy npm': 'Node.js mossy',
    'mossy github repository package json engines': 'mossy json',
    'mossy npm package license metadata': 'mossy',
    'speed of mossy compared with @fern/kelp in Node.js': 'mossy fern/kelp',
    'terminal spreadsheet editor csv': 'terminal spreadsheet editor csv',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(few).map((query) => [query, fewWords(query, { names })])), few);
  assert.equal(fewWords('mossy waiting jobs crash', { names, isSecondTry: true }), 'mossy');
});

test('the question as a query: as it is when short, else its key words', () => {
  assert.equal(questionQuery(' How long is the “Marbeck” Viaduct? '), 'How long is the Marbeck Viaduct');
  assert.equal(questionQuery('Could you please tell how long the Marbeck Viaduct is, when it was opened to traffic?'),
    'please tell long Marbeck Viaduct opened traffic');
  assert.ok(questionQuery('x'.repeat(900)).length <= 200);
});

test('names and numbers that stand nowhere are cut out', () => {
  assert.deepEqual(usable(['Marbeck Viaduct length Hendrik Olsen 2310 metres']), ['Marbeck Viaduct length metres']);
  // The year of today is known, another one is a guess.
  assert.deepEqual(usable(['Marbeck Viaduct 2026', 'Marbeck Viaduct traffic 2019']),
    ['Marbeck Viaduct 2026', 'Marbeck Viaduct traffic']);
  assert.deepEqual(usable(['Marbeck Viaduct length Olsen'], { known: `${QUESTION} Olsen built it.` }),
    ['Marbeck Viaduct length Olsen']);
});

test('in another language nouns with a capital are no invented names', () => {
  const question = 'Wie lang ist die Brücke bei Marbeck?';
  assert.deepEqual(usable(['Brücke Marbeck Länge Straßenbauamt'], { question, known: question }),
    ['Brücke Marbeck Länge Straßenbauamt']);
});

test('nearly the same search is left out, also one of an earlier round', () => {
  assert.deepEqual(usable(['Marbeck Viaduct length', 'length of the Marbeck Viaduct', 'Marbeck Viaduct opening date']),
    ['Marbeck Viaduct length', 'Marbeck Viaduct opening date']);
  assert.deepEqual(usable(['Marbeck Viaduct length'], { tried: ['the length of Marbeck Viaduct'] }), []);
  // The same about another thing is no repetition.
  const twins = ['Marbeck Viaduct official length metres', 'Solvik Viaduct official length metres'];
  assert.deepEqual(usable(twins, { known: twins.join('. The ') }), twins);
});

test('signs that a search engine takes as orders are taken out, and what is left has to be a search', () => {
  assert.deepEqual(usable(['"Marbeck Viaduct" site:a.example -toll OR length']),
    ['Marbeck Viaduct a.example toll length']);
  assert.deepEqual(usable(['Hendrik Olsen 1987', '???', '']), []);
  assert.equal(usable(['one viaduct', 'two bridges', 'three tunnels'], { most: 2 }).length, 2);
});
