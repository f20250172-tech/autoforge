// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../../../src/core/errors.js';
import { LESSON_TAGS, parseLesson } from '../../../src/lessons/format.js';
import { inferTags, matchLessons } from '../../../src/lessons/match.js';
import { sampleLesson } from './sample.js';

const fixture = (/** @type {string} */ name) =>
  parseLesson(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', `${name}.md`), 'utf8'));
const claims = fixture('chat/contact-details-are-claims');
const limits = fixture('chat/limits-count-per-person');
const skipped = fixture('build/skipped-is-not-passed');
const all = [skipped, limits, sampleLesson(), claims];
const ids = (/** @type {import('../../../src/lessons/match.js').LessonMatch[]} */ matches) =>
  matches.map((match) => match.lesson.id);

test('topics are found by whole words, plurals and spelling variants', () => {
  /** @type {Array<[string, string[]]>} */
  const cases = [
    [
      'Customers get a WhatsApp or SMS when their orders are ready',
      ['customer-data', 'orders', 'notifications', 'messaging', 'whatsapp', 'phone-numbers'],
    ],
    ['NOTIFY the owner by E-Mail', ['notifications', 'email']],
    ['Sign-in with a password', ['auth', 'sessions']],
    ['Upload pictures', ['uploads']],
    ['Export bookings as CSV', ['customer-data', 'forms', 'exports']],
    ['"Delete my data" button', ['deletion', 'ui']],
    ['webhooks on a schedule', ['webhooks', 'scheduling']],
    ['live chat', ['chat', 'http']],
    ['copies two directories, many dependencies', ['files', 'dependencies']],
  ];
  for (const [text, tags] of cases) assert.deepEqual(inferTags(text), tags, text);
});

test('tricky sentences do not give a false topic', () => {
  for (const text of [
    '',
    'Tidy the border of the chateau in order to please the latest contestants',
    'Print the numbers in alphabetical order, in the form of a circle on any platform',
    'Sort order: order by name; this may lead to ties',
    'Transform the profile of a mountain; purchase nothing',
  ]) {
    assert.deepEqual(inferTags(text), [], text);
  }
  assert.deepEqual(inferTags('Take an order from a customer in order to bake'), ['customer-data', 'orders']);
});

test('an everyday word names a technical topic only with a second sign in the same sentence', () => {
  /** @type {Array<[string, string, string]>} topic, without a second sign, with one */
  const cases = [
    ['files', 'A business directory for our town', 'Renames everything in a directory'],
    ['sessions', 'The training sessions of our team', 'A session that expires on the server'],
    ['sessions', 'My cookie recipes', 'A cookie in the browser'],
    ['deployment', 'A plan of my container garden', 'A container image'],
    ['cli', 'Departures at the bus terminal', 'A command in the terminal'],
    ['secrets', 'Grandma’s secret recipe', 'A secret with a token'],
    ['testing', 'Facts about pregnancy tests', 'It runs the tests'],
    ['model-output', 'A writing prompt for my class', 'A prompt for an assistant'],
    ['workflows', 'Our sales pipeline', 'A pipeline with an approval'],
    ['deletion', 'The owner can remove a row', 'The owner can remove the data of a guest'],
    ['deletion', 'Delete an item from the list', 'Delete my account'],
    ['exports', 'An export business for coffee', 'Export the orders'],
    ['exports', 'A list of birds', 'Download the list'],
    ['files', 'A file cabinet', 'Copies each file'],
    ['messaging', 'A message in a bottle', 'Send a message'],
    ['orders', 'Law and order', 'An online order'],
  ];
  for (const [topic, without, withOne] of cases) {
    assert.ok(!inferTags(without).includes(topic), `${topic}: ${without}`);
    assert.ok(inferTags(withOne).includes(topic), `${topic}: ${withOne}`);
  }
  assert.ok(!inferTags('My cookie recipes. The server is fast.').includes('sessions'), 'another sentence is no sign');
  // In the description of a part of a program these words mean what programmers mean.
  assert.deepEqual(inferTags('src/session.js keeps the cookie', { technical: true }), ['sessions']);
});

test('every topic is found by its own name', () => {
  assert.deepEqual(LESSON_TAGS.filter((tag) => !inferTags(tag, { technical: true }).includes(tag)), []);
});

test('a related build gets the right lessons first, with reasons', () => {
  const matches = matchLessons(all, { text: 'A shop with a chat where visitors leave an address', kind: 'web' });
  assert.deepEqual(ids(matches), ['contact-details-are-claims'], 'nothing is said about a limit');
  const more = matchLessons(all, { text: 'A chat with a rate limit', kind: 'web' });
  assert.deepEqual(ids(more), ['limits-count-per-person']);
  assert.match(matches[0].why.join('\n'), /same topics: customer-data, chat\n.*same words: .*visitor/);
});

test('an unrelated build gets none', () => {
  for (const text of ['', 'A page that shows the phases of the moon', 'Convert temperatures in order to help cooks']) {
    assert.deepEqual(matchLessons(all, { text, kind: 'web' }), [], text);
  }
  // One or two words in common are a coincidence, several with one in the title are not.
  const lesson = sampleLesson({ title: 'Moon phases need a time zone', mistake: 'A calendar was wrong at midnight.' });
  assert.deepEqual(matchLessons([lesson], { text: 'A moon calendar' }), []);
  assert.deepEqual(ids(matchLessons([lesson], { text: 'A calendar of moon phases' })), ['sample-lesson']);
});

test('the kind of software filters, "any" always fits, an unknown kind is refused', () => {
  const text = 'a quality gate, uploads, a chat with customers and a rate limit';
  assert.deepEqual(ids(matchLessons(all, { text, kind: 'cli' })), ['skipped-is-not-passed']);
  assert.equal(matchLessons(all, { text }).length, 4);
  assert.equal(matchLessons(all, { text, kind: 'any' }).length, 4);
  assert.throws(() => matchLessons(all, { text, kind: 'app' }), ValidationError);
});

test('given tags count like found ones', () => {
  const matches = matchLessons(all, { tags: ['uploads', 'uploads'] });
  assert.deepEqual(ids(matches), ['sample-lesson']);
  assert.equal(matches[0].score, matchLessons(all, { text: '', tags: ['uploads'] })[0].score);
});

test('topics outweigh words, and severity breaks ties', () => {
  const words = 'gallery stored picture under name visitor sent random upload original owner stranger chosen';
  const wordy = sampleLesson({ id: 'wordy', title: 'Gallery picture stranger', applies: ['cli'], mistake: words });
  const tagged = sampleLesson({ id: 'tagged', title: 'T', applies: ['chat'], mistake: 'M', rule: ['R'] });
  const found = matchLessons([wordy, tagged], { text: words.replace('upload', ''), tags: ['chat'] });
  assert.deepEqual(ids(found), ['tagged', 'wordy']);

  const severities = /** @type {const} */ (['low', 'high', 'medium']);
  const same = severities.map((severity) => ({ ...tagged, id: severity, severity }));
  assert.deepEqual(ids(matchLessons(same, { tags: ['chat'] })), ['high', 'medium', 'low']);
});

test('the limit holds and the result does not depend on the order of the lessons', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...limits, id: `lesson-${String(i).padStart(2, '0')}` }));
  const options = { text: 'support chat', tags: ['rate-limits'] };
  const matches = matchLessons(many, options);
  assert.equal(matches.length, 8);
  assert.deepEqual(matchLessons([...many].reverse(), options), matches);
  assert.equal(ids(matchLessons(many, { ...options, limit: 2 })).join(), 'lesson-00,lesson-01');
  assert.deepEqual(matchLessons(many, { ...options, limit: 0 }), []);
});
