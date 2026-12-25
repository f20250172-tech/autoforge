// @ts-check
/** The pure parts of the page "Lessons", and that it knows the same topics as the lessons. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LESSON_TAGS, parseLesson } from '../../../src/lessons/format.js';
import { LESSON_TEMPLATE, originText } from '../../../ui/views/lessons.js';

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
  assert.equal(originText({ type: 'build', runId: 'run_1', runTitle: 'Cake shop' }), 'Proposed by the build "Cake shop"');
  assert.equal(originText({ type: 'build', runId: 'run_1', runTitle: null, projectName: null }), 'Proposed by the build "run_1"');
});
