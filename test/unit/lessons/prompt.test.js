// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { lessonsForFile, lessonsForReview, lessonsForSpec } from '../../../src/lessons/prompt.js';
import { sampleLesson } from './sample.js';

/** @param {Partial<import('../../../src/lessons/format.js').Lesson>} [changes] */
const match = (changes) => ({ lesson: sampleLesson(changes), score: 10, why: [] });
const many = Array.from({ length: 10 }, (_, i) =>
  match({
    id: `lesson-${i}`,
    rule: [`Rule ${i} ${'r'.repeat(100)}`, `Last rule of ${i}`],
    counterCase: `Counter ${i} end`,
  }),
);

test('no matches give no text', () => {
  assert.equal(lessonsForSpec([]), '');
  assert.equal(lessonsForReview([]), '');
  assert.equal(lessonsForFile([], { path: 'a.js', purpose: 'uploads' }), '');
});

test('the specification gets id, title, rules and checks', () => {
  const text = lessonsForSpec([match()]);
  for (const part of ['[sample-lesson]', 'Upload names are', '- Give every upload', '- Given a picture']) {
    assert.ok(text.includes(part), part);
  }
});

test('the reviewer gets the rule in one line and the counter-case', () => {
  const text = lessonsForReview([match({ rule: ['Do this', 'Do that.'], counterCase: 'One.\n\nTwo.' })]);
  assert.ok(text.endsWith('\n\n- [sample-lesson] Do this. Do that.\n  But: One. Two.'));
});

test('budgets hold, and lessons are dropped whole from the end', () => {
  const file = { path: 'src/uploads.js', purpose: 'stores uploads' };
  /** @type {Array<[(maxChars?: number) => string, number, (i: number) => string]>} */
  const texts = [
    [(maxChars) => lessonsForSpec(many, { maxChars }), 3500, () => 'then it lands in the upload folder.'],
    [(maxChars) => lessonsForReview(many, { maxChars }), 2500, (i) => `Counter ${i} end`],
    [(maxChars) => lessonsForFile(many, file, { maxChars }), 1200, (i) => `Last rule of ${i}`],
  ];
  for (const [render, defaultMax, ending] of texts) {
    assert.ok(render().length <= defaultMax && render() !== '');
    for (const maxChars of [0, 50, 400, 700, 1000, 5000, 10_000]) {
      const text = render(maxChars);
      assert.ok(text.length <= maxChars, `${text.length} <= ${maxChars}`);
      const [, ...blocks] = text.split('\n\n');
      assert.deepEqual(blocks.map((block) => /\[lesson-(\d)\]/.exec(block)?.[1]), blocks.map((_, i) => String(i)));
      blocks.forEach((block, i) => assert.ok(block.endsWith(ending(i)), block));
    }
    assert.equal(render(10_000).split('\n\n').length, 11);
  }
});

test('one lesson that is too large does not push out the others', () => {
  const large = match({ id: 'large', rule: ['x'.repeat(240), 'y'.repeat(240)] });
  const text = lessonsForReview([large, match()], { maxChars: 500 });
  assert.ok(!text.includes('[large]') && text.includes('[sample-lesson]'));
});

test('a file gets only the lessons about its path and purpose', () => {
  const matches = [
    match(),
    match({ id: 'limits', title: 'Count per visitor', applies: ['rate-limits'], mistake: 'M', rule: ['Count.'] }),
  ];
  const ids = (/** @type {string} */ path, /** @type {string} */ purpose) =>
    [...lessonsForFile(matches, { path, purpose }).matchAll(/^\[(.+?)\]/gm)].map((found) => found[1]);
  assert.deepEqual(ids('src/upload-store.js', 'saves pictures'), ['sample-lesson']);
  assert.deepEqual(ids('src/rateLimit.js', 'counts requests'), ['limits']);
  assert.deepEqual(ids('src/moon.js', 'draws the moon'), []);
});
