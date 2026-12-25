// @ts-check
/**
 * Error taxonomy shared by every AutoForge module.
 *
 * Rules (see CONTRIBUTING.md):
 *  - Never throw strings or bare `Error`; throw a ForgeError subclass with a stable `code`.
 *  - `message` is written for the person running AutoForge: say what happened and what to do next.
 *  - `details` carries machine-readable context and MUST be JSON-serialisable and free of secrets.
 *  - Control-flow signals (SuspendSignal) are not failures; never swallow them — use `rethrowIfControl(err)`
 *    as the first line of any broad `catch` inside run handlers, steps and tools.
 */

/**
 * @typedef {Record<string, unknown>} ErrorDetails
 */

export class ForgeError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, details?: ErrorDetails, cause?: unknown, retryable?: boolean }} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    /** Stable machine-readable identifier, e.g. `E_NOT_FOUND`. */
    this.code = options.code ?? 'E_FORGE';
    /** @type {ErrorDetails} */
    this.details = options.details ?? {};
    /** Whether retrying the same operation later can reasonably succeed. */
    this.retryable = options.retryable ?? false;
  }

  /** JSON form stored in the database and returned by the HTTP API. */
  toJSON() {
    return { name: this.name, code: this.code, message: this.message, details: this.details, retryable: this.retryable };
  }
}

/** Invalid or missing configuration; the user must change a setting. */
export class ConfigError extends ForgeError {
  /** @param {string} message @param {ErrorDetails} [details] */
  constructor(message, details) {
    super(message, { code: 'E_CONFIG', details });
  }
}

/** Input failed validation. `details.errors` is a list of `{ path, message }`. */
export class ValidationError extends ForgeError {
  /** @param {string} message @param {{ path: string, message: string }[]} [errors] @param {ErrorDetails} [details] */
  constructor(message, errors = [], details = {}) {
    super(message, { code: 'E_VALIDATION', details: { ...details, errors } });
    this.errors = errors;
  }
}

export class NotFoundError extends ForgeError {
  /** @param {string} what e.g. `run run_abc` @param {ErrorDetails} [details] */
  constructor(what, details) {
    super(`Not found: ${what}`, { code: 'E_NOT_FOUND', details });
  }
}

/** The operation conflicts with current state (duplicate name, wrong status, lock held…). */
export class ConflictError extends ForgeError {
  /** @param {string} message @param {ErrorDetails} [details] */
  constructor(message, details) {
    super(message, { code: 'E_CONFLICT', details });
  }
}

/** A safety policy refused the operation (path escapes the workspace, command not allowed, blocked URL…). */
export class PolicyError extends ForgeError {
  /** @param {string} message @param {ErrorDetails} [details] */
  constructor(message, details) {
    super(message, { code: 'E_POLICY', details });
  }
}

export class TimeoutError extends ForgeError {
  /** @param {string} message @param {ErrorDetails} [details] */
  constructor(message, details) {
    super(message, { code: 'E_TIMEOUT', details, retryable: true });
  }
}

/** The operation was cancelled through an AbortSignal (user cancel, pause, shutdown). */
export class CancelledError extends ForgeError {
  /** @param {string} [message] @param {ErrorDetails} [details] */
  constructor(message = 'Operation cancelled', details) {
    super(message, { code: 'E_CANCELLED', details });
  }
}

/** Authentication / authorisation failure in the local dashboard API. */
export class AuthError extends ForgeError {
  /** @param {string} [message] @param {ErrorDetails} [details] */
  constructor(message = 'Not authorised', details) {
    super(message, { code: 'E_AUTH', details });
  }
}

/** An external command exited unsuccessfully. */
export class CommandError extends ForgeError {
  /** @param {string} message @param {ErrorDetails} [details] */
  constructor(message, details) {
    super(message, { code: 'E_COMMAND', details });
  }
}

/* ------------------------------------------------------------------------------------------------
 * LLM errors. Thrown by src/llm/client.js (one HTTP attempt) and src/llm/router.js (after failover).
 * ---------------------------------------------------------------------------------------------- */

export class LlmError extends ForgeError {
  /**
   * @param {string} message
   * @param {{ code?: string, details?: ErrorDetails, cause?: unknown, retryable?: boolean, status?: number, retryAfterMs?: number }} [options]
   */
  constructor(message, options = {}) {
    super(message, { code: options.code ?? 'E_LLM', details: options.details, cause: options.cause, retryable: options.retryable ?? false });
    /** HTTP status of the failed attempt, when there was one. */
    this.status = options.status;
    /** Server-provided or computed wait before this route may be tried again. */
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** 401/403: the key or token is wrong, revoked or lacks access. Not retryable until the user fixes it. */
export class LlmAuthError extends LlmError {
  /** @param {string} message @param {{ status?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_AUTH', status: o.status, details: o.details, retryable: false });
  }
}

/** 429 (short-term rate limit). Retry after `retryAfterMs`. */
export class LlmRateLimitError extends LlmError {
  /** @param {string} message @param {{ status?: number, retryAfterMs?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_RATE_LIMIT', status: o.status ?? 429, retryAfterMs: o.retryAfterMs, details: o.details, retryable: true });
  }
}

/** Daily/monthly quota exhausted (e.g. FreeLLMAPI `quota_exceeded`). Retry after a long wait. */
export class LlmQuotaError extends LlmError {
  /** @param {string} message @param {{ status?: number, retryAfterMs?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_QUOTA', status: o.status ?? 429, retryAfterMs: o.retryAfterMs, details: o.details, retryable: true });
  }
}

/** 5xx from the provider or proxy (including "all providers failed"). */
export class LlmServerError extends LlmError {
  /** @param {string} message @param {{ status?: number, retryAfterMs?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_SERVER', status: o.status, retryAfterMs: o.retryAfterMs, details: o.details, retryable: true });
  }
}

/** The attempt exceeded its connect / total / stream-idle timeout. */
export class LlmTimeoutError extends LlmError {
  /** @param {string} message @param {{ details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_TIMEOUT', details: o.details, retryable: true });
  }
}

/** Could not reach the endpoint at all (connection refused, DNS, TLS). Usually "the proxy is not running". */
export class LlmNetworkError extends LlmError {
  /** @param {string} message @param {{ details?: ErrorDetails, cause?: unknown }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_NETWORK', details: o.details, cause: o.cause, retryable: true });
  }
}

/** 400/404/422: the request itself is wrong (unsupported parameter, wrong address…). Retrying unchanged will not help. */
export class LlmBadRequestError extends LlmError {
  /** @param {string} message @param {{ status?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_BAD_REQUEST', status: o.status, details: o.details, retryable: false });
  }
}

/**
 * The provider does not offer this model (any more): it does not exist, was retired, or is closed to this account.
 * Asking again is useless for this model, but another route can serve the same request.
 */
export class LlmModelGoneError extends LlmError {
  /** @param {string} message @param {{ status?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_MODEL_GONE', status: o.status, details: o.details, retryable: true });
  }
}

/** The prompt does not fit the model/proxy context budget. The caller must shrink the prompt. */
export class LlmContextError extends LlmError {
  /** @param {string} message @param {{ status?: number, details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_CONTEXT', status: o.status, details: o.details, retryable: false });
  }
}

/** HTTP 200 but no usable text (empty content, refusal marker, broken stream). */
export class LlmEmptyResponseError extends LlmError {
  /** @param {string} message @param {{ details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_EMPTY', details: o.details, retryable: true });
  }
}

/** The model answered, but the answer could not be turned into the requested structure after all repair attempts. */
export class LlmInvalidOutputError extends LlmError {
  /** @param {string} message @param {{ details?: ErrorDetails }} [o] */
  constructor(message, o = {}) {
    super(message, { code: 'E_LLM_INVALID_OUTPUT', details: o.details, retryable: true });
  }
}

/**
 * Thrown by the router when NO route for a role can serve a request right now (all cooling down,
 * out of budget, or unreachable). `retryAt` (epoch ms) is the earliest time worth trying again.
 * The engine converts this into the run status `waiting_quota` instead of failing the run.
 */
export class LlmUnavailableError extends LlmError {
  /** @param {string} message @param {{ retryAt: number, details?: ErrorDetails }} o */
  constructor(message, o) {
    super(message, { code: 'E_LLM_UNAVAILABLE', details: { ...o.details, retryAt: o.retryAt }, retryable: true });
    this.retryAt = o.retryAt;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Control-flow signals used by the durable run engine (src/engine). These are NOT failures.
 * ---------------------------------------------------------------------------------------------- */

/**
 * Thrown from inside a run handler (through RunContext helpers) to suspend the run without failing it.
 * @typedef {'waiting_human'|'waiting_quota'|'sleeping'|'paused'} SuspendStatus
 */
export class SuspendSignal extends Error {
  /**
   * @param {SuspendStatus} status
   * @param {{ wakeAt?: number, humanTaskId?: string, reason?: string }} [info]
   */
  constructor(status, info = {}) {
    super(`run suspended: ${status}${info.reason ? ` (${info.reason})` : ''}`);
    this.name = 'SuspendSignal';
    this.status = status;
    this.wakeAt = info.wakeAt;
    this.humanTaskId = info.humanTaskId;
    this.reason = info.reason;
  }
}

/** @param {unknown} err @returns {err is SuspendSignal} */
export function isSuspend(err) {
  return err instanceof SuspendSignal;
}

/** @param {unknown} err @returns {err is CancelledError} */
export function isCancelled(err) {
  return err instanceof CancelledError || (err instanceof Error && err.name === 'AbortError');
}

/**
 * Call first in any broad `catch` that sits between a run handler and the engine:
 * suspend and cancel signals must propagate untouched.
 * @param {unknown} err
 */
export function rethrowIfControl(err) {
  if (isSuspend(err) || isCancelled(err)) throw err;
}

/**
 * Normalise anything thrown into a JSON-serialisable record for storage / API responses.
 * @param {unknown} err
 * @returns {{ name: string, code: string, message: string, details: ErrorDetails, retryable: boolean, stack?: string }}
 */
export function serializeError(err) {
  if (err instanceof ForgeError) return { ...err.toJSON(), stack: err.stack };
  if (err instanceof Error) {
    return { name: err.name, code: 'E_UNEXPECTED', message: err.message, details: {}, retryable: false, stack: err.stack };
  }
  return { name: 'Error', code: 'E_UNEXPECTED', message: String(err), details: {}, retryable: false };
}

/**
 * Human-readable one-line description of any thrown value.
 * @param {unknown} err
 */
export function errorMessage(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}
