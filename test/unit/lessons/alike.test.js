// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SAME_LESSON, lessonLikeness } from '../../../src/lessons/alike.js';
import { parseLesson } from '../../../src/lessons/format.js';

const DIR = path.resolve(import.meta.dirname, '../../../knowledge/lessons');
const collection = fs.readdirSync(DIR, { recursive: true }).map(String)
  .filter((file) => file.endsWith('.md') && !/README/.test(file))
  .map((file) => parseLesson(fs.readFileSync(path.join(DIR, file), 'utf8')));
/** @param {string} title @param {string[]} rule @param {object} [more] */
const told = (title, rule, more = {}) => ({ title, rule, ...more });

test('the same text is 1, however short it is and in whatever script', () => {
  for (const lesson of [told('No', []), told('Return new values', ['Return them.']), told('日本', []), ...collection]) {
    assert.equal(lessonLikeness(lesson, structuredClone(lesson)), 1, lesson.title);
  }
  assert.equal(lessonLikeness(told('Return NEW values!', ['Return them']), told('return new values', ['return them.'])), 1);
  assert.equal(lessonLikeness(told('日本', []), told('中国', [])), 0);
  assert.equal(lessonLikeness(told('', []), told('', [])), 0, 'nothing is not the same as nothing');
});

test('two different built-in lessons are never taken for the same, and the order does not matter', () => {
  let highest = 0;
  for (const [i, a] of collection.entries()) {
    for (const b of collection.slice(0, i)) {
      const value = lessonLikeness(a, b);
      assert.equal(value, lessonLikeness(b, a));
      assert.ok(value < SAME_LESSON - 0.05, `${a.id} ~ ${b.id}: ${value}`);
      highest = Math.max(highest, value);
    }
  }
  assert.ok(highest > 0.2, 'the measure sees that they are about similar software');
});

test('a lesson that is told again in other words is recognised', () => {
  /** @type {Array<[string, string, string[]]>} */
  const again = [
    ['recheck-password-before-session', 'Verify that the password has not changed before creating the session',
      ['After the slow password check, read the stored password again in the transaction that creates the session, and refuse if it changed.', 'Change a password and end all other sessions in one transaction.']],
    ['exit-code-zero-proves-nothing', 'Exit code 0 does not prove that tests ran',
      ['Count the tests that ran and refuse a run with zero tests.', 'Treat skipped tests as not passed.']],
    ['drop-the-trunk-zero', 'Remove the zero after the country code of phone numbers',
      ['Remove a zero that follows the country code before a number is stored.', 'Keep the zero for countries such as Italy, where it is part of the number.']],
  ];
  for (const [id, title, rule] of again) {
    const original = collection.find((lesson) => lesson.id === id) ?? assert.fail(id);
    assert.ok(lessonLikeness(told(title, rule), original) >= SAME_LESSON, id);
    for (const other of collection) {
      if (other !== original) assert.ok(lessonLikeness(told(title, rule), other) < SAME_LESSON, `${id} ~ ${other.id}`);
    }
  }
});

test('a weak model that proposes one short insight after every build is recognised by its story', () => {
  const story = {
    mistake: 'A counter returned the value from before the change.',
    counterCase: 'Callers that need the former value can still read it.',
    check: ['Given a counter at 0, when it is increased by 2, then 2 is returned.'],
  };
  const first = told('A function that changes a value returns the changed one', ['Return the state after a change, not the one before it.'], story);
  for (const [title, rule] of [
    ['Functions that modify something hand back the updated result', 'Give the caller the value as it is once the modification is done.'],
    ['Increment returns the new value', 'After incrementing, return the updated number instead of the previous number.'],
    ['Mutating calls answer with the current state', 'When a call mutates state, answer with the state that holds afterwards.'],
    ['Do not return stale data after an update', 'Read the value again after updating it and return that.'],
  ]) assert.ok(lessonLikeness(first, told(title, [rule], story)) >= SAME_LESSON, title);
});

test('a new insight about a known topic is no repetition, however short', () => {
  for (const lesson of [
    told('Compare phone numbers only after bringing them into one form', ['Store each phone number in international form.', 'Compare digits only.']),
    told('A password reset ends all sessions', ['Close every session when the password was reset.']),
    told('Session cookies need the Secure flag', ['Set Secure and HttpOnly.']),
    told('Tests need their own database', ['Give every test a new database file.']),
  ]) {
    const [value, id] = collection.map((other) => /** @type {[number, string]} */ ([lessonLikeness(lesson, other), other.id])).sort((a, b) => b[0] - a[0])[0];
    assert.ok(value < SAME_LESSON, `${lesson.title} ~ ${id}: ${value}`);
  }
});
