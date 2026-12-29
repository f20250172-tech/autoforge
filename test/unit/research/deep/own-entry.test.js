/** What a register or a project says itself, shown when nobody answered what the question takes for granted. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isOwnEntry, isPremiseOpen, showOwnEntries } from '../../../../src/research/deep/own-entry.js';
import { briefFor, claimOf, createDesk, documentOf, slot } from './desk.js';

/** @param {string} id @param {string} state @param {object} [more] @returns {any} */
const state = (id, state, more = {}) => ({ slot: id, state, key: true, claims: [], origins: 0, why: '', ...more });
const PACKAGE = documentOf('P1', 'saltmarsh is a package on npm. The newest version of saltmarsh on npm is 5.1.0, '
  + 'published on 2026-10-06. Its licence is MIT.', {
  kind: 'package', title: 'saltmarsh 5.1.0', url: 'https://www.npmjs.com/package/saltmarsh', home: 'reed/saltmarsh',
});
const ended = 'The project reed/saltmarsh is archived: its owner has closed it.';
const project = (/** @type {string} */ warning = '') => documentOf('P2',
  `reed/saltmarsh is a project on GitHub. The code of reed/saltmarsh was last changed on 2026-10-21. ${warning}`, {
    kind: 'repository', title: 'reed/saltmarsh', url: 'https://github.com/reed/saltmarsh', warning,
  });

/** @param {any} t @param {string} question @param {any[]} documents @param {any[]} coverage @param {object} [more] */
function show(t, question, documents, coverage, more = {}) {
  const { study } = createDesk(t, { brief: briefFor(question, [slot('S1.1', 'reason why it stopped')], more) });
  study.documents.push(...documents);
  const isShown = showOwnEntries(study, coverage);
  return { isShown, said: study.claims.map(({ text }) => text), study };
}

test('a question for the reason or the day of something takes for granted that it happened', () => {
  const open = (/** @type {string} */ question, /** @type {any[]} */ coverage, /** @type {any[]} */ slots = []) =>
    isPremiseOpen(briefFor(question, slots), coverage);
  const nothing = [state('S1.1', 'empty')];
  for (const question of ['Why did saltmarsh stop?', 'Since when is it dead?', 'Warum wurde es eingestellt?',
    'Seit wann ruht es?']) assert.equal(open(question, nothing), true, question);
  for (const question of ['Is saltmarsh free?', 'Welche Lizenz hat es?', 'Whyte Tower: how high is it?']) {
    assert.equal(open(question, nothing), false, question);
  }
  assert.equal(open('Why did saltmarsh stop?', [state('S1.1', 'thin')]), false, 'somebody says why');
  assert.equal(open('Why did saltmarsh stop?', [state('S1.1', 'thin', { undecided: true })]), true);
  assert.equal(open('Why did saltmarsh stop?', []), false);
});

test('a point of the plan about what is taken for granted decides alone', () => {
  const slots = [slot('S1.1', 'whether it stopped', { about: 'premise' }), slot('S1.2', 'licence')];
  const brief = briefFor('What came after the end of saltmarsh?', slots);
  assert.equal(isPremiseOpen(brief, [state('S1.1', 'empty'), state('S1.2', 'filled')]), true);
  assert.equal(isPremiseOpen(brief, [state('S1.1', 'filled'), state('S1.2', 'empty')]), false);
});

test('the entries of what the question names are copied, with the sentence that shows it', (t) => {
  const { isShown, said, study } = show(t, 'Why did saltmarsh stop?', [PACKAGE, project()], [state('S1.1', 'empty')]);
  assert.equal(isShown, true);
  assert.deepEqual(said, ['The register npm shows version 5.1.0 of saltmarsh, published on 6 October 2026.',
    'The code of reed/saltmarsh was last changed on 21 October 2026.']);
  for (const claim of study.claims) {
    const { text } = study.documents.find(({ page }) => page.id === claim.page) ?? { text: '' };
    assert.ok(claim.quote !== '' && text.includes(claim.quote), claim.quote);
    assert.ok(isOwnEntry(claim));
  }
  assert.deepEqual(new Set(study.claims.map(({ id }) => id)).size, 2);
});

test('an end that the project tells itself stands there in its words and not beside the day of a change', (t) => {
  const { said } = show(t, 'Why did saltmarsh stop?', [PACKAGE, project(ended)], [state('S1.1', 'empty')]);
  assert.equal(said.length, 2);
  assert.equal(said[1], ended);
});

test('nothing is added to an answer, to a list, or about another thing', (t) => {
  const empty = [state('S1.1', 'empty')];
  assert.equal(show(t, 'Why did saltmarsh stop?', [PACKAGE], [state('S1.1', 'filled')]).isShown, false);
  assert.equal(show(t, 'Why did saltmarsh stop?', [PACKAGE], empty, { kind: 'list' }).isShown, false);
  assert.equal(show(t, 'Why did tidewater stop?', [PACKAGE, project()], empty).isShown, false);
  assert.equal(show(t, 'Why did saltmarsh stop?', [], empty).isShown, false);
});

test('a yes or no that only others give is shown beside the entry, one that the entry gives itself is not', (t) => {
  const answered = [state('S1.1', 'thin')];
  /** @param {string} question @param {string} page */
  const added = (question, page) => {
    const { study } = createDesk(t, { brief: briefFor(question, [slot('S1.1', 'whether it is developed')]) });
    study.documents.push(PACKAGE, documentOf('P9', 'Saltmarsh is dead.'));
    study.claims.push(claimOf('C1', page, 'saltmarsh is no longer developed.', { support: 'all' }));
    return showOwnEntries(study, answered);
  };
  assert.equal(added('Is saltmarsh still developed?', 'P9'), true);
  assert.equal(added('Wird saltmarsh noch gepflegt?', 'P9'), true);
  assert.equal(added('Why did saltmarsh stop?', 'P9'), true);
  assert.equal(added('Is saltmarsh free?', 'P1'), false, 'the entry says it itself');
  assert.equal(added('How big is saltmarsh?', 'P9'), false);
});

test('of a question for several things only the point that it begins with calls for the entry', (t) => {
  const slots = [slot('S1.1', 'day of version 5.1.0'), slot('S1.2', 'whether its jobs survive a crash')];
  const answered = [state('S1.1', 'filled'), state('S1.2', 'thin')];
  /** @param {string} question @param {string} first @param {object} [more] */
  const added = (question, first, more = {}) => {
    const { study } = createDesk(t, { brief: briefFor(question, slots, more) });
    study.documents.push(PACKAGE, documentOf('P9', 'The jobs of saltmarsh survive a crash.'));
    study.claims.push(claimOf('C1', first, 'Version 5.1.0 is of 6 October.', { slot: 'S1.1', support: 'all' }),
      claimOf('C2', 'P9', 'The jobs of saltmarsh survive a crash.', { slot: 'S1.2', support: 'all' }));
    return showOwnEntries(study, answered);
  };
  const both = 'When was saltmarsh 5.1.0 published, and do its jobs survive a crash?';
  assert.equal(added(both, 'P1'), false, 'the register gave the day itself');
  assert.equal(added(both, 'P9'), true, 'the day comes from somebody else');
  assert.equal(added('Is saltmarsh or tern faster?', 'P9', { kind: 'comparison' }), false);
});
