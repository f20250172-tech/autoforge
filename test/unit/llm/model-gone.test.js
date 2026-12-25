// @ts-check
/** What an answer says about a model. "Gone" costs it a day, so everything else must be told apart from it. */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  LlmAuthError, LlmBadRequestError, LlmModelGoneError, LlmQuotaError, LlmServerError,
} from '../../../src/core/errors.js';
import { chatCompletion, toLlmError } from '../../../src/llm/client.js';
import { homeOf, isLocalProvider, judgeModelAnswer } from '../../../src/llm/model-gone.js';

/** What remote providers say about a model they do not offer. @type {Array<[number, string]>} */
const GONE = [
  [404, 'This model models/gemini-2.5-pro is no longer available to new users. Please update your code to use a newer model'],
  [404, 'models/foo is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.'],
  [404, 'The model `x-1` does not exist or you do not have access to it.'],
  [400, 'The model `mixtral-8x7b-32768` has been decommissioned and is no longer supported. Please refer to https://console.groq.com/docs/deprecations'],
  [404, 'model \'llama3:8b\' not found'],
  [404, '{"detail":"The model \\"x\\" does not exist."}'],
  [404, 'No endpoints found for meta-llama/llama-3:free.'],
  [404, 'The free model has been deprecated. To continue using this model, please migrate to the paid slug: x/y'],
  [400, 'Model foo has been deprecated'],
  [400, 'Model foo was retired on 2025-01-01'],
  [400, 'The model foo was shut down'],
  [400, 'The model foo is no longer available'],
  [404, 'Model not found: zzz'],
  [404, 'Unable to access model x/y. Please visit https://api.together.ai/models'],
  [410, 'The model x has been removed'],
];

/** The account may not use the model as things are, and its owner can change that. @type {Array<[number, string]>} */
const CLOSED = [
  [403, 'You do not have access to model gpt-5'],
  [403, 'Project `p` does not have access to model `gpt-5`'],
  [403, 'Access to model x is denied for your organization.'],
  [400, "The requested model 'x/y' is not supported by any provider you have enabled."],
  [404, 'Your organization must be verified to use the model `gpt-5`. If you just verified, it can take up to 15 minutes for access to propagate.'],
  [404, 'No endpoints found matching your data policy (Free model publication).'],
  [403, 'This model is not available on the free plan. Upgrade.'],
  [404, 'The model x is not available: it requires a payment method'],
  [403, 'This model is not available in your region.'],
  [402, 'Insufficient credits'],
  [401, 'Model x needs a payment method'],
  [404, 'This model is unavailable for free. The paid version is available now - use this slug instead: deepseek/deepseek-chat-v3.1'],
  [404, 'The free period for this model has ended. To continue using this model, please migrate to the paid slug: x/y'],
  [400, 'Unable to access non-serverless model x/y. Please visit https://api.together.ai/models/x/y to create and start a new dedicated endpoint.'],
];

/** Not at the moment. @type {Array<[number, string]>} */
const LATER = [
  [404, 'The model is not available during maintenance. Please check back at 14:00.'],
  [404, 'Model x is currently not available due to maintenance'],
  [404, 'Model x is currently not available'],
  [400, 'The model is temporarily unavailable'],
  [400, 'model x not loaded'],
];

/** The request, the key or the address is wrong. @type {Array<[number, string]>} */
const OTHER = [
  [404, 'Cannot POST /model-gateway/v1/chat/completions'],
  [404, 'Not Found'],
  [404, '<html>404 page not found</html>'],
  [404, 'HTTP 404'],
  [404, 'The requested URL /v1/models/chat was not found on this server'],
  [404, 'No such endpoint. Did you mean /v1/models?'],
  [404, 'No endpoints found for deepseek/deepseek-r1:free that support the requested parameters'],
  [404, 'No endpoints found that support tool use. To learn more visit docs'],
  [400, 'Invalid model: mistral-foo'],
  [400, 'Unknown model: foo'],
  [400, 'gemini-pro is not a valid model ID'],
  [400, 'This model is not supported.'],
  [400, "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."],
  [400, 'The parameter top_p is no longer supported by this model'],
  [400, 'Function calling is not supported by model llama'],
  [400, 'This model does not support tools'],
  [400, 'The model llama is not supported with response_format json_object'],
  [400, 'No models loaded. Please load a model in the developer page'],
  [400, 'Failed to load model "x". Error: out of memory'],
  [400, "This model's maximum context length is 8192 tokens"],
  [401, 'Invalid API key. Check your billing page.'],
  [403, 'Invalid API key'],
  [400, 'Developer instruction is not enabled for models/gemma-3'],
  [400, 'messages: roles must alternate'],
  [400, 'Invalid model parameters: temperature'],
  [400, 'image input is not supported by this model'],
  [400, 'model: field required'],
  [400, 'The parameter seed is unavailable for this request'],
  [404, 'The path /openai/models was not found'],
  [400, 'Model gemma does not support system messages'],
  [403, 'Your key cannot be used from this address'],
  [404, 'File model.json not found'],
  [404, '404 not found /models/chat/completions does not exist'],
  [503, 'The model x is not available'],
  [429, 'model x is no longer available'],
  [502, 'All providers failed. Last error: the model has been decommissioned'],
];

const ctx = { providerLabel: 'P', now: 0 };

test('a model that a remote provider has retired is recognised, in the words of many providers', () => {
  for (const [status, text] of GONE) {
    assert.equal(judgeModelAnswer(status, '', text), 'gone', text);
    const err = toLlmError(status, { error: { message: text } }, {}, ctx);
    assert.ok(err instanceof LlmModelGoneError, text);
    assert.deepEqual([err.code, err.retryable, err.status, err.message], ['E_LLM_MODEL_GONE', true, status, `P: ${text}`]);
  }
  assert.equal(toLlmError(404, { error: { message: 'x', code: 'model_not_found' } }, {}, ctx).code, 'E_LLM_MODEL_GONE');
  // Google wraps its errors, others send their own form of JSON.
  const google = [{ error: { code: 404, message: GONE[0][1], status: 'NOT_FOUND' } }];
  assert.equal(toLlmError(404, google, {}, ctx).code, 'E_LLM_MODEL_GONE');
  const detail = { detail: 'The model "x" does not exist.' };
  assert.equal(toLlmError(404, detail, {}, { ...ctx, bodyText: JSON.stringify(detail) }).code, 'E_LLM_MODEL_GONE');
});

test('what the owner of the account can change, and what passes, is shown as what it is and never as a retired model', () => {
  for (const [status, text] of CLOSED) {
    const err = toLlmError(status, { error: { message: text, code: 'model_not_found' } }, {}, ctx);
    assert.ok(err instanceof LlmQuotaError, text);
    assert.deepEqual([err.message, err.retryAfterMs], [`P: ${text}`, 3600_000], 'asked again after an hour, in the words of the provider');
  }
  assert.equal(judgeModelAnswer(400, 'model_not_available', 'Please start an endpoint'), 'closed');
  for (const [status, text] of LATER) assert.ok(toLlmError(status, { error: { message: text } }, {}, ctx) instanceof LlmServerError, text);
});

test('unsupported parameters, wrong names, keys and addresses are not taken for a retired model', () => {
  for (const [status, text] of OTHER) {
    assert.equal(judgeModelAnswer(status, '', text), null, text);
    assert.notEqual(toLlmError(status, { error: { message: text } }, {}, ctx).code, 'E_LLM_MODEL_GONE', text);
  }
  assert.ok(toLlmError(502, { error: { message: 'x', code: 'model_not_found' } }, {}, ctx) instanceof LlmServerError);
  const page = { ...ctx, bodyText: 'Cannot POST /model/chat/completions' };
  assert.ok(toLlmError(404, null, {}, page) instanceof LlmBadRequestError);
  assert.ok(toLlmError(404, null, {}, ctx) instanceof LlmBadRequestError, 'a 404 without any text');
  assert.ok(toLlmError(403, { error: { message: 'Invalid API key' } }, {}, ctx) instanceof LlmAuthError);
  assert.ok(toLlmError(401, { error: { message: 'No auth credentials found' } }, {}, ctx) instanceof LlmAuthError);
});

test('a routing name such as "auto" is never retired, and a model of a local server is not installed', () => {
  for (const [status, text] of [...GONE, ...CLOSED.filter(([s]) => s !== 401)]) {
    assert.equal(judgeModelAnswer(status, '', text, 'routed'), 'later', text);
    assert.notEqual(judgeModelAnswer(status, '', text, 'local'), 'gone', text);
  }
  assert.equal(judgeModelAnswer(404, '', 'model "x" not found, try pulling it first', 'local'), 'missing');
  const remote = { kind: /** @type {const} */ ('openai'), baseUrl: 'https://api.example.com/v1' };
  for (const name of ['auto', 'auto:smart', 'auto:fast', 'openrouter/auto']) assert.equal(homeOf(remote, name), 'routed', name);
  for (const name of ['autocoder', 'x/auto-7b', 'gpt-5']) assert.equal(homeOf(remote, name), 'remote', name);
  assert.equal(homeOf({ ...remote, kind: 'freellmapi' }, 'gemini-2.5-pro'), 'routed');
  assert.equal(homeOf({ ...remote, kind: 'ollama' }, 'qwen3:32b'), 'local');
  for (const [host, isLocal] of /** @type {Array<[string, boolean]>} */ ([
    ['localhost', true], ['127.0.0.1', true], ['[::1]', true], ['192.168.1.20', true], ['10.0.0.5', true], ['ollama', true],
    ['gpu.local', true], ['host.docker.internal', true], ['0.0.0.0', true],
    ['api.groq.com', false], ['8.8.8.8', false], ['localhost.example', false], ['local.example.com', false],
  ])) assert.equal(isLocalProvider({ kind: 'openai', baseUrl: `http://${host}:1234/v1` }), isLocal, host);
});

test('a local server that lacks a model is asked again after a minute, and the message says how to install it', async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":{"message":"model \\"qwen3:32b\\" not found, try pulling it first"}}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/v1`;
  for (const [kind, advice] of /** @type {const} */ ([['ollama', /ollama pull qwen3:32b$/], ['openai', /not installed on this server/]])) {
    const provider = { id: 'x', kind, label: 'Mine', baseUrl, secretName: null, options: {}, enabled: true };
    await assert.rejects(chatCompletion(provider, undefined, { model: 'qwen3:32b', messages: [] }), (err) => {
      assert.ok(err instanceof LlmServerError);
      assert.deepEqual([err.retryAfterMs, err.details.modelMissing], [60_000, true]);
      assert.match(err.message, advice);
      return true;
    });
  }
});

test('judging an answer is quick on hostile text', () => {
  for (const unit of ['model ', 'model is ', 'model:', ' ', 'model x ', 'models/', 'access to the ', 'account ', 'support the ', 'provider you ', 'free period ', 'unable to access ']) {
    const text = `model${unit.repeat(200_000 / unit.length)}`;
    const started = performance.now();
    for (const status of [400, 401, 404]) judgeModelAnswer(status, '', text);
    assert.ok(performance.now() - started < 500, unit);
  }
});

test('a 403 with a web page, or about flagged input, is about that one request; one about the key or the account is not', () => {
  const page = '\uFEFF<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>';
  /** @type {Array<[any, string?]>} */
  const refused = [
    [null, page],
    [{ error: { message: 'openai/gpt-4o-mini requires moderation on OpenAI. Your input was flagged for "violence/graphic". No credits were charged.', code: 403 } }],
    [{ error: { message: 'Provider returned error', code: 403, metadata: { reasons: ['violence'], flagged_input: 'kill the child process' } } }],
    [{ error: { message: 'The request was rejected by our safety system.' } }],
    [{ error: { message: 'The user prompt was flagged.' } }],
  ];
  for (const [body, bodyText] of refused) {
    const err = toLlmError(403, body, {}, { ...ctx, bodyText });
    assert.ok(err instanceof LlmBadRequestError, JSON.stringify(body));
    assert.match(err.message, /the provider refused this one request; that says nothing about the key/);
  }
  for (const text of ['Forbidden', 'Invalid API key', 'Your account has been suspended for violating our safety policies.', 'This API key was flagged.']) {
    assert.ok(toLlmError(403, { error: { message: text } }, {}, ctx) instanceof LlmAuthError, text);
  }
  assert.ok(toLlmError(401, null, {}, { ...ctx, bodyText: page }) instanceof LlmAuthError);
});
