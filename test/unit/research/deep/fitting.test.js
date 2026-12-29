/** About which points an entry of a register or of a site for code is asked at all. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { notFor } from '../../../../src/research/deep/fitting.js';
import { briefFor, createDesk, slot } from './desk.js';

const LIST = [
  slot('S1.1', 'names of tide programs', { kind: 'list' }),
  slot('S1.2', 'licence of each program', { of: 'S1.1' }),
];

/** @param {string} title @param {string} about @param {object} [more] */
const project = (title, about, more = {}) => ({
  kind: 'repository', title, snippet: about,
  text: `The description of ${title} on GitHub is "${about}". The licence of ${title} is MIT.`, ...more,
});
/** @param {string} name @param {string} home */
const entry = (name, home) => ({
  ...project(name, 'Tides'), kind: 'package', title: `${name} 1.0.0`,
  text: `The address https://github.com/${home} holds the source code of ${name}.`,
});

/** @param {import('node:test').TestContext} t @param {string} question @param {object[]} [found] */
function studyOf(t, question, found = []) {
  const { study } = createDesk(t, { size: 'small', brief: briefFor(question, LIST, { kind: 'list' }) });
  for (const one of found) study.candidates.set(one.title, one);
  return study;
}

test('an entry without a word about the kind of thing puts nothing on the list', (t) => {
  const study = studyOf(t, 'Which tide programs are there?');
  assert.deepEqual(notFor(study, project('moss/mossy', 'High and low tides for sailors')), []);
  // It was found because of its name, or of a word that the tool does not show.
  const mirror = project('copy/tide-mirror', 'Mirror of a project that lies elsewhere');
  assert.deepEqual(notFor(study, mirror), ['S1.1', 'S1.2']);
  assert.deepEqual(notFor(study, { ...mirror, kind: 'page' }), [], 'a page is read to find that out');
});

test('what another page has put on the list is asked for its licence', (t) => {
  const study = studyOf(t, 'Which tide programs are there?');
  study.claims.push({ id: 'C1', slot: 'S1.1', page: 'P1', thing: 'Mossy', text: 'Mossy draws tides.' });
  assert.deepEqual(notFor(study, project('moss/mossy', 'A friend of sailors')), ['S1.1']);
  assert.deepEqual(notFor(study, project('fern/fern', 'A friend of sailors')), ['S1.1', 'S1.2']);
});

test('asked for packages: a project is one when the register gives its address', (t) => {
  const own = project('moss/mossy.js', 'Draws tides');
  const example = project('someone/tide-example', 'Tides, an example');
  const homes = [entry('mossy', 'moss/mossy.js')];
  const packages = studyOf(t, 'Which npm packages draw tides?', homes);
  assert.deepEqual([own, example, homes[0]].map((one) => notFor(packages, one)), [[], ['S1.1', 'S1.2'], []]);
  // Any program is asked for, or no register has told anything: then nobody can say that it is none.
  for (const study of [studyOf(t, 'Which programs for Node.js draw tides?', homes),
    studyOf(t, 'Which npm packages draw tides?')]) {
    assert.deepEqual(notFor(study, example), []);
  }
});
