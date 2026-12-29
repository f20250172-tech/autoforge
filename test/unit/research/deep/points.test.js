/** One point for one thing, and what a question demands of every thing it asks for. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  asksFor, demandsOf, factFor, formOfPiece, mostUseful, pointOfThings, singlePoints, withKind,
} from '../../../../src/research/deep/points.js';

const split = (ask, question = 'Which is the better one, Mossy or Fern?') => singlePoints(ask, question)
  .map((point) => point.ask);

test('points that are joined with a comma or an "and" are single ones, each about the same thing', () => {
  const four = 'current version, license, release date of first version, and npm download/star count for Mossy';
  assert.deepEqual(split(four),
    ['current version for Mossy', 'license for Mossy', 'release date of first version for Mossy',
      'npm download/star count for Mossy']);
  assert.deepEqual(split('licence and latest version of Mossy'), ['licence of Mossy', 'latest version of Mossy']);
  assert.deepEqual(split('Mossy: version, licence and stars'),
    ['version of Mossy', 'licence of Mossy', 'stars of Mossy']);
  assert.deepEqual(split("Fern's price & weight"), ['price of Fern', 'weight of Fern']);
  assert.deepEqual(split('opening hours, ticket price, and address of each museum', 'Which museums are open?'),
    ['opening hours of each museum', 'ticket price of each museum', 'address of each museum']);
  assert.deepEqual(split('height and date of opening', 'How high is the tower, and when did it open?'),
    ['height', 'date of opening'], 'the opening is about no other thing');
  assert.deepEqual(split('Version, Lizenz und Preis von Mossy', 'Welche Version, Lizenz und welchen Preis hat Mossy?'),
    ['Version von Mossy', 'Lizenz von Mossy', 'Preis von Mossy']);
});

test('one thing about several of them is one point for each', () => {
  assert.deepEqual(split('licence of Mossy, Fern and Kelp'),
    ['licence of Mossy', 'licence of Fern', 'licence of Kelp']);
});

test('what only looks like a list stays one point', () => {
  for (const ask of ['whether Mossy runs on Windows, macOS and Linux', 'difference between price, weight and size',
    'programs that read, write and print tide tables', 'support for Windows, macOS and Linux', 'salt and pepper',
    'terms and conditions of the shop', 'licence (MIT, Apache or another)', 'price in Tolm, Norway',
    'names of tools to read and write tide tables', 'licence of Mossy', 'a, b, c, d, e, f, g and h']) {
    assert.deepEqual(split(ask), [ask]);
  }
  // Every noun of a German sentence has a capital, so these are no two points.
  assert.deepEqual(split('Höhe, Tolm und Nordhuk', 'Wie hoch ist der Turm?'), ['Höhe, Tolm und Nordhuk']);
});

test('each single point has the form of its own answer, and a short name for a table', () => {
  assert.deepEqual(['day of the last release', 'number of stars', 'licence', 'Preis', 'Datum der Eröffnung']
    .map((piece) => formOfPiece(piece, 'explanation')), ['date', 'number', 'explanation', 'number', 'date']);
  assert.equal(formOfPiece('maker', 'name'), 'name');
  assert.deepEqual(singlePoints('licence and price of Mossy', 'Is Mossy free?').map(({ label }) => label),
    ['licence', 'price']);
  assert.equal(singlePoints('licence of Mossy', 'Is Mossy free?')[0].label, '');
});

test('a list needs a point that names its things, wherever the plan has it', () => {
  const at = (question, ...asks) => {
    const found = pointOfThings(asks.map((ask) => ({ ask, kind: 'explanation' })), question);
    return typeof found === 'number' ? asks[found] : `new: ${found.ask}`;
  };
  const PUMPS = 'Which open source tide pumps for Node.js are actively maintained, and which licence do they have?';
  const facts = ['the store or database required by the tide pump', 'the open source licence of the tide pump'];
  // Each of these is a fact about a pump, and the list would have stores on it.
  assert.equal(at(PUMPS, ...facts), 'new: names of open source tide pumps for Node.js');
  for (const names of ['names of tide pumps', 'tide pumps that somebody maintains', 'tide pump libraries',
    'name of the tool', 'Name']) {
    assert.equal(at(PUMPS, ...facts, names), names);
  }
  assert.match(at(PUMPS, 'name of the maintainer', 'name of the director'), /^new: names of open source tide pumps/);
  assert.equal(at('Welche Pegelpakete können Tabellen zeichnen?', 'Lizenz des Pakets', 'Version des Pakets'),
    'new: Namen der gesuchten Dinge (Pegelpakete)');
  for (const names of ['Leuchttürme auf Tolm', 'Name des Leuchtturms']) {
    assert.equal(at('Welche Leuchttürme stehen auf Tolm?', 'Höhe des Leuchtturms', names), names);
  }
  // No kind can be taken from this question, and the points still tell.
  assert.equal(at('List all bridges with their length', 'length of each bridge', 'all bridges'), 'all bridges');
  assert.match(at('List all bridges with their length', 'length of each bridge'), /^new: .*List all bridges/);
  assert.equal(at('Which programs draw tides, and since when?', 'what it draws', 'tools for tides'), 'what it draws');
});

test('the point that names the things says of which kind they are', () => {
  const PACKAGES = 'Welche Python-Pakete können Pegelkarten zeichnen, und welche Lizenz haben sie?';
  assert.equal(withKind('Name of the Python package', PACKAGES, []),
    'Name of the Python package („Welche Python-Pakete können Pegelkarten zeichnen“)');
  assert.equal(withKind('names of tide programs', 'Which tide programs are there, and since when?', []),
    'names of tide programs');
  assert.equal(withKind('name', 'Which lighthouses are on Tolm and when were they built?', []),
    'name (“Which lighthouses are on Tolm”)');
  // What has a column of its own is asked there, and whoever does not say it is still one of them.
  assert.equal(withKind('names of tide tables', 'Which tide tables are actively maintained?', ['actively maintained']),
    'names of tide tables');
  assert.equal(withKind('name of the package', 'Which npm packages can draw harbours?', ['draw harbours']),
    'name of the package');
});

const QUESTION = 'Which open source tide programs for Python are actively maintained, free and run on Windows?';

test('demands: only what the question says itself, and not what kind of thing it asks for', () => {
  assert.deepEqual(demandsOf(['open source', 'for Python', 'are actively maintained.', 'popular', 'free'], QUESTION),
    ['actively maintained', 'free']);
  // What the plan forgets, the question still says.
  assert.deepEqual(demandsOf([], 'Welche Gezeitenprogramme werden noch gepflegt?'), ['noch gepflegt']);
  assert.deepEqual(demandsOf([], 'Which free tide programs run on Windows?'), ['free', 'run on Windows']);
  assert.deepEqual(demandsOf(['maintained'], 'Which tide programs are actively maintained?'), ['actively maintained']);
  assert.deepEqual(demandsOf([], 'Which sugar-free drinks are there?'), []);
  assert.deepEqual(demandsOf([], 'Which tide programs are there?'), []);
  assert.deepEqual(demandsOf(['open on Sundays'], 'Which museums in Tolm are open on Sundays?'), ['open on Sundays']);
});

test('that something is still kept up is shown by a day, everything else by a yes or a no', () => {
  const last = factFor('actively maintained', QUESTION);
  assert.deepEqual([last.kind, last.label, last.condition], ['date', 'Last change', 'actively maintained']);
  assert.match(last.ask, /^day of the last change or of the newest version/);
  const free = factFor('free', QUESTION);
  assert.deepEqual([free.kind, free.label, free.condition], ['yes or no', 'Free', 'free']);
  const german = factFor('noch gepflegt', 'Welche Gezeitenprogramme werden noch gepflegt?');
  assert.match(german.ask, /^Tag der letzten Änderung/);
});

test('a point of the plan that asks for a demand already is known', () => {
  assert.ok(asksFor('date of the last commit', 'actively maintained') && asksFor('maintenance status', 'maintained'));
  assert.ok(asksFor('whether it is free', 'free') && !asksFor('licence', 'free'));
  assert.ok(!asksFor('date of the first version', 'actively maintained'));
});

test('of too many points a comparison keeps the same ones about each thing', () => {
  const of = (/** @type {string[]} */ facts, /** @type {string[]} */ names) =>
    names.flatMap((name) => facts.map((fact) => `${fact} of ${name}`));
  const facts = ['price', 'weight', 'height', 'year of the first sale', 'colour'];
  const names = ['Heron', 'Plover', 'Curlew'];
  assert.deepEqual([...mostUseful(of(facts, names), 12)], of(facts.slice(0, 4), names));
  assert.deepEqual([...mostUseful(of(facts, names), 8)], of(facts.slice(0, 2), names));
  assert.deepEqual([...mostUseful(of(facts, names), 15)], of(facts, names), 'nothing has to go');
  // First one fact about each thing, then the next: the end is the right place to cut.
  const byFact = facts.flatMap((fact) => names.map((name) => `${fact} of ${name}`));
  assert.deepEqual([...mostUseful(byFact, 12)], byFact.slice(0, 12));
  const mixed = ['price of Heron', 'who made Plover', 'story of the port', 'rent of a boat'];
  assert.deepEqual([...mostUseful(mixed, 3)], mixed.slice(0, 3));
});
