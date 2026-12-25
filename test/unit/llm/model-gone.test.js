// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { LlmAuthError, LlmBadRequestError, LlmModelGoneError } from '../../../src/core/errors.js';
import { toLlmError } from '../../../src/llm/client.js';
import { isModelGone } from '../../../src/llm/model-gone.js';

/** What providers say about a model they do not offer. @type {Array<[number, string]>} */
const GONE = [
  [404, 'This model models/gemini-2.5-pro is no longer available to new users. Please update your code to use a newer model'],
  [404, 'models/foo is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.'],
  [404, 'The model `x-1` does not exist or you do not have access to it.'],
  [400, 'The model `mixtral-8x7b-32768` has been decommissioned and is no longer supported. Please refer to https://console.groq.com/docs/deprecations'],
  [404, 'model "x" not found, try pulling it first'],
  [404, 'model \'llama3:8b\' not found'],
  [404, '{"detail":"The model \\"x\\" does not exist."}'],
  [400, 'Invalid model: mistral-foo'],
  [404, 'No endpoints found for meta-llama/llama-3:free.'],
  [403, 'You do not have access to model gpt-5'],
  [403, 'Project `p` does not have access to model `gpt-5`'],
  [400, "The requested model 'x/y' is not supported by any provider you have enabled."],
  [400, 'Unknown model: foo'],
  [400, 'Model foo has been deprecated'],
  [400, 'Model foo was retired on 2025-01-01'],
  [404, 'Model not found: zzz'],
  [404, 'Unable to access model x/y. Please visit https://api.together.ai/models'],
  [400, 'model foo-bar not found'],
  [410, 'The model x has been removed'],
  [400, 'This model is not supported.'],
  [403, 'Access to model x is denied for your organization.'],
  [404, 'Model x is not available for your account'],
  [400, 'gemini-pro is not a valid model ID'],
];

/** Other problems: the model must not be taken off the list for a day. @type {Array<[number, string]>} */
const OTHER = [
  [404, 'Cannot POST /model-gateway/v1/chat/completions'],
  [404, 'Not Found'],
  [404, '<html>404 page not found</html>'],
  [404, 'HTTP 404'],
  [404, 'The requested URL /v1/models/chat was not found on this server'],
  [404, 'No such endpoint. Did you mean /v1/models?'],
  [400, "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."],
  [400, "Unsupported value: 'temperature' does not support 0.1 with this model."],
  [400, 'Function calling is not supported by model llama'],
  [400, 'This model does not support tools'],
  [400, 'The model llama is not supported with response_format json_object'],
  [400, 'No models loaded. Please load a model in the developer page'],
  [400, 'Failed to load model "x". Error: out of memory'],
  [400, "This model's maximum context length is 8192 tokens"],
  [503, 'The model x is not available'],
  [429, 'model x is no longer available'],
  [403, 'Invalid API key'],
  [400, 'Developer instruction is not enabled for models/gemma-3'],
  [404, 'Model x is currently not available'],
  [400, 'The model is temporarily unavailable'],
  [400, 'model x not loaded'],
  [400, 'messages: roles must alternate'],
  [400, 'Invalid model parameters: temperature'],
  [400, 'image input is not supported by this model'],
  [400, 'model: field required'],
  [404, 'The path /openai/models was not found'],
  [400, 'Model gemma does not support system messages'],
  [403, 'Your key cannot be used from this address'],
  [404, 'File model.json not found'],
  [404, '404 not found /models/chat/completions does not exist'],
];

const ctx = { providerLabel: 'P', now: 0 };

test('a model that the provider does not offer is recognised, in the words of many providers', () => {
  for (const [status, text] of GONE) {
    assert.equal(isModelGone(status, '', text), true, text);
    const err = toLlmError(status, { error: { message: text } }, {}, ctx);
    assert.ok(err instanceof LlmModelGoneError, text);
    assert.deepEqual([err.code, err.retryable, err.status, err.message], ['E_LLM_MODEL_GONE', true, status, `P: ${text}`]);
  }
  assert.equal(toLlmError(404, { error: { message: 'x', code: 'model_not_found' } }, {}, ctx).code, 'E_LLM_MODEL_GONE');
  assert.equal(toLlmError(502, { error: { message: 'x', code: 'model_not_found' } }, {}, ctx).code, 'E_LLM_MODEL_GONE');
  // Google wraps its errors, others send their own form of JSON.
  const google = [{ error: { code: 404, message: GONE[0][1], status: 'NOT_FOUND' } }];
  assert.equal(toLlmError(404, google, {}, ctx).code, 'E_LLM_MODEL_GONE');
  const detail = { detail: 'The model "x" does not exist.' };
  assert.equal(toLlmError(404, detail, {}, { ...ctx, bodyText: JSON.stringify(detail) }).code, 'E_LLM_MODEL_GONE');
});

test('temporary problems, unsupported parameters and wrong addresses are not taken for a missing model', () => {
  for (const [status, text] of OTHER) {
    assert.equal(isModelGone(status, '', text), false, text);
    assert.notEqual(toLlmError(status, { error: { message: text } }, {}, ctx).code, 'E_LLM_MODEL_GONE', text);
  }
  const page = { ...ctx, bodyText: 'Cannot POST /model/chat/completions' };
  assert.ok(toLlmError(404, null, {}, page) instanceof LlmBadRequestError);
  assert.ok(toLlmError(404, null, {}, ctx) instanceof LlmBadRequestError, 'a 404 without any text');
  assert.ok(toLlmError(403, { error: { message: 'Invalid API key' } }, {}, ctx) instanceof LlmAuthError);
});

test('recognising a missing model is quick on hostile text', () => {
  for (const unit of ['model ', 'model is ', 'model:', ' ', 'model x ', 'models/', 'access to the ']) {
    const text = `model${unit.repeat(200_000 / unit.length)}`;
    const started = performance.now();
    isModelGone(404, '', text);
    assert.ok(performance.now() - started < 500, unit);
  }
});
