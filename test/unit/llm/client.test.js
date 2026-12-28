// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatCompletion, parseRetryAfter, endpointUrl, toLlmError } from '../../../src/llm/client.js';
import {
  CancelledError,
  LlmAuthError,
  LlmBadRequestError,
  LlmContextError,
  LlmEmptyResponseError,
  LlmNetworkError,
  LlmQuotaError,
  LlmRateLimitError,
  LlmServerError,
  LlmTimeoutError,
} from '../../../src/core/errors.js';
import { startFakeLlmServer } from '../../helpers/fake-llm-server.js';

/** @typedef {import('../../../src/types.js').ProviderConfig} ProviderConfig */

/** @param {string} baseUrl @param {Partial<ProviderConfig>} [over] @returns {ProviderConfig} */
function provider(baseUrl, over = {}) {
  return { id: 'freellmapi', kind: 'freellmapi', label: 'FreeLLMAPI', baseUrl, secretName: 'k', options: { auth: 'bearer' }, enabled: true, ...over };
}
const REQ = { model: 'auto:smart', messages: [{ role: /** @type {const} */ ('user'), content: 'hi' }] };

test('streaming: aggregates deltas, reads usage and X-Routed-Via, sends auth and hint headers', async (t) => {
  const server = await startFakeLlmServer(() => ({ text: 'Hello <think>secret</think>world, this is a test.', keepAlive: true, routedVia: 'groq/llama%2D3' }));
  t.after(() => server.close());
  const res = await chatCompletion(provider(server.baseUrl), 'freellmapi-key', { ...REQ, taskType: 'code', sessionId: 'run_1-code', temperature: 0.1, maxTokens: 50 });
  assert.equal(res.text, 'Hello world, this is a test.');
  assert.equal(res.finishReason, 'stop');
  assert.deepEqual(res.usage, { promptTokens: 11, completionTokens: 7, totalTokens: 18, estimated: false });
  assert.equal(res.routedVia, 'groq/llama-3');
  const sent = server.requests[0];
  assert.equal(sent.url, '/v1/chat/completions');
  assert.equal(sent.headers.authorization, 'Bearer freellmapi-key');
  assert.equal(sent.headers['x-freellm-task-type'], 'code');
  assert.equal(sent.headers['x-session-id'], 'run_1-code');
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.temperature, 0.1);
  assert.equal(sent.body.max_tokens, 50);
  assert.equal('response_format' in sent.body, false);
});

test('non-streaming provider: parses the JSON document; temperature omitted when undefined', async (t) => {
  const server = await startFakeLlmServer(() => ({ text: 'plain answer', finishReason: 'length' }));
  t.after(() => server.close());
  const res = await chatCompletion(provider(server.baseUrl, { options: { auth: 'bearer', stream: false } }), 'k', REQ);
  assert.equal(res.text, 'plain answer');
  assert.equal(res.finishReason, 'length');
  assert.equal('temperature' in server.requests[0].body, false);
  assert.equal(server.requests[0].body.stream, false);
});

test('url-token auth uses the /t/<token>/ path and no Authorization header', async (t) => {
  const server = await startFakeLlmServer(() => ({ text: 'ok' }));
  t.after(() => server.close());
  const p = provider(server.baseUrl, { options: { auth: 'url-token' } });
  assert.equal(endpointUrl(p, 'tok/1'), `${server.baseUrl}/t/tok%2F1/chat/completions`);
  await chatCompletion(p, 'tok1', REQ);
  assert.equal(server.requests[0].url, '/v1/t/tok1/chat/completions');
  assert.equal(server.requests[0].headers.authorization, undefined);
});

test('error mapping: 401, 429 with Retry-After, quota, context, bad request, 5xx', async (t) => {
  /** @type {import('../../helpers/fake-llm-server.js').FakeReply} */
  let reply = { text: 'x' };
  const server = await startFakeLlmServer(() => reply);
  t.after(() => server.close());
  const p = provider(server.baseUrl);
  /** @param {import('../../helpers/fake-llm-server.js').FakeReply} r */
  const run = (r) => {
    reply = r;
    return chatCompletion(p, 'k', REQ);
  };

  await assert.rejects(run({ status: 401, json: { error: { message: 'bad key', type: 'authentication_error' } } }), LlmAuthError);

  await assert.rejects(run({ status: 429, headers: { 'Retry-After': '7' }, json: { error: { message: 'slow down', code: 'rate_limit_exceeded' } } }), (err) => {
    assert.ok(err instanceof LlmRateLimitError);
    assert.equal(err.retryAfterMs, 7000);
    return true;
  });

  await assert.rejects(run({ status: 429, json: { error: { message: 'monthly budget spent', code: 'quota_exceeded' } } }), (err) => {
    assert.ok(err instanceof LlmQuotaError);
    assert.ok((err.retryAfterMs ?? 0) >= 3600_000);
    return true;
  });

  await assert.rejects(run({ status: 400, json: { error: { message: 'too many tokens', code: 'request_token_budget' } } }), LlmContextError);
  await assert.rejects(run({ status: 413, json: { error: { message: 'prompt too big' } } }), LlmContextError);
  await assert.rejects(run({ status: 404, json: { error: { message: 'Model not found: zzz', code: 'model_not_found' } } }), LlmServerError,
    'a proxy that chooses among many models asks another one next time');
  await assert.rejects(run({ status: 502, json: { error: { message: 'all providers failed' } } }), LlmServerError);
  await assert.rejects(run({ status: 503, headers: { 'Retry-After': '30' }, json: { error: { message: 'unavailable' } } }), (err) => {
    assert.ok(err instanceof LlmServerError);
    assert.equal(err.retryAfterMs, 30000);
    return true;
  });
  // HTML error page instead of JSON
  await assert.rejects(run({ status: 500, json: 'oops' }), LlmServerError);
});

test('stream failures: in-stream error frame, cut-off stream, empty answer', async (t) => {
  /** @type {import('../../helpers/fake-llm-server.js').FakeReply} */
  let reply = { text: 'x' };
  const server = await startFakeLlmServer(() => reply);
  t.after(() => server.close());
  const p = provider(server.baseUrl);

  reply = { text: 'partial answer here', streamError: { message: 'pool exhausted', type: 'rate_limit_error', code: 'rate_limit_exceeded' } };
  await assert.rejects(chatCompletion(p, 'k', REQ), (err) => {
    assert.ok(err instanceof LlmRateLimitError);
    assert.equal(err.details.inStream, true);
    return true;
  });

  reply = { text: 'partial answer here', streamError: { message: 'upstream died', type: 'stream_error' } };
  await assert.rejects(chatCompletion(p, 'k', REQ), LlmServerError);

  reply = { text: 'this never finishes', noDone: true };
  await assert.rejects(chatCompletion(p, 'k', REQ), LlmServerError);

  reply = { chunks: ['<think>only thoughts</think>'] };
  await assert.rejects(chatCompletion(p, 'k', REQ), LlmEmptyResponseError);
});

test('timeouts, dropped connections, refused connections and cancellation', async (t) => {
  /** @type {import('../../helpers/fake-llm-server.js').FakeReply} */
  let reply = { text: 'x' };
  const server = await startFakeLlmServer(() => reply);
  t.after(() => server.close());
  const p = provider(server.baseUrl);

  reply = { text: 'first then a long silence', stallMs: 400 };
  await assert.rejects(chatCompletion(p, 'k', REQ, { idleTimeoutMs: 80 }), LlmTimeoutError);

  reply = { json: { ok: true }, stallMs: 400 };
  await assert.rejects(chatCompletion(p, 'k', REQ, { headersTimeoutMs: 80 }), LlmTimeoutError);
  // The provider can carry this limit. It counts for streamed answers only: others send nothing before they are complete.
  const quick = provider(server.baseUrl, { options: { auth: 'bearer', headersTimeoutMs: 80 } });
  await assert.rejects(chatCompletion(quick, 'k', REQ), /no response within/);
  reply = { text: 'complete, after a while', stallMs: 200 };
  const whole = provider(server.baseUrl, { options: { auth: 'bearer', headersTimeoutMs: 80, stream: false } });
  assert.equal((await chatCompletion(whole, 'k', REQ)).text, 'complete, after a while');

  reply = { destroy: true };
  await assert.rejects(chatCompletion(p, 'k', REQ), LlmNetworkError);

  reply = { text: 'slow', stallMs: 400 };
  const controller = new AbortController();
  const pending = chatCompletion(p, 'k', { ...REQ, signal: controller.signal });
  setTimeout(() => controller.abort(), 40);
  await assert.rejects(pending, CancelledError);

  await assert.rejects(chatCompletion(provider('http://127.0.0.1:9/v1'), 'k', REQ), (err) => {
    assert.ok(err instanceof LlmNetworkError);
    assert.match(err.message, /FreeLLMAPI running/);
    return true;
  });
});

test('Google-style errors: array wrapper, daily quota wording and "retry in" prose', async (t) => {
  /** @type {import('../../helpers/fake-llm-server.js').FakeReply} */
  let reply = { text: 'x' };
  const server = await startFakeLlmServer(() => reply);
  t.after(() => server.close());
  const p = provider(server.baseUrl);
  reply = { status: 429, json: [{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Generate content requests per day limit exceeded on Free Tier.\nPlease retry in 1h38m44.5s.' } }] };
  await assert.rejects(chatCompletion(p, 'k', REQ), (err) => {
    assert.ok(err instanceof LlmQuotaError);
    assert.equal(err.retryAfterMs, (3600 + 38 * 60 + 44.5) * 1000);
    assert.match(err.message, /per day limit/);
    return true;
  });
  reply = { status: 429, json: [{ error: { code: 429, message: 'Rate limit reached.', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34s' }] } }] };
  await assert.rejects(chatCompletion(p, 'k', REQ), (err) => {
    assert.ok(err instanceof LlmRateLimitError);
    assert.equal(err.retryAfterMs, 34000);
    return true;
  });
  reply = { status: 503, json: [{ error: { code: 503, status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand.' } }] };
  await assert.rejects(chatCompletion(p, 'k', REQ), (err) => {
    assert.ok(err instanceof LlmServerError);
    assert.match(err.message, /high demand/);
    return true;
  });
});

test('blank lines before the answer are taken off the text but reported, with and without streaming', async (t) => {
  /** @type {import('../../helpers/fake-llm-server.js').FakeReply} */
  let reply = { text: '\n\n## Next heading\nmore' };
  const server = await startFakeLlmServer(() => reply);
  t.after(() => server.close());
  const p = provider(server.baseUrl);
  for (const stream of [true, false]) {
    reply = { text: '\n\n## Next heading\nmore' };
    const plain = await chatCompletion(p, 'k', { ...REQ, stream });
    assert.deepEqual([plain.text, plain.leading], ['## Next heading\nmore', '\n\n'], `stream ${stream}`);
    reply = { text: '<think>hm\n</think>\n \nAnswer' };
    const thought = await chatCompletion(p, 'k', { ...REQ, stream });
    assert.deepEqual([thought.text, thought.leading], ['Answer', '\n \n'], `stream ${stream}, after a think block`);
    reply = { text: 'No break' };
    assert.equal((await chatCompletion(p, 'k', { ...REQ, stream })).leading, '');
  }
});

test('parseRetryAfter accepts seconds and HTTP dates', () => {
  assert.equal(parseRetryAfter('12'), 12000);
  assert.equal(parseRetryAfter(''), undefined);
  assert.equal(parseRetryAfter('garbage'), undefined);
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(parseRetryAfter('Thu, 01 Jan 2026 00:01:00 GMT', now), 60000);
});

/** What Google's free tier really answers. @param {{ quotaId?: string, limit?: number, delay?: string }} [o] */
function googleQuota({ quotaId = 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', limit = 20, delay = '21.36s' } = {}) {
  return [{ error: {
    code: 429, status: 'RESOURCE_EXHAUSTED',
    message: 'You exceeded your current quota, please check your plan and billing details.\n* Quota exceeded for metric: '
      + `generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${limit}, model: gemini-3.6-flash\nPlease retry in ${delay}.`,
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId, quotaValue: String(limit) }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '21s' },
    ],
  } }];
}

test('a used-up daily allowance is recognised in the details, and "retry in 21s" is not believed for it', () => {
  const ctx = { providerLabel: 'Google', now: 0 };
  const judge = (/** @type {any} */ body, headers = {}) => {
    const err = toLlmError(429, body, headers, ctx);
    return [err instanceof LlmQuotaError, err.details.allowance, (err.retryAfterMs ?? 0) / 60_000];
  };
  assert.deepEqual(judge(googleQuota()), [true, 'used_up', 60]);
  assert.deepEqual(judge(googleQuota({ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', limit: 0 })), [true, 'none', 60]);
  assert.deepEqual(judge(googleQuota(), { 'retry-after': '18000' }), [true, 'used_up', 300], 'an hour or more is believed');
  assert.deepEqual(judge({ error: { message: 'Rate limit exceeded: free-models-per-day' } }), [true, 'used_up', 180], 'nothing stated');

  // The other side: a limit per minute is over after the stated time.
  const minute = toLlmError(429, googleQuota({ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }), {}, ctx);
  assert.ok(minute instanceof LlmRateLimitError);
  assert.equal(minute.retryAfterMs, 21_000);
  const both = { error: { message: 'Limits: 30 requests per minute, 1000 requests per day. Please try again in 2s.' } };
  assert.ok(toLlmError(429, both, {}, ctx) instanceof LlmRateLimitError, 'it does not say which limit was reached');
});
