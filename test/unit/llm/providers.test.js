// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  createProviderStore, defaultRoutesFor, getPreset, normalizeBaseUrl, PROVIDER_PRESETS, suggestModels,
} from '../../../src/llm/providers.js';
import { ValidationError } from '../../../src/core/errors.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

const GEMINI = [
  'gemini-2.5-flash-preview-tts', 'gemma-4-31b-it', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest', 'gemini-2.5-pro',
  'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-computer-use-preview-10-2025', 'gemini-embedding-001',
  'gemini-3.8-live', 'lyria-4', 'gemini-omni-flash-preview', 'gemini-robotics-er-2-preview', 'gemini-transcribe-1', 'nano-banana-pro-preview', 'aqa',
];

test('suggestModels skips non-chat models and does not mistake "gemini" for "mini"', () => {
  const smart = suggestModels(GEMINI, 'smart');
  const fast = suggestModels(GEMINI, 'fast');
  for (const bad of ['gemini-2.5-flash-preview-tts', 'gemini-2.5-computer-use-preview-10-2025', 'gemini-embedding-001', 'gemini-3.8-live', 'lyria-4', 'gemini-omni-flash-preview', 'gemini-robotics-er-2-preview', 'gemini-transcribe-1', 'nano-banana-pro-preview', 'aqa']) {
    assert.ok(!smart.includes(bad) && !fast.includes(bad), `${bad} is not a chat model`);
  }
  assert.equal(smart[0], 'gemini-pro-latest');
  assert.equal(fast[0], 'gemini-flash-lite-latest');
  assert.ok(smart.indexOf('gemini-3.8-flash') < smart.indexOf('gemini-3.5-flash-lite'), 'light models rank last for hard work');
  assert.ok(fast.indexOf('gemini-3.5-flash-lite') < fast.indexOf('gemini-pro-latest'));
});

test('hosted services get a limit for the beginning of an answer, models on this computer do not', () => {
  const limitOf = new Map(PROVIDER_PRESETS.map(({ id, options }) => [id, options.headersTimeoutMs]));
  for (const id of ['gemini', 'groq', 'cerebras', 'openrouter', 'mistral', 'nvidia']) assert.equal(limitOf.get(id), 120_000, id);
  // They load the model first; FreeLLMAPI asks several services before it answers; "custom" may be either.
  for (const id of ['ollama', 'lmstudio', 'freellmapi', 'custom']) assert.equal(limitOf.get(id), undefined, id);
});

test('a provider that was added before the limit existed gets it too, but not one that asks another address', (t) => {
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => db.close());
  const secrets = createSecretStore(db, path.join(useTempDir(t), 'key'), clock);
  const providers = createProviderStore({ db, secrets, clock });
  const preset = /** @type {NonNullable<ReturnType<typeof getPreset>>} */ (getPreset('groq'));
  const add = (/** @type {string} */ id, /** @type {string} */ baseUrl, options = {}) => {
    providers.save({ id, label: id, kind: 'openai', baseUrl });
    // As an earlier version stored it.
    db.run('UPDATE llm_providers SET options = ? WHERE id = ?', [JSON.stringify(options), id]);
    return providers.get(id)?.options.headersTimeoutMs;
  };
  assert.equal(add('groq', preset.baseUrl), 120_000);
  assert.equal(add('groq', preset.baseUrl, { headersTimeoutMs: 5_000 }), 5_000);
  assert.equal(add('gemini', 'http://127.0.0.1:9000/v1'), undefined);
  assert.equal(add('ollama', 'http://127.0.0.1:11434/v1'), undefined);
});

test('suggestModels on a mixed catalogue prefers large coding-capable models', () => {
  const groq = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b', 'moonshotai/kimi-k2-instruct', 'openai/gpt-oss-120b', 'whisper-large-v3', 'meta-llama/llama-guard-4-12b', 'playai-tts'];
  const smart = suggestModels(groq, 'smart');
  assert.ok(!smart.includes('whisper-large-v3') && !smart.includes('playai-tts') && !smart.includes('meta-llama/llama-guard-4-12b'));
  assert.equal(smart[smart.length - 1], 'llama-3.1-8b-instant');
  assert.equal(suggestModels(groq, 'fast')[0], 'llama-3.1-8b-instant');
});

test('defaultRoutesFor gives every role a fallback chain; FreeLLMAPI uses its routing aliases', () => {
  /** @type {import('../../../src/types.js').ProviderConfig} */
  const gemini = { id: 'gemini', kind: 'openai', label: 'Gemini', baseUrl: 'https://x/v1', secretName: null, options: { models: GEMINI }, enabled: true };
  const routes = defaultRoutesFor(gemini);
  assert.deepEqual(routes.code?.map((r) => r.model), ['gemini-pro-latest', 'gemini-2.5-pro', 'gemini-flash-latest', 'gemini-flash-lite-latest']);
  assert.equal(routes.fast?.[0].model, 'gemini-flash-lite-latest');
  assert.ok((routes.plan?.length ?? 0) >= 3);
  const proxy = defaultRoutesFor({ ...gemini, id: 'freellmapi', kind: 'freellmapi', options: {} });
  assert.deepEqual(proxy.code?.map((r) => r.model), ['auto:smart', 'auto']);
  assert.deepEqual(proxy.fast?.map((r) => r.model), ['auto:fast', 'auto']);
  assert.deepEqual(defaultRoutesFor({ ...gemini, options: {} }), {});
});

test('normalizeBaseUrl trims and validates', () => {
  assert.equal(normalizeBaseUrl(' http://localhost:3001/v1/ '), 'http://localhost:3001/v1');
  assert.equal(normalizeBaseUrl('https://api.x.test/v1/chat/completions'), 'https://api.x.test/v1');
  assert.throws(() => normalizeBaseUrl('localhost:3001'), ValidationError);
  assert.throws(() => normalizeBaseUrl('ftp://x/v1'), ValidationError);
});
