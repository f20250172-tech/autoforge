// @ts-check
/**
 * Child-process entry script that runs one capability tool. Started by host-call.js; never imported.
 *
 * Protocol: one JSON request on stdin, `{ dir, entry, tool, input, context: { workspace, dataDir } }`, and exactly one
 * line on stdout, RESULT_MARKER followed by `{ ok: true, result }` or `{ ok: false, error: { name, message } }`. An error
 * that says when to try again keeps its `retryAfterMs`.
 * With `probe: true` nothing is called and the result is the list of tool names the entry exports.
 * With `hosts` the tool reaches only these hosts, and only through `fetch`. With `replay: { exchanges, reveal }` it
 * reaches nothing: `fetch` gives recorded answers, and the line also has `replay: { problems, unused }`.
 * Whatever the tool prints goes to stderr. The process always exits, even when the tool leaves handles open; the exit
 * code is 0 for a result and 1 for an error.
 */
import { inspect } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ValidationError } from '../core/errors.js';
import { resolveInside } from '../core/fsx.js';
import { RESULT_MARKER } from './manifest.js';

/** @typedef {(input: unknown, ctx: { workspace: string | null, dataDir: string, log: Log }) => unknown} ToolFunction */
/** @typedef {(message: unknown, data?: unknown) => void} Log */

const MAX_ERROR_CHARS = 4_000;

const writeResult = process.stdout.write.bind(process.stdout);
const exit = process.exit.bind(process);
let finished = false;

/** What the recorded answers have to say about the requests of the tool. @type {(() => object) | null} */
let replayReport = null;

/**
 * Print the result line, then exit once it has left the process (pipes are asynchronous on Windows).
 * @param {{ ok: true, result: unknown } | { ok: false, error: ReturnType<typeof describe> }} outcome
 */
function finish(outcome) {
  if (finished) return;
  finished = true;
  let ok = outcome.ok;
  let json;
  try {
    const more = replayReport ? `,"replay":${toJson(replayReport())}` : '';
    json = outcome.ok ? `{"ok":true,"result":${toJson(outcome.result)}${more}}`
      : `{"ok":false,"error":${toJson(outcome.error)}${more}}`;
  } catch (err) {
    ok = false;
    const message = `The tool returned a value that cannot be sent as JSON: ${describe(err).message}`;
    json = JSON.stringify({ ok, error: { name: 'ResultError', message } });
  }
  // The marker inside a result must not be mistaken for the start of the line.
  const safe = json.replaceAll(RESULT_MARKER, `\\u0040${RESULT_MARKER.slice(1)}`);
  writeResult(`${RESULT_MARKER}${safe}\n`, () => exit(ok ? 0 : 1));
}

/** @param {unknown} value */
function toJson(value) {
  const json = JSON.stringify(value);
  if (json === undefined) throw new ValidationError(`a ${typeof value} has no JSON form`);
  return json;
}

/**
 * Tools may throw anything, including objects whose properties throw.
 * @param {unknown} err @returns {{ name: string, message: string, retryAfterMs?: number }}
 */
function describe(err) {
  try {
    if (err instanceof Error) {
      const { retryAfterMs } = /** @type {{ retryAfterMs?: unknown }} */ (err);
      const wait = typeof retryAfterMs === 'number' && retryAfterMs >= 0 && Number.isFinite(retryAfterMs) ? { retryAfterMs } : {};
      return { name: String(err.name || 'Error'), message: String(err.message || err.name).slice(0, MAX_ERROR_CHARS), ...wait };
    }
    const text = typeof err === 'string' ? err : inspect(err, { depth: 2, breakLength: Infinity });
    return { name: 'Error', message: text.slice(0, MAX_ERROR_CHARS) };
  } catch {
    return { name: 'Error', message: 'The tool threw a value that cannot be displayed.' };
  }
}

/** @param {unknown} err */
function fail(err) {
  if (finished) return;
  if (err instanceof Error) {
    try {
      process.stderr.write(`${err.stack}\n`);
    } catch {
      // An unreadable stack only costs the diagnosis; the result line below still reports the error.
    }
  }
  finish({ ok: false, error: describe(err) });
}

/** @type {Log} */
const log = (message, data) => {
  const suffix = data === undefined ? '' : ` ${inspect(data, { depth: 4, breakLength: Infinity })}`;
  process.stderr.write(`${typeof message === 'string' ? message : inspect(message)}${suffix}\n`);
};

/**
 * Give the tool another `fetch` than the one of Node. Loaded only when it is needed: other capabilities use what Node
 * offers. @param {{ hosts?: string[], replay?: { exchanges: import('../types.js').ReplayExchange[], reveal: boolean } }} request
 */
async function limitNetwork({ hosts, replay }) {
  if (!hosts && !replay) return;
  const { closeConnections, createToolFetch } = await import('./guarded-fetch.js');
  if (replay) {
    const { createReplay } = await import('./replay.js');
    const recorded = createReplay(replay.exchanges, { reveal: replay.reveal });
    globalThis.fetch = recorded.fetch;
    replayReport = () => ({ problems: recorded.problems, unused: recorded.unused().map(({ request }) => request) });
  } else if (hosts) globalThis.fetch = createToolFetch(hosts);
  closeConnections();
}

async function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  const request = JSON.parse(raw);
  await limitNetwork(request);
  const module = await import(pathToFileURL(resolveInside(request.dir, request.entry)).href);
  const { tools } = module;
  if (typeof tools !== 'object' || tools === null) {
    throw new ValidationError(`${request.entry} must export an object "tools" that maps tool names to functions.`);
  }
  const names = Object.keys(tools).filter((name) => typeof tools[name] === 'function');
  if (request.probe) return names;
  if (!names.includes(request.tool)) {
    throw new ValidationError(
      `${request.entry} does not export a tool named "${request.tool}" (found: ${names.join(', ') || 'none'}).`,
    );
  }
  const { workspace = null, dataDir } = request.context ?? {};
  const result = await /** @type {ToolFunction} */ (tools[request.tool])(request.input, { workspace, dataDir, log });
  return result === undefined ? null : result;
}

// console.* and direct writes both end up here, which keeps stdout free for the result line.
process.stdout.write = /** @type {typeof process.stdout.write} */ (process.stderr.write.bind(process.stderr));
process.stdout.on('error', () => exit(1)); // the parent is gone
process.stderr.on('error', () => {});
process.on('uncaughtException', fail);
process.on('beforeExit', () => {
  fail(new ValidationError('The tool stopped without finishing: it is waiting for something that can never happen.'));
});
main().then((result) => finish({ ok: true, result }), fail);
