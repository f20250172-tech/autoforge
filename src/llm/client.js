// @ts-check
/**
 * One HTTP attempt against an OpenAI-compatible chat-completions endpoint (FreeLLMAPI, direct free providers,
 * Ollama, LM Studio…). No retries here: the router decides what to do with a failure.
 *
 * `node:http(s)` is used instead of global fetch on purpose: fetch (undici) enforces its own 300 s header and
 * body timeouts, which a slow free model generating a large file can exceed. Here the header, idle and total
 * timeouts are ours.
 *
 * Servers repeat keys in their error texts. Every error made here is cleaned before anybody else sees it.
 */
import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import {
  CancelledError,
  LlmAuthError,
  LlmBadRequestError,
  LlmContextError,
  LlmEmptyResponseError,
  LlmError,
  LlmModelGoneError,
  LlmNetworkError,
  LlmQuotaError,
  LlmRateLimitError,
  LlmServerError,
  LlmTimeoutError,
} from '../core/errors.js';
import { homeOf, installAdvice, judgeModelAnswer } from './model-gone.js';
import { HIDDEN, createRedactor, redactData, redactError, revealHeaders } from '../core/redact.js';
import { estimateMessagesTokens, estimateTokens, splitThink } from './text.js';

/**
 * @typedef {import('../types.js').ProviderConfig} ProviderConfig
 * @typedef {import('../types.js').ChatMessage} ChatMessage
 * @typedef {import('../types.js').LlmUsage} LlmUsage
 * @typedef {import('../types.js').LlmResult} LlmResult
 */

/**
 * @typedef {object} AttemptRequest
 * @property {string} model
 * @property {ChatMessage[]} messages
 * @property {number} [temperature] omitted from the request when undefined
 * @property {number} [maxTokens]
 * @property {boolean} [jsonMode]
 * @property {string[]} [stop]
 * @property {'code' | 'chat'} [taskType] FreeLLMAPI routing hint
 * @property {string} [sessionId] FreeLLMAPI sticky-session key (keeps one logical unit of work on one model)
 * @property {AbortSignal} [signal]
 */

/**
 * @typedef {object} AttemptResult
 * @property {string} text
 * @property {LlmResult['finishReason']} finishReason
 * @property {LlmUsage} usage
 * @property {string | null} routedVia actual upstream `<platform>/<model>` when the proxy reports it
 * @property {number} status
 * @property {number} latencyMs
 * @property {string} [leading] blank lines that stood before `text`; they matter when the text continues another one
 */

/**
 * @typedef {object} AttemptOptions
 * @property {number} [headersTimeoutMs]
 * @property {number} [idleTimeoutMs]
 * @property {number} [totalTimeoutMs]
 * @property {string} [userAgent]
 * @property {() => number} [now]
 * @property {import('./model-gone.js').ModelHome} [modelHome] where the model lives; follows from the provider and the
 *   model when it is not given
 */

/** A local server is asked again soon: its owner may be installing the model right now. */
const MISSING_REST_MS = 60_000;
/** The owner can change what closes a model to the account (payment, plan, settings), at any time. */
const CLOSED_REST_MS = 3600_000;
/** A used-up daily allowance is not asked for sooner, whatever shorter time the provider states ("retry in 21s"). */
const DAILY_REST_MIN_MS = 3600_000;
/** Without a stated time. Where the provider's day begins is not known, so nobody waits until midnight for nothing. */
const DAILY_REST_MS = 3 * 3600_000;
/** How much of an answer that is not JSON is shown. */
const MAX_EXCERPT_CHARS = 300;

/**
 * Parse a Retry-After header (delta seconds or HTTP date) into milliseconds.
 * @param {unknown} value
 * @param {number} [now]
 * @returns {number | undefined}
 */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === '') return undefined;
  const text = Array.isArray(value) ? String(value[0]) : String(value);
  const seconds = Number(text);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * Build the chat-completions URL for a provider.
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @param {string} [suffix]
 * @returns {string}
 */
export function endpointUrl(provider, secret, suffix = '/chat/completions') {
  const base = provider.baseUrl.replace(/\/+$/, '');
  if (provider.options.auth === 'url-token') {
    if (!secret) throw new LlmAuthError(`Provider "${provider.label}" uses a URL token but none is stored.`);
    return `${base}/t/${encodeURIComponent(secret)}${suffix}`;
  }
  return `${base}${suffix}`;
}

/**
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @returns {Record<string, string>}
 */
export function authHeaders(provider, secret) {
  const auth = provider.options.auth ?? (provider.secretName ? 'bearer' : 'none');
  /** @type {Record<string, string>} */
  const headers = { ...revealHeaders(provider.options.headers) };
  const hidden = Object.keys(headers).find((name) => headers[name] === HIDDEN);
  if (hidden) {
    throw new LlmAuthError(`${provider.label}: the value of the header "${hidden}" is not available. Enter it again.`);
  }
  if (auth === 'bearer' && secret) headers.Authorization = `Bearer ${secret}`;
  return headers;
}

/**
 * Cleans texts of everything that authenticates requests to this provider.
 * @param {string | undefined} secret @param {Record<string, string>} headers the result of `authHeaders`
 * @returns {import('../core/redact.js').Redactor}
 */
export function redactorFor(secret, headers) {
  return createRedactor([secret, ...Object.values(headers)]);
}

/**
 * Turn an HTTP error (status + parsed body + headers) into the LLM error taxonomy.
 * @param {number} status
 * @param {any} payload parsed JSON body or null
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {{ providerLabel: string, now: number, bodyText?: string, redact?: import('../core/redact.js').Redactor,
 *   modelHome?: import('./model-gone.js').ModelHome, installAdvice?: string }} ctx
 *   `redact` removes keys that the server repeated; `installAdvice` is said when a local server lacks the model
 * @returns {LlmError}
 */
export function toLlmError(status, payload, headers, ctx) {
  const whole = payload;
  // Google's endpoints wrap the error object in a one-element array: [{ "error": { code, message, status } }].
  if (Array.isArray(payload)) payload = payload.find((item) => item && typeof item === 'object' && item.error) ?? payload[0] ?? null;
  const e = payload && typeof payload === 'object' && payload.error && typeof payload.error === 'object' ? payload.error : {};
  const code = typeof e.code === 'string' ? e.code : e.code != null ? String(e.code) : '';
  const type = typeof e.type === 'string' ? e.type : typeof e.status === 'string' ? e.status : '';
  const rawMessage =
    typeof e.message === 'string' && e.message
      ? e.message
      : typeof payload?.error === 'string'
        ? payload.error
        : (ctx.bodyText ?? '').slice(0, MAX_EXCERPT_CHARS) || `HTTP ${status}`;
  const redact = ctx.redact ?? ((/** @type {string} */ text) => text);
  // Cleaned before it is shortened: a key that was cut in half would no longer be recognised. JSON is cleaned as
  // data, where every character is what it means and not one of the many ways to write it.
  const excerpt = (/** @type {string} */ text) => (whole !== null && typeof whole === 'object'
    ? JSON.stringify(redactData(whole, redact)) : redact(text.slice(0, 50 * MAX_EXCERPT_CHARS)));
  const shown = ctx.bodyText?.startsWith(rawMessage)
    ? excerpt(ctx.bodyText).slice(0, MAX_EXCERPT_CHARS)
    : redact(rawMessage);
  const message = `${ctx.providerLabel}: ${shown}`;
  let retryAfterMs = parseRetryAfter(headers['retry-after'], ctx.now);
  if (retryAfterMs === undefined && typeof e.retryAtMs === 'number') retryAfterMs = Math.max(0, e.retryAtMs - ctx.now);
  if (retryAfterMs === undefined && Array.isArray(e.details)) {
    // Google RetryInfo: { "@type": "…RetryInfo", "retryDelay": "34s" }
    for (const d of e.details) {
      const m = /^(\d+(?:\.\d+)?)s$/.exec(String(d?.retryDelay ?? ''));
      if (m) retryAfterMs = Math.round(Number(m[1]) * 1000);
    }
  }
  if (retryAfterMs === undefined) {
    // Some providers only state the wait in prose: "Please retry in 1h38m44.5s" / "try again in 20s".
    const m = /(?:retry|try again) in\s+(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:(\d+(?:\.\d+)?)s)?/i.exec(rawMessage);
    if (m && (m[1] || m[2] || m[3])) {
      retryAfterMs = Math.round((Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000);
    }
  }
  const details = redactData({ status, code, type, cause: e.cause ?? headers['x-block-cause'] ?? undefined }, redact);
  const looksLikeContext =
    /context[_ ]length|context window|maximum context|too many tokens|token limit|request_token_budget|prompt is too long|input is too long/i.test(
      `${code} ${rawMessage}`,
    );

  if (status === 403 && isRequestRefusal(payload, e, `${code} ${rawMessage}`, ctx.bodyText)) {
    return new LlmBadRequestError(`${message} — the provider refused this one request; that says nothing about the key.`, { status, details });
  }
  const verdict = looksLikeContext || code === 'no_providers_configured' ? null : judgeModelAnswer(status, code, rawMessage, ctx.modelHome);
  if (verdict === 'gone') return new LlmModelGoneError(message, { status, details });
  if (verdict === 'missing') {
    return new LlmServerError(ctx.installAdvice ? `${message.replace(/\.$/, '')}. ${ctx.installAdvice}` : message, {
      status, retryAfterMs: MISSING_REST_MS, details: { ...details, modelMissing: true },
    });
  }
  if (verdict === 'closed') {
    return new LlmQuotaError(message, { status, retryAfterMs: retryAfterMs ?? CLOSED_REST_MS, details });
  }
  if (verdict === 'later') return new LlmServerError(message, { status, retryAfterMs, details });
  if (status === 401 || status === 403) {
    return new LlmAuthError(
      `${message} — check the API key / token for this provider (Settings → Providers).`,
      { status, details },
    );
  }
  if (status === 413) {
    return code === 'request_too_large'
      ? new LlmBadRequestError(message, { status, details })
      : new LlmContextError(message, { status, details });
  }
  if (status === 429) {
    const allowance = dailyAllowance(e, rawMessage);
    if (allowance) {
      const restMs = retryAfterMs === undefined ? DAILY_REST_MS : Math.max(DAILY_REST_MIN_MS, retryAfterMs);
      return new LlmQuotaError(message, { status, retryAfterMs: restMs, details: { ...details, allowance } });
    }
    if (code === 'quota_exceeded' || /quota/i.test(code)) {
      return new LlmQuotaError(message, { status, retryAfterMs: retryAfterMs ?? 6 * 3600_000, details });
    }
    if (code === 'provider_checkin_required') {
      return new LlmQuotaError(message, { status, retryAfterMs: retryAfterMs ?? 15 * 60_000, details });
    }
    return new LlmRateLimitError(message, { status, retryAfterMs, details });
  }
  if (status === 400 || status === 404 || status === 409 || status === 422) {
    if (looksLikeContext) return new LlmContextError(message, { status, details });
    if (code === 'no_providers_configured') {
      return new LlmServerError(`${message} — add provider keys in the FreeLLMAPI dashboard.`, {
        status,
        retryAfterMs: 10 * 60_000,
        details,
      });
    }
    return new LlmBadRequestError(message, { status, details });
  }
  if (status === 502 && code === 'provider_authentication_failed') {
    return new LlmServerError(`${message} — every upstream key failed authentication.`, {
      status,
      retryAfterMs: retryAfterMs ?? 5 * 60_000,
      details,
    });
  }
  if (status >= 500) return new LlmServerError(message, { status, retryAfterMs, details });
  return new LlmBadRequestError(message, { status, details });
}

/**
 * Whether a 403 is about what was asked and not about the key: a firewall in front of the provider answers with a web
 * page, moderation speaks of flagged input. An account that was closed for such reasons is not meant.
 * @param {any} payload @param {any} error the error object in it @param {string} text @param {string} [bodyText]
 */
function isRequestRefusal(payload, error, text, bodyText = '') {
  if ((payload === null || typeof payload === 'string') && /^\s*<(?:!doctype|!--|\?xml|html|head|body)/i.test(bodyText.slice(0, 1_000))) return true;
  if (typeof error.metadata?.flagged_input === 'string') return true;
  const start = text.slice(0, 2_000);
  if (/\b(?:input|prompt|content|message|request)s?\b[^.\n]{0,60}\bflagged\b/i.test(start)) return true;
  if (/\b(?:account|organi[sz]ation|project|api[ _-]?key)\b[^.\n]{0,60}\b(?:suspended|disabled|banned|blocked|terminated|deactivated|flagged)\b/i.test(start)) return false;
  return /\bflagged\b|\bmoderat(?:ion|ed)\b|(?:\b|_)safety(?:\b|_)|\bcontent[ _-](?:policy|filter)/i.test(start);
}

/**
 * What a 429 says about an allowance per day: `used_up`, `none` (a limit of 0: the account has none for this model), or
 * null when it does not speak of a day. Google says it only in the details, next to a "retry in 21s" that is not true.
 * @param {any} error @param {string} text @returns {'used_up' | 'none' | null}
 */
function dailyAllowance(error, text) {
  /** @type {any[]} */
  const violations = (Array.isArray(error.details) ? error.details : [])
    .flatMap((/** @type {any} */ d) => (Array.isArray(d?.violations) ? d.violations : []));
  if (/\blimit: ?0(?![.\d])/i.test(text) || violations.some((v) => String(v?.quotaValue) === '0')) return 'none';
  if (violations.some((v) => /per[ _-]?day/i.test(String(v?.quotaId ?? '')))) return 'used_up';
  // A text that names several limits does not say which one was reached.
  const isDaily = /per[ _-]?day|daily (?:free )?(?:limit|quota|allowance)/i.test(text)
    && !/per[ _-]?(?:second|minute|hour)/i.test(text);
  return isDaily ? 'used_up' : null;
}

/**
 * Map an in-stream error frame (HTTP status already 200) to an equivalent status.
 * @param {any} error
 * @returns {number}
 */
function statusForInStream(error) {
  const type = String(error?.type ?? '');
  const code = String(error?.code ?? '');
  if (type === 'rate_limit_error' || code === 'rate_limit_exceeded' || code === 'quota_exceeded') return 429;
  if (type === 'invalid_request_error') {
    return code === 'context_length_exceeded' || code === 'request_token_budget' ? 413 : 400;
  }
  if (type === 'authentication_error') return 401;
  if (type === 'service_unavailable') return 503;
  return 502;
}

/**
 * @param {unknown} reason
 * @returns {LlmResult['finishReason']}
 */
function normalizeFinish(reason) {
  if (reason === 'stop' || reason === 'length' || reason === 'content_filter' || reason === 'tool_calls') return reason;
  if (reason === 'max_tokens') return 'length';
  if (reason === 'end_turn' || reason === 'eos') return 'stop';
  return 'unknown';
}

/**
 * @param {any} usage
 * @param {ChatMessage[]} messages
 * @param {string} text
 * @returns {LlmUsage}
 */
function normalizeUsage(usage, messages, text) {
  const prompt = Number(usage?.prompt_tokens);
  const completion = Number(usage?.completion_tokens);
  if (Number.isFinite(prompt) && Number.isFinite(completion) && prompt + completion > 0) {
    return { promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion, estimated: usage?.estimated === true };
  }
  const p = estimateMessagesTokens(messages);
  const c = estimateTokens(text);
  return { promptTokens: p, completionTokens: c, totalTokens: p + c, estimated: true };
}

/**
 * @param {unknown} via
 * @returns {string | null}
 */
function decodeRoutedVia(via) {
  if (typeof via !== 'string' || via === '') return null;
  try {
    return decodeURIComponent(via);
  } catch {
    return via;
  }
}

/**
 * Perform one chat-completion attempt.
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret API key / URL token (never logged)
 * @param {AttemptRequest} request
 * @param {AttemptOptions} [options]
 * @returns {Promise<AttemptResult>}
 * @throws {LlmError | CancelledError}
 */
export async function chatCompletion(provider, secret, request, options = {}) {
  const now = options.now ?? Date.now;
  const started = now();
  const stream = provider.options.stream !== false;
  const totalTimeoutMs = options.totalTimeoutMs ?? provider.options.timeoutMs ?? 600_000;
  const idleTimeoutMs = options.idleTimeoutMs ?? provider.options.idleTimeoutMs ?? 120_000;
  // Reasoning models may send nothing at all (not even headers) until they finish thinking, so the wait for headers
  // is only bounded by the total budget, unless the provider is known to begin sooner or not at all. Without streaming
  // the headers come with the complete answer.
  const headersTimeoutMs = options.headersTimeoutMs ?? (stream ? provider.options.headersTimeoutMs : undefined)
    ?? totalTimeoutMs;

  /** @type {Record<string, unknown>} */
  const body = { ...(provider.options.extraBody ?? {}), model: request.model, messages: request.messages, stream };
  if (stream) body.stream_options = { include_usage: true };
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  if (request.stop?.length) body.stop = request.stop;
  if (request.jsonMode && provider.options.jsonMode === true) body.response_format = { type: 'json_object' };
  const payload = JSON.stringify(body);

  const credentials = authHeaders(provider, secret);
  const redact = redactorFor(secret, credentials);
  /** @type {Record<string, string>} */
  const headers = {
    'Content-Type': 'application/json',
    Accept: stream ? 'text/event-stream' : 'application/json',
    'Content-Length': String(Buffer.byteLength(payload)),
    'User-Agent': options.userAgent ?? 'autoforge/1.0',
    'X-Request-ID': randomUUID(),
    ...credentials,
  };
  if (provider.kind === 'freellmapi') {
    if (request.taskType) headers['X-FreeLLM-Task-Type'] = request.taskType;
    if (request.sessionId) headers['X-Session-Id'] = request.sessionId;
  }

  const url = new URL(endpointUrl(provider, secret));
  const lib = url.protocol === 'https:' ? https : http;
  const ctx = {
    providerLabel: provider.label, now: started, redact,
    modelHome: options.modelHome ?? homeOf(provider, request.model),
    installAdvice: installAdvice(provider, request.model),
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    /** @type {NodeJS.Timeout | undefined} */
    let headerTimer;
    /** @type {NodeJS.Timeout | undefined} */
    let idleTimer;
    /** @type {NodeJS.Timeout | undefined} */
    let totalTimer;
    /** @type {http.ClientRequest | undefined} */
    let req;

    const cleanup = () => {
      clearTimeout(headerTimer);
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      request.signal?.removeEventListener('abort', onAbort);
    };
    /** @param {unknown} err */
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      req?.destroy();
      reject(redactError(err, redact));
    };
    /** @param {AttemptResult} result */
    const succeed = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAbort = () => fail(new CancelledError('LLM request cancelled'));
    if (request.signal?.aborted) {
      reject(new CancelledError('LLM request cancelled'));
      return;
    }
    request.signal?.addEventListener('abort', onAbort, { once: true });

    totalTimer = setTimeout(
      () => fail(new LlmTimeoutError(`${provider.label}: no complete answer within ${Math.round(totalTimeoutMs / 1000)} s`)),
      totalTimeoutMs,
    );
    headerTimer = setTimeout(
      () => fail(new LlmTimeoutError(`${provider.label}: no response within ${Math.round(headersTimeoutMs / 1000)} s`)),
      headersTimeoutMs,
    );
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => fail(new LlmTimeoutError(`${provider.label}: the response stalled for ${Math.round(idleTimeoutMs / 1000)} s`)),
        idleTimeoutMs,
      );
    };

    try {
      req = lib.request(url, { method: 'POST', headers });
    } catch (err) {
      fail(new LlmNetworkError(`${provider.label}: invalid endpoint ${url.origin}`, { cause: err }));
      return;
    }

    req.on('error', (err) => {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? '';
      const hint =
        code === 'ECONNREFUSED'
          ? ` — nothing is listening at ${url.origin}. Is ${provider.kind === 'freellmapi' ? 'FreeLLMAPI' : 'the server'} running?`
          : '';
      fail(new LlmNetworkError(`${provider.label}: ${err.message}${hint}`, { cause: err, details: { code } }));
    });

    req.on('response', (res) => {
      clearTimeout(headerTimer);
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers['content-type'] ?? '');
      const via = decodeRoutedVia(res.headers['x-routed-via']);
      const routedVia = via && redact(via);
      res.setEncoding('utf8');
      res.on('error', (err) => fail(new LlmNetworkError(`${provider.label}: connection lost (${err.message})`, { cause: err })));
      armIdle();

      // ── Plain JSON document: a non-streamed success, or any error ────────────────────────────
      if (!contentType.includes('text/event-stream')) {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
          armIdle();
        });
        res.on('end', () => {
          /** @type {any} */
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          if (status >= 400 || !json || json.error) {
            fail(toLlmError(status >= 400 ? status : 502, json, res.headers, { ...ctx, bodyText: text }));
            return;
          }
          const choice = json.choices?.[0] ?? {};
          const { text: content, leading } = splitThink(
            typeof choice.message?.content === 'string' ? choice.message.content : '',
          );
          const finishReason = normalizeFinish(choice.finish_reason);
          if (content.trim() === '') {
            fail(
              new LlmEmptyResponseError(`${provider.label}: the model returned no text (finish reason: ${finishReason})`, {
                details: { finishReason, routedVia },
              }),
            );
            return;
          }
          succeed({
            text: content,
            finishReason,
            usage: normalizeUsage(json.usage, request.messages, content),
            routedVia,
            status,
            latencyMs: now() - started,
            leading,
          });
        });
        return;
      }

      // ── Server-sent events ───────────────────────────────────────────────────────────────────
      let buffer = '';
      let content = '';
      let done = false;
      /** @type {unknown} */
      let finish = null;
      /** @type {any} */
      let usage = null;

      /** @param {string} line */
      const handleLine = (line) => {
        if (line === '' || line.startsWith(':') || !line.startsWith('data:')) return; // blank, keep-alive, other fields
        const data = line.slice(5).trimStart();
        if (data === '[DONE]') {
          done = true;
          return;
        }
        /** @type {any} */
        let frame;
        try {
          frame = JSON.parse(data);
        } catch {
          return;
        }
        if (frame?.error) {
          const err = toLlmError(statusForInStream(frame.error), frame, res.headers, ctx);
          err.details.inStream = true;
          err.details.partialChars = content.length;
          throw err;
        }
        if (frame?.usage) usage = frame.usage;
        const choice = frame?.choices?.[0];
        if (!choice) return; // usage-only chunk has choices: []
        if (typeof choice.delta?.content === 'string') content += choice.delta.content;
        if (choice.finish_reason) finish = choice.finish_reason;
      };

      res.on('data', (chunk) => {
        armIdle();
        buffer += chunk;
        try {
          let nl;
          while ((nl = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nl).replace(/\r$/, '');
            buffer = buffer.slice(nl + 1);
            handleLine(line);
          }
        } catch (err) {
          fail(err);
        }
      });
      res.on('end', () => {
        try {
          if (buffer.trim() !== '') handleLine(buffer.replace(/\r$/, ''));
        } catch (err) {
          fail(err);
          return;
        }
        if (status >= 400) {
          fail(toLlmError(status, null, res.headers, { ...ctx, bodyText: content }));
          return;
        }
        if (!done && !finish) {
          fail(
            new LlmServerError(`${provider.label}: the stream ended before the answer was complete`, {
              status: 502,
              details: { partialChars: content.length, routedVia },
            }),
          );
          return;
        }
        const { text, leading } = splitThink(content);
        const finishReason = normalizeFinish(finish ?? 'stop');
        if (text.trim() === '') {
          fail(
            new LlmEmptyResponseError(`${provider.label}: the model returned no text (finish reason: ${finishReason})`, {
              details: { finishReason, routedVia },
            }),
          );
          return;
        }
        succeed({
          text,
          finishReason,
          usage: normalizeUsage(usage, request.messages, text),
          routedVia,
          status,
          latencyMs: now() - started,
          leading,
        });
      });
    });

    req.end(payload);
  });
}

/**
 * Small JSON GET/POST helper with a timeout, used for model discovery and FreeLLMAPI extras.
 * Resolves with `{ status, json, headers }` for any HTTP status; rejects only on transport problems.
 * Keys that the server repeats in an error answer, and in transport errors, are masked: the values of `headers` and the
 * given `secret` (which may be a part of the address).
 * @param {string} urlString
 * @param {{ method?: string, headers?: Record<string, string>, body?: unknown, timeoutMs?: number,
 *   signal?: AbortSignal, secret?: string }} [options]
 * @returns {Promise<{ status: number, json: any, text: string, headers: Record<string, string | string[] | undefined> }>}
 */
export function requestJson(urlString, options = {}) {
  const { method = 'GET', timeoutMs = 15_000, signal } = options;
  const url = new URL(urlString);
  const lib = url.protocol === 'https:' ? https : http;
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const redact = redactorFor(options.secret, options.headers ?? {});
  /** @type {Record<string, string>} */
  const headers = { Accept: 'application/json', 'User-Agent': 'autoforge/1.0', ...(options.headers ?? {}) };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const req = lib.request(url, { method, headers });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new LlmTimeoutError(`No answer from ${url.origin} within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      req.destroy();
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    req.on('error', (err) => {
      finish();
      reject(redactError(new LlmNetworkError(`Cannot reach ${url.origin}: ${err.message}`, { cause: err }), redact));
    });
    req.on('response', (res) => {
      res.setEncoding('utf8');
      let text = '';
      res.on('data', (c) => {
        if (text.length < 8_000_000) text += c;
      });
      res.on('error', (err) => {
        finish();
        reject(redactError(
          new LlmNetworkError(`Connection to ${url.origin} lost: ${err.message}`, { cause: err }), redact,
        ));
      });
      res.on('end', () => {
        finish();
        /** @type {any} */
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        const answer = { status: res.statusCode ?? 0, json, text, headers: res.headers };
        // Results are left alone: a harmless header value (a referrer, an application name) may well occur in them.
        resolve(answer.status >= 400 || json?.error ? redactData(answer, redact) : answer);
      });
    });
    req.end(payload);
  });
}
