/** A point that asks for several things is answered only when each of them is. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { missingParts } from '../../../../src/research/deep/point-parts.js';

const said = (/** @type {string[]} */ ...texts) => /** @type {any[]} */ (texts.map((text) => ({ text, lang: 'en' })));

test('the things that no statement speaks of are named, in the words of the plan', () => {
  const ask = 'newest version, licence, day of the first release and download/star count';
  const facts = 'The newest version is 4.6.7, and the licence is MIT.';
  assert.deepEqual(missingParts(ask, said(facts)), ['day of the first release', 'download/star count']);
  assert.deepEqual(missingParts(ask, said(facts, 'It was first published in March 2020.')),
    ['download/star count']);
  assert.deepEqual(missingParts(ask, said(facts, 'It was first published in March 2020.', 'It has 4,100 stars.')),
    ['download'], 'of two things in one piece only the missing one');
  assert.deepEqual(missingParts('length and width of the viaduct', said('The viaduct is 2,310 metres long.')),
    ['width of the viaduct']);
  assert.deepEqual(missingParts('Preis und Öffnungszeiten', /** @type {any[]} */ (
    [{ text: 'Das Bad ist täglich geöffnet.', lang: 'de' }])), ['Preis']);
});

test('of two things with an "or" either is the answer, and what a point is for is no second thing', () => {
  const day = 'day of the last change or of the newest version (shows whether it is still maintained)';
  assert.deepEqual(missingParts(day, said('The code was last changed on 20 August 2026.')), []);
  assert.deepEqual(missingParts(day, said('The newest version is 4.6.7 and is from 3 March 2026.')), []);
  const tag = /** @type {any[]} */ ([{ text: 'Der Code wurde zuletzt am 20. August 2026 geändert.', lang: 'de' }]);
  assert.deepEqual(missingParts('Tag der letzten Änderung oder der neuesten Version', tag), []);
  assert.deepEqual(missingParts('licence, and price or number of stars', said('The licence is MIT.')),
    ['price or number of stars'], 'one of them has to be known');
});

test('a first release needs a day: "the first one" says nothing about when', () => {
  assert.deepEqual(missingParts('licence and first release', said('It was the first one with the licence MIT.')),
    ['first release']);
});

test('where code cannot tell, nothing is called missing', () => {
  for (const [ask, text] of [
    ['length of the viaduct in metres', 'It is a large viaduct.'], // one thing: that is for the other checks
    ['cause and course of the collapse', 'It collapsed at night.'], // no words for these
    ['length and width of the viaduct', ''],
  ]) assert.deepEqual(missingParts(ask, text === '' ? [] : said(text)), [], ask);
  const spanish = /** @type {any[]} */ ([{ text: 'Mide 2.310 metros.', lang: 'es' }]);
  assert.deepEqual(missingParts('length and width', spanish),
    []);
});
