// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../../../src/core/errors.js';
import {
  LESSON_KINDS,
  LESSON_LIMITS,
  LESSON_TAGS,
  parseLesson,
  renderLesson,
  validateLesson,
} from '../../../src/lessons/format.js';
import { sampleLesson } from './sample.js';

const FILE = path.join(import.meta.dirname, 'fixtures', 'chat', 'contact-details-are-claims.md');
const TEXT = fs.readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n');

/** @param {string} markdown @param {string} [file] @returns {ValidationError} */
function failure(markdown, file) {
  try {
    parseLesson(markdown, { file });
  } catch (err) {
    assert.ok(err instanceof ValidationError);
    return err;
  }
  throw new assert.AssertionError({ message: 'expected the lesson to be refused' });
}

test('reads every field of a well-formed file', () => {
  const lesson = parseLesson(TEXT, { file: FILE });
  assert.deepEqual(Object.keys(lesson).sort(), Object.keys(sampleLesson()).sort());
  assert.equal(lesson.id, 'contact-details-are-claims');
  assert.deepEqual(lesson.applies, ['customer-data', 'forms', 'chat']);
  assert.equal(lesson.severity, 'high');
  assert.match(lesson.mistake, /typed that customer's e-mail address\. Anyone/);
  assert.equal(lesson.rule.length, 2);
  assert.match(lesson.counterCase, /^An honest customer/);
  assert.equal(lesson.check.length, 2);
});

test('tolerates how a file was typed', () => {
  const expected = parseLesson(TEXT);
  const variants = {
    'Windows line ends': TEXT.replaceAll('\n', '\r\n'),
    'byte-order mark': `\uFEFF${TEXT}`,
    'list without brackets': TEXT.replace('[customer-data, forms, chat]', 'customer-data,forms ,  chat'),
    'quoted title': TEXT.replace(/title: (.*)/, 'title: "$1"'),
    'star bullets': TEXT.replaceAll('\n- ', '\n* '),
    'wrapped bullet': TEXT.replace('as unverified and', 'as unverified\n  and'),
  };
  for (const [name, text] of Object.entries(variants)) assert.deepEqual(parseLesson(text), expected, name);
  const spaced = TEXT.replaceAll('\n## ', '\n\n\n## ').replaceAll('\n- ', '\n\n\n- ').replaceAll('---\n', '---\n\n');
  assert.deepEqual(parseLesson(`\n\n${spaced}\n\n`), expected);
});

test('names the file and every problem at once', () => {
  const broken = TEXT.replace('forms, chat', 'forms, gossip')
    .replace('severity: high', 'severity: huge')
    .replace('source:', 'origin:')
    .replace(/## Counter-case\n.*\n/, '')
    .replace('- Given a new visitor, when they leave an address and a question, then both', '- Messages');
  const err = failure(broken, 'chat/other-name.md');
  for (const part of [
    'chat/other-name.md',
    'applies has the unknown entry "gossip"',
    'severity is "huge"',
    'origin is not a known key',
    'source is missing',
    '## Counter-case is missing',
    '## Check bullet 2 must have the form',
    'the file is named "other-name"',
  ]) {
    assert.ok(err.message.includes(part), `${part} in: ${err.message}`);
  }
  assert.equal(err.errors.length, 7);
  assert.equal(err.details.file, 'chat/other-name.md');
});

test('refuses a broken structure', () => {
  /** @type {Array<[string, RegExp]>} */
  const cases = [
    ['', /front matter is missing/],
    ['---\nid: a\n', /no closing "---"/],
    [TEXT.replace('kinds: [web]', 'kinds web'), /not "key: value": "kinds web"/],
    [TEXT.replace('kinds: [web]', 'kinds: []'), /kinds needs at least one entry/],
    [TEXT.replace('kinds: [web]', 'kinds: [web]\nid: b'), /id is given twice/],
    [TEXT.replace('forms, chat', 'chat, chat'), /names the same entry twice/],
    [`${TEXT}\n## Rule\n- Again.\n`, /## Rule is there twice/],
    [`${TEXT}\n## Notes\nMore.\n`, /"## Notes" is not a section/],
    [TEXT.replace('## Mistake', 'Hello\n## Mistake'), /before the first section: "Hello"/],
    [TEXT.replace('- Store', 'Store'), /## Rule has a line that is not a "- " bullet/],
    [TEXT.replace(/## Mistake\n[^#]*/, '## Mistake\n\n'), /## Mistake is empty/],
    [TEXT.replace('- Store', '-\n- Store'), /## Rule bullet 1 is empty/],
  ];
  for (const [text, pattern] of cases) assert.match(failure(text).message, pattern);
  assert.throws(() => parseLesson(/** @type {any} */ (undefined)), ValidationError);
});

test('a rendered lesson reads back equal', () => {
  const lessons = [
    parseLesson(TEXT),
    sampleLesson(),
    sampleLesson({ title: '"Yes" and "no"', source: "'quoted'" }),
    sampleLesson({ title: '"it\'s: quoted"', source: 'a: b, [c]' }),
    sampleLesson({ mistake: 'First.\n\nSecond.', rule: ['- starts with a dash', '# not a heading', '**bold**'] }),
    sampleLesson({ kinds: LESSON_KINDS.slice(0, 5), applies: LESSON_TAGS.slice(0, 6) }),
  ];
  for (const lesson of lessons) {
    assert.deepEqual(parseLesson(renderLesson(lesson), { file: `${lesson.id}.md` }), lesson);
  }
  assert.throws(() => renderLesson(sampleLesson({ title: '' })), /title is empty/);
});

test('every limit holds exactly', () => {
  const given = 'Given a, when b, then ';
  const word = (/** @type {number} */ n) => 'x'.repeat(n);
  /** @type {Array<[(n: number) => Partial<import('../../../src/lessons/format.js').Lesson>, number]>} */
  const limits = [
    [(n) => ({ id: word(n) }), LESSON_LIMITS.idChars],
    [(n) => ({ title: word(n) }), LESSON_LIMITS.titleChars],
    [(n) => ({ applies: LESSON_TAGS.slice(0, n) }), LESSON_LIMITS.tags],
    [(n) => ({ rule: Array(n).fill('Do it.') }), LESSON_LIMITS.bullets],
    [(n) => ({ check: Array(n).fill(`${given}c.`) }), LESSON_LIMITS.bullets],
    [(n) => ({ rule: [word(n)] }), LESSON_LIMITS.bulletChars],
    [(n) => ({ check: [given + word(n - given.length)] }), LESSON_LIMITS.bulletChars],
    [(n) => ({ counterCase: word(n) }), LESSON_LIMITS.counterCaseChars],
  ];
  for (const [change, max] of limits) {
    assert.deepEqual(validateLesson(sampleLesson(change(max))), { ok: true, errors: [] });
    const { ok, errors } = validateLesson(sampleLesson(change(max + 1)));
    assert.equal(ok, false);
    assert.equal(errors.length, 1);
    assert.match(errors[0], new RegExp(`\\b${max + 1}\\b.*at most ${max} are allowed`));
  }

  const base = renderLesson(sampleLesson({ mistake: 'x' })).length - 1;
  const full = sampleLesson({ mistake: word(LESSON_LIMITS.totalChars - base) });
  assert.equal(renderLesson(full).length, LESSON_LIMITS.totalChars);
  assert.match(validateLesson({ ...full, mistake: `${full.mistake}x` }).errors[0], /1901 characters in total/);
});

test('values that are no lessons are described, not thrown on', () => {
  for (const value of [null, 'text', [], 7]) assert.deepEqual(validateLesson(value).ok, false);
  assert.equal(validateLesson({}).errors.length, 10);
  const { errors } = validateLesson({
    ...sampleLesson({ id: 'Not An Id', mistake: '## Rule\nx' }),
    rule: 'text',
    extra: 1,
  });
  assert.deepEqual(errors.map((e) => e.split(' ').slice(0, 2).join(' ')).sort(), [
    '## Mistake', '## Rule', 'extra is', 'id is',
  ]);
});
