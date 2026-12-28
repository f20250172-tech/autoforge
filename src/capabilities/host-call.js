// @ts-check
/**
 * Starts the child process that runs one tool of a capability (host.js) and reads its answer.
 *
 * A tool with a role runs without a person watching, so its process gets fewer rights (decision R5): Node's permission
 * model lets it read its own folder and what host.js needs, and write its data folder. It cannot start programs or
 * workers or load native code. Its connections are limited inside the process, by guarded-fetch.js.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ForgeError, TimeoutError, ValidationError, errorMessage } from '../core/errors.js';
import { runCommand } from '../core/proc.js';
import { safeJsonParse } from '../core/util.js';
import { RESULT_MARKER } from './manifest.js';

/**
 * @typedef {object} HostRequest
 * @property {string} dir
 * @property {string} entry
 * @property {string} label for messages
 * @property {string} [tool]
 * @property {boolean} [probe]
 * @property {unknown} [input]
 * @property {string | null} workspace
 * @property {string} dataDir must not be called like `dir` with something added (x and x-data): with both allowed, the
 *   permission model of Node refuses the shorter one itself
 * @property {number} timeoutMs
 * @property {AbortSignal} [signal]
 * @property {string[]} [hosts] the only hosts the tool may ask. When it is given, also an empty one, the process gets
 *   the few rights of a tool with a role.
 * @property {{ exchanges: import('../types.js').ReplayExchange[], reveal: boolean }} [replay] recorded answers that
 *   stand in for the internet
 */
/** @typedef {{ problems: string[], unused: import('../types.js').ReplayExchange['request'][] }} ReplayReport */
/**
 * What host.js printed, and what the tool printed besides.
 * @typedef {({ ok: true, result: unknown } | { ok: false, error: { name: string, message: string, retryAfterMs?: number } })
 *   & { replay?: ReplayReport }} Outcome
 */
/** @typedef {{ tool: string, exitCode: number | null, signal: string | null, stderr: string }} RunDetails */

const HOST_FILE = fileURLToPath(new URL('./host.js', import.meta.url));
/** What host.js itself consists of. */
const PROGRAM_DIRS = ['.', '../core'].map((dir) => fileURLToPath(new URL(dir, import.meta.url)));
const MAX_RESULT_CHARS = 16 * 1024 * 1024;
const STDERR_TAIL_CHARS = 4_000;

/**
 * Run host.js once and return the result of the tool.
 * @param {HostRequest} request
 * @returns {Promise<unknown>}
 */
export async function callHost(request) {
  const { outcome, details } = await runHost(request);
  if (outcome.ok) return outcome.result;
  const { name, message, retryAfterMs } = outcome.error;
  throw new ForgeError(`${request.label} failed: ${message}`, {
    code: 'E_CAPABILITY_TOOL', details: { ...details, errorName: name, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
  });
}

/**
 * Run host.js once. An error of the tool is an outcome; only a process that gave none is an error here.
 * @param {HostRequest} request
 * @returns {Promise<{ outcome: Outcome, details: RunDetails }>}
 */
export async function runHost(request) {
  const { entry, label, tool, probe, input, workspace, timeoutMs, signal, hosts, replay } = request;
  // The permission model compares real paths, so a folder that is reached through a link has to be named by its own.
  const [dir, dataDir] = hosts ? [request.dir, request.dataDir].map((d) => fs.realpathSync(d)) : [request.dir, request.dataDir];
  let stdin;
  try {
    stdin = JSON.stringify({ dir, entry, tool, probe, input, context: { workspace, dataDir }, replay, hosts });
  } catch (err) {
    throw new ValidationError(`The input for ${label} cannot be sent as JSON: ${errorMessage(err)}`);
  }
  // Collected here instead of by runCommand: a chatty tool must not use up the room for the result line.
  let stdout = '';
  let stderr = '';
  const run = await runCommand({
    cmd: process.execPath,
    args: ['--max-old-space-size=512', ...(hosts ? fewRights(dir, dataDir, hosts.length > 0) : []), HOST_FILE],
    cwd: dir,
    // Not among the usual variables. Without it the process would not know that this computer is behind a proxy.
    env: hosts && process.env.NODE_USE_ENV_PROXY ? { NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY } : {},
    stdin,
    timeoutMs,
    signal,
    maxOutputBytes: 1_000,
    onOutput(chunk, stream) {
      if (stream === 'stderr') stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS);
      else stdout += chunk;
      if (stdout.length > MAX_RESULT_CHARS) {
        throw new ForgeError(`${label} produced more than ${MAX_RESULT_CHARS / 1024 / 1024} MB of output.`, {
          code: 'E_CAPABILITY_TOOL', details: { tool: label },
        });
      }
    },
  });
  if (run.spawnFailed) stderr = run.stderr;
  const details = { tool: label, exitCode: run.code, signal: run.signal, stderr };
  if (run.timedOut) throw new TimeoutError(`${label} did not finish within ${timeoutMs} ms and was stopped.`, details);

  const outcome = parseResult(stdout);
  if (!outcome) {
    const how = run.signal ? `was ended by ${run.signal}` : `exited with code ${run.code}`;
    const last = tail(stderr.trim(), 600);
    throw new ForgeError(`${label} ${how} without returning a result.${last ? ` Last output: ${last}` : ''}`, {
      code: 'E_CAPABILITY_TOOL', details,
    });
  }
  return { outcome, details };
}

/**
 * Node follows links that already lie in these folders. A capability has none that lead out: `copyDir` leaves them out
 * at installation, and the tool cannot make any.
 * @param {string} dir @param {string} dataDir @param {boolean} asksHosts @returns {string[]} arguments for Node
 */
function fewRights(dir, dataDir, asksHosts) {
  // Versions of Node that know this right (25 and later) refuse every connection without it.
  const connects = asksHosts && process.allowedNodeEnvironmentFlags.has('--allow-net');
  return [
    '--permission',
    ...[dir, dataDir, ...PROGRAM_DIRS].map((readable) => `--allow-fs-read=${readable}`),
    `--allow-fs-write=${dataDir}`,
    ...(connects ? ['--allow-net'] : []),
    // The database module of Node ignores the permission model and could open the database of AutoForge.
    '--no-experimental-sqlite',
    '--no-warnings', // about --permission, which would end up in the output of the tool
  ];
}

/**
 * Find the result line. Native code or grandchildren may have written other text to stdout around it.
 * @param {string} stdout
 * @returns {Outcome | null}
 */
function parseResult(stdout) {
  const start = stdout.lastIndexOf(RESULT_MARKER);
  if (start === -1) return null;
  const [line] = stdout.slice(start + RESULT_MARKER.length).split('\n', 1);
  const outcome = safeJsonParse(line, /** @type {any} */ (null));
  if (outcome?.ok === true) return outcome;
  return typeof outcome?.error?.message === 'string' ? outcome : null;
}

/** @param {string} text @param {number} max */
export function tail(text, max) {
  return text.length <= max ? text : `…${text.slice(-max)}`;
}
