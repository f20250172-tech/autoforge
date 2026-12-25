// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSystemPrompt, clipText, createAi, parseAiReply } from '../src/chat/ai.js';
import { normalizeConfig } from '../src/config.js';
import { createCollectingLogger, createFakeClock, minimalConfig } from './helpers.js';

const config = normalizeConfig(minimalConfig({
  business: { name: 'Test Shop', hours: '9-5', currency: 'EUR' },
  offerings: [
    { key: 'table', name: 'Tables', priceFrom: 100, leadTime: '2 weeks', tags: ['oak'] },
    { key: 'chair', name: 'Chairs' },
  ],
}));

/** @param {unknown} content @param {number} [status] */
const completion = (content, status = 200) => new Response(
  JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status },
);

/** @param {(url: string, init: any) => any} fetch @param {{ timeoutMs?: number, apiKey?: string }} [options] */
function setup(fetch, { timeoutMs, apiKey = 'sk-secret' } = {}) {
  const clock = createFakeClock();
  /** @type {import('./helpers.js').LogEntry[]} */
  const logs = [];
  const ai = { baseUrl: 'http://ai.test/v1', apiKey, model: 'm1' };
  const app = /** @type {any} */ ({
    clock, config, log: createCollectingLogger(logs), settings: { effective: () => ai },
    fetch: async (/** @type {string} */ url, /** @type {any} */ init) => fetch(url, init),
  });
  const service = createAi(app, { timeoutMs });
  const ask = (text = 'hi', /** @type {any[]} */ history = []) => (
    service.reply({ conversation: { id: 1 }, history, text, kbHits: [{ question: 'Q1', answer: 'A1' }] }));
  return { service, ask, clock, logs, ai };
}

test('parses what models really send', () => {
  const parse = (/** @type {string} */ text) => parseAiReply(text, config.offerings);
  const full = { reply: 'Hello', interest: { offeringKey: 'table', summary: 'wants one' }, needsHuman: true };
  assert.deepEqual(parse(JSON.stringify(full)), full);
  assert.deepEqual(parse(`\`\`\`json\n${JSON.stringify(full, null, 2)}\n\`\`\``), full);
  assert.deepEqual(parse(`Sure! Here you go: ${JSON.stringify(full)} Hope this helps {smile}`), full);
  assert.deepEqual(parse(`<think>{"reply":"no"} hmm</think>${JSON.stringify(full)}`), full);
  assert.deepEqual(parse(`reasoning without opening tag</think>\n${JSON.stringify(full)}`), full);
  const plain = { interest: null, needsHuman: false };
  assert.deepEqual(parse('Just text with a } brace'), { reply: 'Just text with a } brace', ...plain });
  assert.deepEqual(parse('```\nfenced text\n```'), { reply: 'fenced text', ...plain });
  assert.deepEqual(parse('{"reply":"a {tricky} \\"one\\"","interest":null'), { reply: 'a {tricky} "one"', ...plain });
  assert.deepEqual(parse('{"reply":"**Bold** move","interest":"yes","needsHuman":"no"}'),
    { reply: 'Bold move', ...plain });
  for (const useless of ['', '  ', '<think>never finished', '{"reply":""}', '{"reply": "cut off in the mid',
    '{"answer":"x"}',
    '[1,2]', '{"reply": 5}', '```json\n{"reply": \n```']) {
    assert.equal(parse(useless), null, useless);
  }
  assert.deepEqual(parse('{"reply":"x","interest":{"offeringKey":"yacht","summary":7}}')?.interest,
    { offeringKey: null, summary: '' });
  const long = parse(JSON.stringify({ reply: '😀 word '.repeat(500) }));
  assert.ok(long && [...long.reply].length <= 1200 && long.reply.isWellFormed());
  assert.equal(clipText('One sentence here. Another one that is cut', 25), 'One sentence here.');
});

test('the prompt holds the facts and the rules', () => {
  const hits = Array.from({ length: 6 }, (_, i) => ({ question: `Q${i}`, answer: `A${i}` }));
  const prompt = buildSystemPrompt(config, hits);
  for (const part of ['Test Shop', '9-5', 'key "table"', 'from €100',
    '2 weeks', 'not published', 'A3', '80 words', '"needsHuman"']) {
    assert.ok(prompt.includes(part), part);
  }
  assert.ok(!prompt.includes('A4'), 'only the four best articles');
  assert.ok(!prompt.includes('Address'), 'unknown facts are left out');
});

test('sends one well-formed request', async () => {
  /** @type {{ url: string, init: any }[]} */
  const calls = [];
  const { ask, service } = setup((url, init) => {
    calls.push({ url, init });
    return completion('{"reply":"Hi!","interest":null,"needsHuman":false}');
  });
  const history = [
    { direction: 'out', sender: 'bot', body: 'greeting' },
    ...Array.from({ length: 12 }, (_, i) => ({ direction: i % 2 ? 'out' : 'in', sender: 'x', body: `m${i}` })),
    { direction: 'out', sender: 'system', body: 'internal note' },
  ];
  assert.deepEqual(await ask('last', history), { reply: 'Hi!', interest: null, needsHuman: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://ai.test/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-secret');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'm1');
  assert.equal(body.temperature, 0.3);
  assert.equal(body.max_tokens, 400);
  const [system, ...rest] = body.messages;
  assert.equal(system.role, 'system');
  assert.deepEqual(rest.map((/** @type {any} */ m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user',
    'assistant', 'user', 'assistant', 'user']);
  assert.equal(rest.at(-1).content, 'last');
  assert.ok(!calls[0].init.body.includes('internal note'));
  assert.equal(service.status().lastError, null);
});

test('every failure gives null and a reason', async () => {
  /** @type {[string, (url: string, init: any) => any, RegExp][]} */
  const cases = [
    ['refused', () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); },
      /ECONNREFUSED/],
    ['401', () => new Response('{"error":{"message":"bad key"}}', { status: 401 }),
      /401 \(check the API key\): bad key/],
    ['500 html', () => new Response('<h1>oops</h1>', { status: 500 }), /status 500$/],
    ['html', () => new Response('<h1>hello</h1>'), /did not answer with JSON/],
    ['no choices', () => new Response('{}'), /empty or unreadable/],
    ['null content', () => completion(null), /empty or unreadable/],
    ['huge', () => new Response('x'.repeat(600 * 1024)), /too large/],
    ['hanging and deaf to the signal', () => new Promise(() => {}), /did not answer within/],
    ['hanging body', () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) })),
      /within/],
  ];
  for (const [name, fetch, reason] of cases) {
    const { ask, service, logs } = setup(fetch, { timeoutMs: 40 });
    assert.equal(await ask(), null, name);
    assert.match(service.status().lastError ?? '', reason, name);
    assert.equal(service.status().consecutiveFailures, 1);
    assert.ok(!JSON.stringify(logs).includes('sk-secret'));
  }
});

test('the request is aborted at the time limit', async () => {
  /** @type {AbortSignal | undefined} */
  let signal;
  const { ask } = setup((_, init) => {
    signal = init.signal;
    return new Promise(() => {});
  }, { timeoutMs: 20 });
  await ask();
  assert.equal(signal?.aborted, true);
});

test('list content and a missing key work', async () => {
  const { ask, ai } = setup((_, init) => {
    assert.equal(init.headers.Authorization, undefined);
    return completion([{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }]);
  }, { apiKey: '' });
  ai.baseUrl = 'http://ai.test/v1/chat/completions';
  assert.equal((await ask())?.reply, 'Hello');
});

test('three failures pause the model for a minute', async () => {
  let calls = 0;
  let broken = true;
  const { ask, service, clock } = setup(() => {
    calls++;
    return broken ? new Response('', { status: 503 }) : completion('fine');
  });
  for (let i = 0; i < 5; i++) assert.equal(await ask(), null);
  assert.equal(calls, 3, 'the last two were not even sent');
  assert.equal(service.available(), false);
  assert.equal(service.status().pausedUntil, clock.now() + 60_000);
  clock.advance(60_000);
  assert.equal(await ask(), null);
  assert.equal(await ask(), null);
  assert.equal(calls, 4, 'one more failure pauses again at once');
  clock.advance(60_000);
  broken = false;
  assert.equal((await ask())?.reply, 'fine');
  assert.equal(service.status().consecutiveFailures, 0);
  broken = true;
  for (let i = 0; i < 3; i++) await ask();
  service.reset();
  assert.equal(service.available(), true, 'new settings deserve a new try');
});

test('closing cancels a running call and is not a failure', async () => {
  const { ask, service } = setup(() => new Promise(() => {}));
  const pending = ask();
  service.close();
  assert.equal(await pending, null);
  assert.equal(service.status().consecutiveFailures, 0);
  assert.equal(await ask(), null);
});
