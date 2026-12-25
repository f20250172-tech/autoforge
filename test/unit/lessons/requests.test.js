// @ts-check
/** The matcher on the real collection: the requests with which its editor found the weaknesses of the first version. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { LESSON_TAGS, parseLesson } from '../../../src/lessons/format.js';
import { inferTags, matchLessons } from '../../../src/lessons/match.js';
import { sampleLesson } from './sample.js';

const DIR = path.resolve(import.meta.dirname, '../../../knowledge/lessons');
const collection = fs.readdirSync(DIR, { recursive: true }).map(String)
  .filter((file) => file.endsWith('.md') && !/README/.test(file))
  .map((file) => parseLesson(fs.readFileSync(path.join(DIR, file), 'utf8'), { file }));
const CSRF = 'csrf-check-on-every-changing-route';
const ENCODE = 'encode-for-the-place-of-output';

/** @param {string} text @param {string} [kind] @param {typeof collection} [lessons] */
const idsFor = (text, kind = 'web', lessons = collection) =>
  matchLessons(lessons, { text, kind }).map((match) => match.lesson.id);

/** @type {Array<{ kind: string, text: string, needs: string[], not: string }>} */
const REQUESTS = [
  {
    kind: 'web',
    text: 'A booking website for a hair salon where customers pick a time slot and get an SMS reminder the day before.',
    needs: ['typed-numbers-need-a-country-code', 'messages-go-to-addresses-of-the-request', CSRF],
    not: 'plan-for-the-messaging-window-and-price',
  },
  {
    kind: 'cli',
    text: 'A command-line tool that renames photos in a folder by the date they were taken, with a dry-run option and undo.',
    needs: ['safe-point-before-every-change', 'deletion-says-what-really-happened'],
    not: CSRF,
  },
  {
    kind: 'web',
    text: 'A customer portal where clients log in with a password and download their invoices as PDF files.',
    needs: ['login-limits-need-both-sides', 'recheck-password-before-session', 'exports-without-session-values'],
    not: 'opt-out-understands-plain-words',
  },
  {
    kind: 'web',
    text: 'A newsletter sign-up page that confirms each e-mail address and lets people unsubscribe.',
    needs: ['consent-belongs-to-an-address', 'opt-out-understands-plain-words', 'an-opt-out-outlives-other-events'],
    not: 'login-limits-need-both-sides',
  },
  {
    kind: 'web',
    text: 'An inventory tracker for one user: add items, change the stock, search the list and get a warning when stock '
      + 'is low.',
    needs: [CSRF, ENCODE, 'alert-limits-bundle-never-drop'],
    not: 'web-text-is-data-even-from-store',
  },
  {
    kind: 'web',
    text: 'A webhook receiver that accepts events from a payment service and forwards them to an e-mail address.',
    needs: ['webhooks-need-a-proven-sender', ENCODE],
    not: 'deletion-must-not-blank-ordinary-words',
  },
  {
    kind: 'capability',
    text: 'A tool that an AI agent can call to convert units such as miles to kilometres.',
    needs: ['same-name-is-not-same-origin', 'foreign-patterns-can-freeze'],
    not: CSRF,
  },
  {
    kind: 'workflow',
    text: 'A workflow that collects sales numbers every morning and posts a daily report to a chat channel.',
    needs: ['self-starting-things-start-off', 'build-messages-to-the-channel-length', 'stored-is-not-delivered'],
    not: 'automatic-replies-need-a-ceiling',
  },
  {
    kind: 'web',
    text: 'A small shop where customers order cakes and get WhatsApp updates about their order.',
    needs: [
      'tracking-code-proves-one-order', 'plan-for-the-messaging-window-and-price', 'typed-numbers-need-a-country-code',
    ],
    not: 'login-limits-need-both-sides',
  },
  {
    kind: 'web',
    text: 'A survey website with a public questionnaire and a CSV export of the answers for the owner.',
    needs: [ENCODE, 'exports-without-session-values', CSRF],
    not: 'typed-numbers-need-a-country-code',
  },
];

for (const { kind, text, needs, not } of REQUESTS) {
  test(`the right lessons for: ${kind}: ${text}`, () => {
    const ids = idsFor(text, kind);
    assert.deepEqual(needs.filter((id) => !ids.includes(id)), [], `missing in ${ids.join(', ')}`);
    assert.ok(collection.some((lesson) => lesson.id === not), 'the lesson that must not appear exists');
    assert.ok(!ids.includes(not), `${not} is in ${ids.join(', ')}`);
  });
}

test('a lesson about webhooks stands first for a webhook receiver', () => {
  assert.equal(idsFor(REQUESTS[5].text)[0], 'webhooks-need-a-proven-sender');
});

test('the kind of software is a topic of its own', () => {
  const lessons = ['cli', 'capabilities', 'workflows', 'chat'].map((tag) => sampleLesson({ id: tag, applies: [tag], kinds: ['any'] }));
  assert.deepEqual(idsFor('Converts miles', 'cli', lessons), ['cli']);
  assert.deepEqual(idsFor('Converts miles', 'capability', lessons), ['capabilities']);
  assert.deepEqual(idsFor('Converts miles', 'workflow', lessons), ['workflows']);
  assert.deepEqual(idsFor('Converts miles', 'web', lessons), []);
});

test('a website with any input gets the baseline, one without input or of another kind does not', () => {
  const baseline = [CSRF, ENCODE].sort();
  assert.deepEqual(idsFor('Keep a list of my plants: add one, edit it').sort(), baseline);
  assert.deepEqual(idsFor('A page that shows the phases of the moon'), []);
  assert.deepEqual(idsFor('Keep a list of my plants: add one, edit it', 'cli').filter((id) => baseline.includes(id)), []);
  const [match] = matchLessons(collection, { text: 'Add plants to a list', kind: 'web' });
  assert.match(match.why.join('\n'), /every website that people type something into/);
  // Chosen by its tags: a lesson that is not in the collection yet belongs to it as well.
  const later = sampleLesson({ id: 'later', applies: ['forms', 'http'] });
  assert.deepEqual(idsFor('Add plants to a list', 'web', [later, sampleLesson()]), ['later']);
});

test('the baseline keeps its place however many other lessons fit better, but not the whole of a short list', () => {
  const text = 'A shop with customers, orders, a contact form, WhatsApp, SMS and e-mail notifications, consent and a chat';
  for (const id of [CSRF, ENCODE]) assert.ok(idsFor(text).includes(id), id);
  const two = matchLessons(collection, { text, kind: 'web', limit: 2 }).map((match) => match.lesson.id);
  assert.equal(two.length, 2);
  assert.ok(![CSRF, ENCODE].includes(two[0]));
  assert.equal(matchLessons(collection, { text, kind: 'web', limit: 1 }).length, 1);
});

test('an unrelated request gets at most the baseline', () => {
  const others = idsFor('A tic-tac-toe game for two players').filter((id) => ![CSRF, ENCODE].includes(id));
  assert.deepEqual(others, []);
});

test('topics are found in the words people use', () => {
  /** @type {Array<[string, string[]]>} */
  const cases = [
    ['A newsletter sign-up page', ['forms', 'email']],
    ['People sign up for the pottery workshop', ['forms']],
    ['Users sign up and keep their own lists', ['forms', 'auth']],
    ['Members sign up for an account and for the newsletter', ['forms', 'email', 'auth']],
    ['Let readers subscribe and unsubscribe', ['forms', 'messaging', 'privacy']],
    ['with a double opt-in', ['forms', 'messaging', 'privacy']],
    ['Show a warning when it rains', ['notifications']],
    ['Readers receive weekly updates', ['notifications', 'scheduling']],
    ['The tool updates the list', []],
    ['Download the report as a PDF', ['exports']],
    ['A client portal', ['auth', 'exports']],
    ['A function an AI agent can call', ['model-output', 'capabilities']],
    ['Post the numbers to a channel', ['messaging']],
    ['Send a line to Slack or Discord', ['messaging']],
    ['Remind me about unpaid invoices and payments', ['customer-data', 'notifications']],
    ['A page with a search box', ['search']],
    ['Search the web for recipes', ['web-content']],
    ['Search my notes and search the web', ['search', 'web-content']],
    ['Search engine optimisation', []],
  ];
  for (const [text, tags] of cases) assert.deepEqual(inferTags(text), tags, text);
});

test('"e-mail" is one word, and words that fit everything do not count', () => {
  const lesson = sampleLesson({ title: 'Email mail', applies: ['cli'], mistake: 'The owner of the service.' });
  const why = (/** @type {string} */ text) => matchLessons([lesson], { text, tags: ['cli'] })[0].why.join('\n');
  assert.match(why('E-Mails by e-mail'), /same words: email$/m);
  assert.doesNotMatch(why('customer owner service address file user data'), /same words/);
});

test('a rare topic counts more than a common one, severity more than a coincidence but less than a topic', () => {
  const common = Array.from({ length: 9 }, (_, i) => sampleLesson({ id: `common-${i}`, applies: ['chat'] }));
  const rare = sampleLesson({ id: 'rare', applies: ['webhooks'] });
  assert.equal(idsFor('A chat with webhooks', 'web', [...common, rare])[0], 'rare');

  const one = { title: 'T', mistake: 'M', rule: ['R'] };
  const severe = sampleLesson({ ...one, id: 'severe', applies: ['chat', 'files'], severity: 'high' });
  const broad = sampleLesson({ ...one, id: 'broad', applies: ['chat', 'exports'], severity: 'low' });
  const wordy = sampleLesson({ ...one, id: 'wordy', applies: ['chat', 'files'], severity: 'low', title: 'Parrots' });
  const ids = (/** @type {string} */ text) => idsFor(text, 'web', [broad, wordy, severe]);
  assert.deepEqual(ids('A chat for parrots with an export'), ['broad', 'severe', 'wordy']);
});

test('at most three lessons of one family come first, unless nothing else fits', () => {
  const family = (/** @type {string} */ tag, /** @type {number} */ n) =>
    Array.from({ length: n }, (_, i) => sampleLesson({ id: `${tag}-${i}`, applies: [tag, 'files'], kinds: ['any'] }));
  const text = 'A chat about uploads with an export';
  const mixed = idsFor(text, 'workflow', [...family('chat', 9), ...family('uploads', 9), ...family('exports', 9)]);
  for (const tag of ['chat', 'uploads', 'exports']) {
    assert.ok(mixed.filter((id) => id.startsWith(tag)).length <= 3, mixed.join());
  }
  assert.equal(idsFor(text, 'workflow', family('chat', 9)).length, 8);
  for (const request of REQUESTS) {
    const matches = matchLessons(collection, request);
    const counts = Map.groupBy(matches, (match) => match.lesson.applies[0]);
    const others = matchLessons(collection, { ...request, limit: 99 }).slice(matches.length);
    for (const [tag, list] of counts) {
      assert.ok(list.length <= 3 || others.every((match) => match.lesson.applies[0] === tag), `${tag}: ${request.text}`);
    }
  }
});

test('an empty collection and 500 lessons', () => {
  assert.deepEqual(matchLessons([], { text: REQUESTS[0].text, kind: 'web' }), []);
  const many = Array.from({ length: 500 }, (_, i) => ({
    ...collection[i % collection.length], id: `lesson-${i}`, applies: [LESSON_TAGS[i % 30], LESSON_TAGS[(i * 7 + 1) % 30]],
  }));
  matchLessons(many, REQUESTS[0]); // the first call also pays for compiling
  const times = Array.from({ length: 3 }, () => {
    const start = performance.now();
    assert.equal(matchLessons(many, REQUESTS[0]).length, 8);
    return performance.now() - start;
  });
  // The fastest of three: another test may be using the processor.
  assert.ok(Math.min(...times) < 50, `${Math.min(...times)} ms`);
});
