// @ts-check
/** The pure parts of the page "Lessons", and that it knows the same topics as the lessons. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LESSON_TAGS, parseLesson } from '../../../src/lessons/format.js';
import { LESSON_TEMPLATE, originText, visibleText } from '../../../ui/views/lessons.js';
import { showInvisible } from '../../../src/lessons/characters.js';
import { SOURCES_PAGE, lastPageStart } from '../../../ui/views/research.js';

test('the page offers every topic', () => {
  const code = fs.readFileSync(new URL('../../../ui/views/lessons.js', import.meta.url), 'utf8');
  const list = /const TAGS = \[([\s\S]*?)\];/.exec(code)?.[1] ?? '';
  assert.deepEqual([...list.matchAll(/'([\w-]+)'/g)].map((match) => match[1]), [...LESSON_TAGS].sort());
});

test('the example in the form cannot be added as it is, but only id and title are missing', () => {
  assert.throws(() => parseLesson(LESSON_TEMPLATE), (/** @type {any} */ err) => {
    assert.deepEqual(err.errors.map((/** @type {any} */ e) => e.path), ['id', 'title']);
    return true;
  });
  const filled = LESSON_TEMPLATE.replace('id:', 'id: my-lesson').replace('title:', 'title: My lesson');
  assert.equal(parseLesson(filled).id, 'my-lesson');
});

test('says where a lesson comes from, also when the build is gone', () => {
  assert.equal(originText({ type: 'builtin' }), 'Comes with AutoForge');
  assert.equal(originText({ type: 'person' }), 'Written by you');
  assert.equal(originText({ type: 'program' }), 'Sent by a program');
  assert.equal(originText({ type: 'build', runTitle: 'Shop\u202e' }), 'Proposed by the build "Shop[U+202E]"');
  assert.equal(originText({ type: 'build', runId: 'run_1', runTitle: 'Cake shop' }), 'Proposed by the build "Cake shop"');
  assert.equal(originText({ type: 'build', runId: 'run_1', runTitle: null, projectName: null }), 'Proposed by the build "run_1"');
});

test('the page shows a character that nobody can see the same way as the command line', () => {
  for (const text of ['plain', 'a\u200bb', `x${String.fromCodePoint(0xe0041)}`, '\u202eabc', 'A heart ❤️, a family 👨‍👩‍👧', '👋\ufe0f\ufe0f\u200d', 'line\nbreak\ttab', '\u001b[8m', 'e\u0301']) {
    assert.equal(visibleText(text), showInvisible(text), JSON.stringify(text));
  }
  assert.equal(visibleText(undefined), '');
});

test('when the last source of the last page is removed, the page before is shown', () => {
  assert.equal(SOURCES_PAGE, 100);
  assert.deepEqual([0, 1, 100, 101, 200, 201].map(lastPageStart), [0, 0, 0, 100, 100, 200]);
});
