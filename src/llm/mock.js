// @ts-check
/**
 * Scripted LlmRouter for tests and offline dry runs. No network, fully deterministic.
 *
 *   const llm = createMockLlm();
 *   llm.on({ purpose: 'build.spec' }, () => JSON.stringify(spec));          // reply by purpose
 *   llm.on({ role: 'code', match: /src\/db\.js/ }, (req, n) => fileBlock);  // reply when the prompt matches
 *   llm.fail({ purpose: 'build.plan' }, new LlmUnavailableError('…', { retryAt }), 1); // fail once
 *
 * Rules are checked in registration order; the first matching rule that still has uses left answers.
 */
import { CancelledError, ForgeError, LlmInvalidOutputError } from '../core/errors.js';
import { validate } from '../core/schema-validate.js';
import { extractJson, estimateMessagesTokens, estimateTokens } from './text.js';

/**
 * @typedef {import('../types.js').LlmRequest} LlmRequest
 * @typedef {import('../types.js').LlmResult} LlmResult
 * @typedef {import('../types.js').LlmRouter} LlmRouter
 * @typedef {import('../types.js').Role} Role
 * @typedef {import('../types.js').RouterStatus} RouterStatus
 */

/**
 * @typedef {object} MockMatcher
 * @property {Role} [role]
 * @property {string | RegExp} [purpose] exact string or pattern matched against request.purpose
 * @property {RegExp} [match] tested against the concatenated message contents
 */

/**
 * @typedef {(request: LlmRequest, callNumber: number) => string | Partial<LlmResult> | Promise<string | Partial<LlmResult>>} MockResponder
 */

/**
 * @param {{ model?: string, fallback?: MockResponder }} [options] `fallback` answers when no rule matches
 *   (default: throw, so tests notice unexpected calls).
 */
export function createMockLlm(options = {}) {
  /** @type {Array<{ matcher: MockMatcher, respond: MockResponder | null, error: unknown, remaining: number, calls: number }>} */
  const rules = [];
  /** @type {LlmRequest[]} */
  const calls = [];
  let available = true;
  let retryAt = 0;

  /** @param {MockMatcher} matcher @param {LlmRequest} request */
  function matches(matcher, request) {
    if (matcher.role && matcher.role !== request.role) return false;
    if (matcher.purpose !== undefined) {
      const purpose = request.purpose ?? '';
      if (typeof matcher.purpose === 'string' ? matcher.purpose !== purpose : !matcher.purpose.test(purpose)) return false;
    }
    if (matcher.match) {
      const text = request.messages.map((m) => m.content).join('\n');
      if (!matcher.match.test(text)) return false;
    }
    return true;
  }

  /** @type {LlmRouter['complete']} */
  async function complete(request) {
    calls.push(request);
    if (request.signal?.aborted) throw new CancelledError('LLM request cancelled');
    for (const rule of rules) {
      if (rule.remaining <= 0 || !matches(rule.matcher, request)) continue;
      rule.remaining--;
      rule.calls++;
      if (rule.error) throw rule.error;
      const out = await /** @type {MockResponder} */ (rule.respond)(request, rule.calls);
      return toResult(out, request);
    }
    if (options.fallback) return toResult(await options.fallback(request, calls.length), request);
    throw new ForgeError(
      `MockLlm: no scripted answer for role=${request.role} purpose=${request.purpose ?? '(none)'}\n` +
        `Last message starts: ${request.messages[request.messages.length - 1]?.content.slice(0, 200)}`,
      { code: 'E_MOCK_UNSCRIPTED' },
    );
  }

  /** @param {string | Partial<LlmResult>} out @param {LlmRequest} request @returns {LlmResult} */
  function toResult(out, request) {
    const partial = typeof out === 'string' ? { text: out } : out;
    const text = partial.text ?? '';
    const promptTokens = estimateMessagesTokens(request.messages);
    const completionTokens = estimateTokens(text);
    return {
      text,
      finishReason: 'stop',
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true },
      providerId: 'mock',
      model: options.model ?? 'mock-model',
      routedVia: 'mock/mock-model',
      cached: false,
      latencyMs: 1,
      continuations: 0,
      ...partial,
    };
  }

  /** @type {LlmRouter['completeJson']} */
  async function completeJson(request) {
    const { schema, schemaName, maxRepairs = 2, example: _example, ...rest } = request;
    let problems = '';
    for (let i = 0; i <= maxRepairs; i++) {
      const result = await complete({ ...rest, cacheSalt: `${rest.cacheSalt ?? ''}#json${i}` });
      const value = extractJson(result.text);
      if (value === undefined) {
        problems = 'the answer is not parseable JSON';
        continue;
      }
      const check = validate(schema, value);
      if (check.ok) return { value: /** @type {any} */ (value), result };
      problems = check.errors.map((e) => `${e.path || '(root)'}: ${e.message}`).join('; ');
    }
    throw new LlmInvalidOutputError(`MockLlm: invalid JSON${schemaName ? ` for ${schemaName}` : ''}: ${problems}`);
  }

  /** @returns {RouterStatus} */
  function status() {
    return {
      routes: [],
      today: { calls: calls.length, okCalls: calls.length, promptTokens: 0, completionTokens: 0 },
      nextAvailableAt: { plan: null, code: null, review: null, fast: null, chat: null },
      configured: true,
    };
  }

  return {
    complete,
    completeJson,
    status,
    nextAvailableAt: () => (available ? null : retryAt),
    reload() {},
    /**
     * Script an answer. `times` limits how often the rule fires (default unlimited).
     * @param {MockMatcher} matcher @param {MockResponder | string} respond @param {number} [times]
     */
    on(matcher, respond, times = Infinity) {
      rules.push({ matcher, respond: typeof respond === 'string' ? () => respond : respond, error: null, remaining: times, calls: 0 });
      return this;
    },
    /**
     * Script a failure (thrown as-is) for the next `times` matching calls.
     * @param {MockMatcher} matcher @param {unknown} error @param {number} [times]
     */
    fail(matcher, error, times = 1) {
      rules.unshift({ matcher, respond: null, error, remaining: times, calls: 0 });
      return this;
    },
    /** Make nextAvailableAt() report unavailability until the given time. @param {boolean} value @param {number} [until] */
    setAvailable(value, until = 0) {
      available = value;
      retryAt = until;
    },
    /** Every request received, in order. */
    calls,
    /** @param {MockMatcher} matcher @returns {LlmRequest[]} */
    callsMatching(matcher) {
      return calls.filter((c) => matches(matcher, c));
    },
    reset() {
      rules.length = 0;
      calls.length = 0;
    },
  };
}

/** @typedef {ReturnType<typeof createMockLlm>} MockLlm */
