/** All set phrases of the program stand in one file, and every language has all of them. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LANGUAGES, frameOf, headingsOf, phrasesOf, problemText, toolName,
} from '../../../../src/research/deep/phrases.js';

/** @param {object} phrases @param {string} [before] @returns {string[]} "answer.note" and so on */
const namesOf = (phrases, before = '') => Object.entries(phrases).flatMap(([name, value]) =>
  (value !== null && typeof value === 'object' && !Array.isArray(value)
    ? namesOf(value, `${before}${name}.`) : [`${before}${name}`]));

test('no language lacks a phrase, and none of them is still English', () => {
  // `stored`, `problems` and `tools` turn the texts that a run keeps in English into another
  // language, so English needs fewer.
  const isOwn = (/** @type {string} */ name) => /^(?:stored|problems|tools)(?:\.|$)/.test(name);
  const wanted = namesOf(LANGUAGES.en).filter((name) => !isOwn(name)).toSorted();
  const at = (/** @type {any} */ phrases, /** @type {string} */ name) =>
    name.split('.').reduce((value, part) => value?.[part], phrases);
  for (const [lang, phrases] of Object.entries(LANGUAGES)) {
    assert.deepEqual(namesOf(phrases).filter((name) => !isOwn(name)).toSorted(), wanted, lang);
    if (lang === 'en') continue;
    const same = wanted.filter((name) => typeof at(phrases, name) === 'string'
      && at(phrases, name) === at(LANGUAGES.en, name));
    assert.deepEqual(same, ['list.name'], lang);
  }
});

test('every tool of the roadmap has a German name, and a problem is told in the language of the report', () => {
  const roadmap = path.resolve(import.meta.dirname, '../../../../roadmaps/deep-research');
  const titles = fs.readdirSync(roadmap).map((name) => path.join(roadmap, name, 'item.json'))
    .filter((file) => fs.existsSync(file)).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')).manifest.title);
  assert.ok(titles.length >= 15);
  assert.deepEqual(titles.filter((title) => toolName(LANGUAGES.de, title) === title), []);
  const problem = 'could not be used: No search engine is set up. Check the setting research.engines';
  assert.equal(problemText(LANGUAGES.de, problem), 'nicht benutzbar, weil keine Suchmaschine eingerichtet ist');
  assert.equal(problemText(LANGUAGES.en, problem), 'could not be used, because no search engine is set up');
  const said = (/** @type {string} */ why) => problemText(LANGUAGES.de, `could not be used: ${why}`);
  assert.equal(said('No search engine answered: a, b'), 'hat nicht geantwortet');
  assert.equal(said('The answer of https://x.example is larger than 5 MB.'),
    'nicht benutzbar, weil die Antwort zu groß war');
  assert.equal(said('cap.tern.search failed: src/search.js:6: x is not a function'),
    'war wegen eines Fehlers nicht benutzbar (Näheres steht im Protokoll)', 'no English message in a German report');
});

test('who reads a report by its headings gets them in every language; the frame stays English for now', () => {
  assert.deepEqual(headingsOf('evidence'), Object.values(LANGUAGES).map(({ headings }) => headings.evidence));
  assert.ok(headingsOf('made').includes('How this was made'));
  assert.equal(phrasesOf('fr'), LANGUAGES.en);
  assert.equal(frameOf(null), LANGUAGES.en);
});
