/** A point of the plan says what is looked for, and nothing that nobody has found yet. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { packagesNamedIn, pointWords, titleWords } from '../../../../src/research/deep/plan-words.js';

test('a number, a year, a cause or a side clause that only the plan knows is taken out', () => {
  const question = 'How high is the Orm Tower?';
  for (const [said, kept] of [
    ['height of the Orm Tower', 'height of the Orm Tower'],
    ['height of the Orm Tower (99 metres)', 'height of the Orm Tower'],
    ['height of the Orm Tower in 2019', 'height of the Orm Tower'],
    ['height of the Orm Tower, which is the highest one of the coast', 'height of the Orm Tower'],
    ['height of the Orm Tower since it was rebuilt after the fire', 'height of the Orm Tower'],
    ['year in which the Orm Tower was finished', 'year in which the Orm Tower was finished'],
  ]) assert.equal(pointWords(said, question), kept, said);
});

test('what the question says itself stays', () => {
  assert.equal(pointWords('visitors of the Orm Tower in 2019', 'How many people visited the Orm Tower in 2019?'),
    'visitors of the Orm Tower in 2019');
  assert.equal(pointWords('Höhe des Turms von 1912', 'Wie hoch ist der Turm von 1912?'), 'Höhe des Turms von 1912');
  assert.equal(pointWords('licence of node20-tools and COVID-19 data', 'What is free?'),
    'licence of node20-tools and COVID-19 data', 'a number in a name is part of it');
});

test('a title that states something is no title', () => {
  const question = 'Is the Orm Tower open?';
  assert.equal(titleWords('The Orm Tower is unsafe', question), '');
  assert.equal(titleWords('Opening times of the Orm Tower', question), 'Opening times of the Orm Tower');
});

test('a package that the question calls so is known, also when the plan forgets it', () => {
  const found = (/** @type {string} */ question) =>
    packagesNamedIn(question).map(({ name, place }) => `${name}@${place}`);
  assert.deepEqual(found('Why was the npm package saltmarsh given up?'), ['saltmarsh@npm']);
  assert.deepEqual(found('Seit wann wird das Python-Paket „lindenholz“ nicht mehr gepflegt?'), ['lindenholz@PyPI']);
  assert.deepEqual(found('Is the package @tern/reed-bed for Node.js free?'), ['@tern/reed-bed@npm']);
  // Each name belongs to the register that is named with it.
  assert.deepEqual(found('Is the npm package tern older than the Python package lindenholz?'),
    ['tern@npm', 'lindenholz@PyPI']);
  assert.deepEqual(found('Is the package tern on npm or on PyPI?'), [], 'the plan has to tell');
  for (const question of ['Which npm package manager is the fastest?', 'Which npm package for barcodes is best?',
    'Is there a Python library that draws maps?', 'What does the package weigh?']) {
    assert.deepEqual(found(question), [], question);
  }
});
