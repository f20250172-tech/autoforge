// @ts-check
/** A review fits, is made in parts, or says that it did not happen. The project is real, the model is a function. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_REQUESTS, PART_CHARS, REVIEW_CHARS, askReviewer } from '../../../src/builder/review-request.js';
import { getStack } from '../../../src/builder/stacks.js';
import { LlmContextError, LlmInvalidOutputError, LlmUnavailableError } from '../../../src/core/errors.js';
import { useTempDir } from '../../helpers/tmp.js';
import { sampleLesson } from '../lessons/sample.js';

const VERIFY = /** @type {any} */ ({ ok: true, checks: [{ name: 'tests', ok: true, skipped: false, output: '' }], failures: [] });
const HTTP = { lesson: sampleLesson({ id: 'http-404', title: 'Unknown paths', rule: [`Answer with 404. ${'x'.repeat(200)}`] }), score: 1, why: [] };
const line = "export const text = 'a line of a module that is as long as many others';\n";

/**
 * @param {import('node:test').TestContext} t @param {Record<string, number>} files name → characters
 * @param {(request: { text: string, size: number }) => unknown} answer throws or gives the review
 */
function world(t, files, answer) {
  const projectDir = useTempDir(t);
  for (const [name, chars] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectDir, name)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, name), `// ${name}\n${line.repeat(Math.ceil(chars / line.length))}`);
  }
  /** @type {Array<{ text: string, size: number, salt: string, shown: string[] }>} */
  const requests = [];
  const env = /** @type {any} */ ({
    projectDir, runId: 'r', signal: new AbortController().signal, log() {}, stack: getStack('node-cli'), lessons: [HTTP],
    spec: { title: 'Shop', summary: 'A shop.', features: [{ id: 'F1', title: 'Buying', description: 'People buy.', acceptance: ['An order is kept for ever'] }] },
    plan: { files: Object.keys(files).map((name) => ({ path: name, kind: name.startsWith('test/') ? 'test' : 'source', purpose: 'p', exports: [], dependsOn: [], covers: ['F1'] })) },
    llm: {
      async completeJson(/** @type {any} */ { messages, cacheSalt }) {
        const text = messages.map((/** @type {any} */ m) => m.content).join('');
        const request = { text, size: text.length, salt: cacheSalt, shown: Object.keys(files).filter((name) => text.includes(`--- ${name} ---`)) };
        requests.push(request);
        return { value: answer(request) ?? { verdict: 'approve', issues: [] } };
      },
    },
  });
  return { env, requests };
}
const upTo = (/** @type {number} */ limit) => (/** @type {{ size: number }} */ { size }) => {
  if (size > limit) throw new LlmContextError('prompt too long');
};

test('an ordinary project is reviewed with one request that holds files, rules, specification and lessons', async (t) => {
  const { env, requests } = world(t, { 'src/a.js': 4000, 'src/b.js': 4000, 'test/a.test.js': 2000 }, () => undefined);
  const review = await askReviewer(env, VERIFY, 1);
  assert.deepEqual([review.abstained, review.unseen, review.given.map((l) => l.id), requests.length], [false, [], ['http-404'], 1]);
  assert.deepEqual(requests[0].shown, ['src/a.js', 'src/b.js', 'test/a.test.js']);
  assert.match(requests[0].text, /An order is kept for ever/);
});

test('a refusal for size: asked again without the lessons, which then do not count as given', async (t) => {
  const { env, requests } = world(t, { 'src/a.js': 8000 }, ({ text }) => {
    if (text.includes('http-404')) throw new LlmContextError('prompt too long');
    return { verdict: 'changes_needed', issues: [{ severity: 'high', file: 'src/a.js', quote: line.trim(), title: 't', detail: 'd', suggestion: 's', lesson: 'http-404' }] };
  });
  const review = await askReviewer(env, VERIFY, 1);
  assert.deepEqual([review.abstained, review.given, requests.length], [false, [], 2]);
  assert.deepEqual([review.issues[0].confirmed, review.issues[0].lesson], [true, undefined]);
  assert.notEqual(requests[0].salt, requests[1].salt);
});

test('still too long: every file is reviewed in parts, each with a summary of the specification', async (t) => {
  const files = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/m${i}.js`, 4500]));
  const { env, requests } = world(t, { ...files, 'test/a.test.js': 1000 }, upTo(PART_CHARS));
  const review = await askReviewer(env, VERIFY, 1);
  assert.equal(review.abstained, false);
  assert.deepEqual(review.unseen, ['test/a.test.js'], 'tests alone are not reviewed, and that is said');
  const parts = requests.slice(2);
  assert.deepEqual(parts.flatMap((part) => part.shown), Object.keys(files));
  for (const part of parts) {
    assert.ok(part.size <= PART_CHARS, `${part.size}`);
    assert.match(part.text, /Product: Shop/);
    assert.doesNotMatch(part.text, /An order is kept for ever/);
    assert.match(part.text, /one part of the project. Its other files exist and are reviewed on their own/);
  }
  assert.equal(new Set(requests.map((r) => r.salt)).size, requests.length, 'no request is answered from the cache of another');
});

test('a model with a very small window gets halves, and a file that it cannot take is named', async (t) => {
  const { env, requests } = world(t, { 'src/a.js': 3000, 'src/b.js': 3000, 'src/large.js': 12_000 }, upTo(7000));
  const review = await askReviewer(env, VERIFY, 1);
  assert.deepEqual([review.abstained, review.unseen], [false, ['src/large.js']]);
  assert.deepEqual(requests.filter((r) => r.size <= 7000).flatMap((r) => r.shown), ['src/a.js', 'src/b.js']);
});

test('when nobody can take or answer it, the review abstains and says why; the cost has an end', async (t) => {
  const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`src/m${i}.js`, 4500]));
  const never = world(t, files, upTo(10));
  const tooLong = await askReviewer(never.env, VERIFY, 1);
  assert.deepEqual([tooLong.abstained, tooLong.unseen.length, tooLong.given, never.requests.length], [true, 30, [], MAX_REQUESTS]);
  assert.match(tooLong.reason, /no configured model takes a request of this size/);

  const broken = await askReviewer(world(t, { 'src/a.js': 100 }, () => { throw new LlmInvalidOutputError('no JSON'); }).env, VERIFY, 1);
  assert.deepEqual([broken.abstained, broken.reason], [true, 'the reviewing model gave no usable answer (no JSON)']);
  const away = world(t, { 'src/a.js': 100 }, () => { throw new LlmUnavailableError('quota', { retryAt: 5 }); });
  const later = await askReviewer(away.env, VERIFY, 1);
  assert.deepEqual([later.abstained, later.retryAt, away.requests.length], [true, 5, 1]);
});

test('a large project is not reviewed in silence only in part: what does not fit follows in further requests', async (t) => {
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/m${i}.js`, 6000]));
  const { env, requests } = world(t, files, upTo(REVIEW_CHARS));
  const review = await askReviewer(env, VERIFY, 1);
  assert.deepEqual([review.abstained, review.unseen], [false, []]);
  assert.deepEqual(requests.flatMap((r) => r.shown).sort(), Object.keys(files).sort());
  assert.ok(requests.length <= 5 && requests.every((r) => r.size <= REVIEW_CHARS), requests.map((r) => r.size).join(' '));
});
