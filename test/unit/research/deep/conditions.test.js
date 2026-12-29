/** What a question demands of every thing of a list, and which of them plainly do not fit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conditionOf, deniesAsked, endOf, judge, monthsBetween, newestDay, ownStateIn, wantedIn, whenOf,
} from '../../../../src/research/deep/conditions.js';
import { words } from '../../../../src/research/deep/agreement.js';
import { claimOf, documentOf, slot } from './desk.js';

const TODAY = '2026-12-15';
const CHANGE = slot('S1.2', 'day of the last change', { kind: 'date', of: 'S1.1' });
const FREE = slot('S1.3', 'whether it is free', { kind: 'yes or no', of: 'S1.1', condition: 'free' });
const says = (/** @type {string} */ value, more = {}) => claimOf('C1', 'P1', `Plume: ${value}`, { value, ...more });

test('the condition comes from the plan, or from the question when the plan only asks for the last change', () => {
  assert.equal(conditionOf({ ...CHANGE, condition: 'still developed' }, 'Which ones are there?'), 'still developed');
  assert.equal(conditionOf(CHANGE, 'Which job queues are actively maintained?'), 'actively maintained');
  assert.equal(conditionOf(CHANGE, 'Welche Programme werden noch gepflegt?'), 'noch gepflegt');
  assert.equal(conditionOf(CHANGE, 'Which job queues are there, and when were they last changed?'), '');
  assert.equal(conditionOf(slot('S1.2', 'day of the first release', { kind: 'date' }), 'Which are maintained?'), '');
});

const changed = (/** @type {string} */ value, more = {}) =>
  claimOf('C1', 'P1', `Plume was last changed on ${value}.`, { value, ...more });
/** @param {any[]} claims */
const maintained = (claims, condition = 'actively maintained') => judge(CHANGE, condition, claims, TODAY);

test('a last change that lies more than a year back fails "maintained"; the newest day counts', () => {
  const old = changed('2022-05-04');
  const fresh = claimOf('C2', 'P2', 'Plume was changed in November 2026.', { value: 'November 2026' });
  assert.deepEqual(maintained([old]), { verdict: 'fails', claim: old, date: '2022-05-04', isEnded: false });
  assert.equal(maintained([old, fresh]).verdict, 'fits');
  assert.equal(maintained([changed('2025-12-20')]).verdict, 'fits');
  assert.equal(maintained([changed('2025-12-14')]).verdict, 'fails', 'one day more than the year that is named');
  assert.equal(maintained([changed('2025-12-15')]).verdict, 'fits');
  assert.equal(maintained([]).verdict, 'open', 'what nobody knows is no failure');
  assert.equal(maintained([changed('a while ago')]).verdict, 'open');
  assert.equal(maintained([old], 'released since 2020').verdict, 'open', 'code judges only a condition that it knows');
});

test('a day shows that something goes on only when it is certain, has come, and is that of a change', () => {
  assert.equal(newestDay([changed('2027-02-03')], TODAY), null, 'not here yet');
  assert.equal(newestDay([changed('December 2026')], TODAY)?.date, '2026-12', 'the month has begun');
  assert.equal(newestDay([changed('07/08/2021')], TODAY), null, 'July or August');
  assert.equal(newestDay([changed('28/08/2026')], TODAY)?.date, '2026-08-28', 'only one reading');
  const prize = claimOf('C1', 'P1', 'Plume won a prize on 3 October 2026.', { value: '3 October 2026' });
  assert.equal(maintained([prize]).verdict, 'open');
  assert.equal(maintained([{ ...prize, isShortRight: true }]).verdict, 'fits', 'the checking call saw it');
  assert.equal(maintained([changed('2026-10-03', { isShortRight: false })]).verdict, 'open');
  const spanish = changed('2026-10-03', { text: 'Plume cambió por última vez el 2026-10-03.', lang: 'es' });
  assert.equal(maintained([spanish]).verdict, 'fits', 'the words of a change are known in two languages only');
});

test('what a source says about the end comes before every day', () => {
  for (const text of ['Plume was discontinued on 3 October 2026.',
    'Plume is no longer maintained since 3 October 2026.', 'Plume will be shut down on 1 March 2027.',
    'Plume wurde am 3. Oktober 2026 eingestellt.']) {
    const claim = claimOf('C1', 'P1', text, { value: '3 October 2026' });
    const found = maintained([changed('2026-10-01', { id: 'C2' }), claim]);
    assert.deepEqual(found, { verdict: 'fails', claim, date: '', isEnded: true }, text);
  }
  for (const text of ['Version 3 of Plume was discontinued and version 4 came on 3 October 2026.',
    'Plume is not abandoned: the last change is from 3 October 2026.']) {
    assert.equal(maintained([claimOf('C1', 'P1', text, { value: '3 October 2026' })]).verdict, 'fits', text);
  }
});

test('a "yes" or a "no" decides when it was confirmed; two sources that do not agree decide nothing', () => {
  const isFree = (/** @type {any[]} */ claims, condition = 'free') => judge(FREE, condition, claims, TODAY);
  const [no, yes] = [says('no', { isShortRight: true }), says('yes', { id: 'C2', isShortRight: true })];
  assert.deepEqual(isFree([no]), { verdict: 'fails', claim: no, date: '', isEnded: false });
  assert.equal(isFree([yes]).verdict, 'fits');
  for (const claims of [[no, yes], [says('partly')], [says('no')], [says('no', { isShortRight: false })],
    [{ ...no, when: 'past' }], [{ ...no, when: 'planned' }]]) {
    assert.equal(isFree(claims).verdict, 'open', JSON.stringify(claims));
  }
  // Without the checking call only a plain "no" in the words of the statement counts, whatever the model put beside it.
  const plain = claimOf('C1', 'P1', 'Plume is not free.', { value: 'yes' });
  assert.equal(isFree([plain]).verdict, 'fails');
  // A "no" to a condition with a "no" is a "yes".
  const without = claimOf('C1', 'P1', 'Plume shows no ads.', { value: 'no' });
  for (const condition of ['without ads', 'free of ads', 'ads-free', 'no ads']) {
    assert.equal(isFree([without], condition).verdict, 'open', condition);
  }
  const not = claimOf('C1', 'P1', 'Plume is not free of ads.', { value: 'no' });
  assert.equal(isFree([not], 'free of ads').verdict, 'fails');
});

test('the entry of a register tells the state of a thing, and a warning about one old version does not', () => {
  const entry = (/** @type {string} */ url, /** @type {string} */ warning, kind = 'package') =>
    endOf({ url, warning, kind });
  const npm = 'https://www.npmjs.com/package/plume';
  const old = 'Version 1.2.0 of plume is deprecated on npm: "Use version 2".';
  assert.equal(entry(npm, old), 'deprecated');
  assert.equal(entry(`${npm}/v/1.2.0`, old), '');
  const yanked = 'Version 2.0 of plume was withdrawn (yanked) on PyPI: "broken".';
  assert.equal(entry('https://pypi.org/project/plume/', yanked), 'withdrawn');
  assert.equal(entry('https://pypi.org/project/plume/2.0/', yanked), '');
  assert.equal(entry('https://pypi.org/project/plume/2.0/', 'The makers of plume call it inactive.'), 'inactive');
  const archived = 'The repository a/plume is archived: its owner no longer changes it.';
  assert.equal(entry('https://github.com/a/plume', archived, 'repository'), 'archived');
  assert.equal(entry(npm, 'read in a stored copy of 2026-10-03, because the page itself could not be opened'), '');
  assert.equal(entry('https://example.org/', 'withdrawn', 'paper'), '', 'the paper is withdrawn, not a program');
});

test('the state of a thing is told with the sentence that says it', () => {
  const warning = 'The repository a/plume is archived: its owner no longer changes it.';
  const text = `The licence of a/plume is MIT.\n\n${warning}`;
  const document = documentOf('P1', text,
    { kind: 'repository', title: 'a/plume', url: 'https://github.com/a/plume', warning });
  assert.deepEqual(ownStateIn(document), { state: 'archived', text: warning, sentences: [2] });
  assert.equal(ownStateIn(documentOf('P1', text, { kind: 'repository' })), null);
});

test('what a question does not want is not among the words that a source may not deny', () => {
  assert.deepEqual([...wantedIn('note apps without an account')], words('note apps'));
  assert.deepEqual([...wantedIn('frei von Werbung')], ['frei']);
  assert.deepEqual([...wantedIn('ad-free apps, for Windows')], words('free apps windows'));
});

test('whether something holds today: the answer of the call, and without it what is plain', () => {
  const at = (/** @type {string} */ text, more = {}) => whenOf(claimOf('C1', 'P1', text, more), TODAY);
  for (const [text, when] of [
    ['The Seabath had a slide until 2019.', 'past'], ['Das Seebad hatte bis 2019 eine Rutsche.', 'past'],
    ['The Seabath used to have a slide.', 'past'], ['The slide of the Seabath was torn down in 2019.', 'past'],
    ['The Seabath plans a slide for 2030.', 'planned'], ['Das Seebad eröffnet 2030 eine Rutsche.', 'planned'],
    ['The Seabath plans to build a slide.', 'planned'], ['Eine Rutsche ist geplant.', 'planned'],
    ['The Seabath has a slide and plans to build another.', 'now'], ['The power plant has a slide.', 'now'],
    ['The Seabath has a slide.', 'now'], ['The Seabath has had a slide since 2019.', 'now'],
    ['The slide of the Seabath may stay until 2031.', 'now'], ['The slide of the Seabath is used to train.', 'now'],
    ['The Seabath was built in 1931 and has a slide.', 'now'],
  ]) assert.equal(at(text), when, text);
  assert.equal(at('The Seabath had a slide until 2019.', { when: 'now' }), 'now');
  assert.equal(at('The Seabath has a slide.', { when: 'past' }), 'past');
  assert.equal(at('The Seabath has a slide.', { when: 'not said' }), 'now');
});

test('what a description in quotation marks speaks of is not planned, and an old name is no end', () => {
  for (const [text, when] of [
    ['The description of tide-watch on npm is "Shows planned closures of harbours".', 'now'],
    ['The makers of ada/tide gave it the topics "tides, planned, roadmap".', 'now'],
    ['The description of tide-watch on npm is "Tables of tides, formerly known as ebb".', 'now'],
    ['Tide Watch (formerly Ebb) shows tables of tides.', 'now'],
    ['Tide Watch, früher als Ebb bekannt, zeigt Gezeiten.', 'now'],
    ['The description of tide-watch on npm is "No longer maintained".', 'past'],
    ['Tide Watch formerly had tables of tides.', 'past'], ['The program "Tide Watch" is planned.', 'planned'],
  ]) assert.equal(whenOf(claimOf('C1', 'P1', text), TODAY), when, text);
});

test('months are counted as far as the day is known', () => {
  assert.equal(monthsBetween('2025-12-20', TODAY), 12);
  assert.equal(monthsBetween('2025-12-08', TODAY), 13);
  assert.equal(monthsBetween('2025-04', TODAY), 20);
  assert.equal(monthsBetween('2025', TODAY), 12);
});

test('a "not" counts only for what was asked', () => {
  const asked = new Set(words('Which pools in Fennwick have a sauna?'));
  for (const text of ['The Harbour Pool has no sauna.', 'There is no public sauna at the Harbour Pool.',
    'The Harbour Pool has no sauna yet.', 'The Harbour Pool does not have a sauna.',
    'The Harbour Pool is not in Fennwick.',
    'The Harbour Pool has never had a sauna.']) assert.equal(deniesAsked(text, asked), true, text);
  for (const text of ['Northbath has a sauna and no slide.', 'The sauna is not only for members.',
    'The Northbath pool has a sauna, not a steam bath.']) assert.equal(deniesAsked(text, asked), false, text);
  // Praise and other thoughts, where a "no" stands near the word.
  for (const text of ['No other pool in Fennwick has a sauna.', 'The sauna of the Northbath never closes.',
    'A no-fuss sauna.', 'No pool has a larger sauna than the Northbath.', 'You need no ticket for the sauna.',
    'There are no sauna fees.']) {
    assert.equal(deniesAsked(text, asked), false, text);
  }
  const german = new Set(words('Welche Schwimmbäder haben eine Sauna?'));
  assert.equal(deniesAsked('Eine Sauna gibt es im Hafenbad nicht.', german), true);
  assert.equal(deniesAsked('Die Sauna schließt im Sommer nicht.', german), false);
});
