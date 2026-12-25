// @ts-check
/**
 * Tool registry: the single entry point through which agents, workflows and capabilities call tools.
 *
 * It owns what every tool needs and no tool should have to repeat: input validation, a deadline, cancellation and
 * results that are plain JSON.
 */
import {
  CancelledError, ConflictError, ForgeError, NotFoundError, TimeoutError, ValidationError, errorMessage,
  rethrowIfControl,
} from '../core/errors.js';
import { applyDefaults, assertValid } from '../core/schema-validate.js';
import { truncateMiddle } from '../core/util.js';

/** @typedef {import('../types.js').ToolContext} ToolContext */
/** @typedef {import('../types.js').ToolDefinition} ToolDefinition */
/** @typedef {import('../types.js').ToolRegistry} ToolRegistry */

/**
 * A tool may carry its own deadline, fixed or derived from the (validated) input.
 * @typedef {ToolDefinition & { timeoutMs?: number | ((input: any, ctx: ToolContext) => number) }} TimedToolDefinition
 */

export const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
export const MAX_RESULT_CHARS = 200_000;
/** How long a cancelled or timed-out handler may take to clean up (kill a process tree) before it is abandoned. */
const SETTLE_GRACE_MS = 8_000;
/** setTimeout overflows (and fires immediately) above this value. */
const MAX_TIMER_MS = 2_147_483_647;

const NAME = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/;
const RISKS = ['safe', 'write', 'exec', 'network'];

/**
 * @param {{ defaultTimeoutMs?: number, settleGraceMs?: number }} [options]
 * @returns {ToolRegistry}
 */
export function createToolRegistry(options = {}) {
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const settleGraceMs = options.settleGraceMs ?? SETTLE_GRACE_MS;
  /** @type {Map<string, TimedToolDefinition>} */
  const tools = new Map();

  /** @param {string} name @returns {TimedToolDefinition} */
  const mustGet = (name) => {
    const tool = tools.get(name);
    if (!tool) throw new NotFoundError(`tool "${String(name).slice(0, 100)}"`, { tool: String(name).slice(0, 100) });
    return tool;
  };

  return {
    register(tool) {
      checkDefinition(tool);
      if (tools.has(tool.name)) {
        throw new ConflictError(`A tool named "${tool.name}" is already registered. Unregister it first.`);
      }
      tools.set(tool.name, tool);
    },
    unregister(name) {
      tools.delete(name);
    },
    get: (name) => tools.get(name),
    list(filter = {}) {
      return [...tools.values()]
        .filter((t) => filter.source === undefined || t.source === filter.source)
        .filter((t) => filter.risk === undefined || filter.risk.includes(t.risk))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
    },
    async invoke(name, input, ctx) {
      const tool = mustGet(name);
      const checked = checkInput(tool, input);
      const wanted = typeof tool.timeoutMs === 'function' ? tool.timeoutMs(checked, ctx) : tool.timeoutMs;
      const timeoutMs = wanted !== undefined && wanted > 0 ? Math.min(wanted, MAX_TIMER_MS) : defaultTimeoutMs;
      return toJsonValue(tool.name, await runBounded(tool, checked, ctx, timeoutMs, settleGraceMs));
    },
    describe(names) {
      const wanted = names ? [...new Set(names)].map(mustGet) : this.list();
      return wanted
        .map((t) => `### ${t.name}\n${t.description.trim()}\nInput schema: ${JSON.stringify(t.inputSchema)}`)
        .join('\n\n');
    },
  };
}

/** @param {ToolDefinition} tool */
function checkDefinition(tool) {
  /** @type {string[]} */
  const problems = [];
  if (typeof tool.name !== 'string' || !NAME.test(tool.name)) problems.push('name must look like "group.action"');
  if (typeof tool.description !== 'string' || tool.description.trim() === '') problems.push('description is missing');
  if (typeof tool.inputSchema !== 'object' || tool.inputSchema === null) problems.push('inputSchema is missing');
  if (!RISKS.includes(tool.risk)) problems.push(`risk must be one of ${RISKS.join(', ')}`);
  if (typeof tool.handler !== 'function') problems.push('handler must be a function');
  if (problems.length > 0) {
    throw new ValidationError(`Cannot register the tool "${String(tool.name)}": ${problems.join('; ')}.`);
  }
}

/** @param {ToolDefinition} tool @param {unknown} input @returns {unknown} a private copy with defaults filled in */
function checkInput(tool, input) {
  const what = `input for the tool "${tool.name}"`;
  /** @type {unknown} */
  let copy;
  try {
    copy = applyDefaults(tool.inputSchema, input ?? {});
  } catch (err) {
    throw new ValidationError(`Invalid ${what}: ${errorMessage(err)}`);
  }
  assertValid(tool.inputSchema, copy, what);
  return copy;
}

/**
 * Run the handler until it settles, the caller cancels, or the deadline passes. In the last two cases the handler's
 * signal is aborted and it gets a moment to stop, so that a resumed run does not overlap with leftovers.
 * @param {ToolDefinition} tool
 * @param {unknown} input
 * @param {ToolContext} ctx
 * @param {number} timeoutMs
 * @param {number} graceMs
 * @returns {Promise<unknown>}
 */
async function runBounded(tool, input, ctx, timeoutMs, graceMs) {
  const outer = ctx.signal;
  if (outer?.aborted) throw new CancelledError(`Cancelled before running the tool "${tool.name}"`);
  const controller = new AbortController();
  /** @type {'cancelled' | 'timeout' | null} */
  let stopped = null;
  /** @type {NodeJS.Timeout | undefined} */
  let graceTimer;
  /** @type {(value: null) => void} */
  let abandon = () => {};
  /** @type {Promise<null>} */
  const abandoned = new Promise((resolve) => {
    abandon = resolve;
  });
  /** @param {'cancelled' | 'timeout'} why */
  const stop = (why) => {
    if (stopped) return;
    stopped = why;
    graceTimer = setTimeout(() => abandon(null), graceMs);
    controller.abort();
  };
  const onAbort = () => stop('cancelled');
  outer?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => stop('timeout'), timeoutMs);

  // Never rejects, so a handler that fails after being abandoned cannot cause an unhandled rejection.
  const settled = (async () => tool.handler(input, { ...ctx, signal: controller.signal }))().then(
    (value) => ({ value, failed: false, err: /** @type {unknown} */ (undefined) }),
    (err) => ({ value: undefined, failed: true, err }),
  );
  const outcome = await Promise.race([settled, abandoned]);
  clearTimeout(timer);
  clearTimeout(graceTimer);
  outer?.removeEventListener('abort', onAbort);

  // Read through a function: the assignments happen in callbacks, which control-flow analysis does not see.
  const reason = (() => stopped)();
  if (reason === 'cancelled') throw new CancelledError(`Cancelled while running the tool "${tool.name}"`);
  if (reason === 'timeout') {
    throw new TimeoutError(`The tool "${tool.name}" did not finish within ${timeoutMs} ms.`, {
      tool: tool.name, timeoutMs,
    });
  }
  if (!outcome || !outcome.failed) return outcome?.value;
  const { err } = outcome;
  if (err instanceof ForgeError) throw err;
  // Nobody cancelled, so an AbortError is an internal timeout of the tool and must not look like a cancelled run.
  if (!(err instanceof Error && err.name === 'AbortError')) rethrowIfControl(err);
  throw new ForgeError(`The tool "${tool.name}" failed: ${errorMessage(err)}`, {
    code: 'E_TOOL', details: { tool: tool.name }, cause: err,
  });
}

/** @param {string} name @param {unknown} value @returns {unknown} */
function toJsonValue(name, value) {
  if (typeof value === 'string') return truncateMiddle(value, MAX_RESULT_CHARS, 'tool result');
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : JSON.parse(text);
  } catch (err) {
    throw new ForgeError(`The tool "${name}" returned a value that is not JSON: ${errorMessage(err)}`, {
      code: 'E_TOOL', details: { tool: name }, cause: err,
    });
  }
}
