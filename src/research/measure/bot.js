// @ts-check
/** The research bot as a measurement sees it: which version it is, and one research from start to end. */
import fs from 'node:fs';
import path from 'node:path';
import { CancelledError, ForgeError } from '../../core/errors.js';
import { TERMINAL_RUN_STATUSES } from '../../core/schema.js';
import { getSetting } from '../../core/settings.js';
import { sha256, sleep } from '../../core/util.js';
import { runOutput } from './run-output.js';

/**
 * @typedef {import('./code-checks.js').Handover} Handover
 * @typedef {import('./folder.js').Bot} Bot
 * @typedef {import('./folder.js').Size} Size
 * @typedef {import('../../types.js').Services} Services
 *
 * @typedef {{ output: Handover } | { problem: string, code?: string }} Ending `problem`: it ended without a report;
 *   `code` of the error behind it
 *
 * @typedef {{ signal?: AbortSignal, onWait?: (until: number, why?: string) => void,
 *   onStep?: (percent: number) => void }} Patience `onWait`: no model can answer before then; `why` in the words of the
 *   router. `onStep`: how much of the research is done
 */

/**
 * Which version is measured. When it changes half way, the reports before and after belong to different bots. The
 * router and the core count as well: how often a model is asked again decides what the bot can do.
 * @param {Services} services of the person
 * @param {string} version of AutoForge
 * @returns {Bot}
 */
export function describeBot({ paths, settings, capabilities }, version) {
  const tools = capabilities.list().filter(({ status, manifest }) => status === 'active'
    && (manifest.tools ?? []).some(({ offers }) => offers)).map(({ name, version: number }) => `${name} ${number}`);
  const routes = getSetting(settings, 'llm.routes');
  const models = Object.entries(routes).flatMap(([role, list]) => list.map((route) => (
    `${role}: ${route.provider}/${route.model}`)));
  const code = codeOf(path.join(paths.root, 'src'), (file) => (
    /^(research|llm|core)\//.test(file) && !file.startsWith(MEASURING)));
  return { version, code, tools: tools.sort(), models };
}

const MEASURING = 'research/measure/';

/**
 * Which program measures. Another text for the judge or another price of a mistake gives other points for the same
 * report, so those must not be mixed.
 * @param {{ paths: Pick<Services['paths'], 'root'> }} services
 * @returns {string}
 */
export const describeMeasuring = ({ paths }) => (
  codeOf(path.join(paths.root, 'src'), (file) => file.startsWith(MEASURING)));

/** @param {string} dir @param {(file: string) => boolean} isMeant @returns {string} the same for the same files */
function codeOf(dir, isMeant) {
  if (!fs.existsSync(dir)) return '';
  const files = fs.readdirSync(dir, { recursive: true }).map((file) => String(file).replaceAll(path.sep, '/'))
    .filter((file) => file.endsWith('.js') && isMeant(file)).sort();
  // Line ends depend on the system that the repository was copied to.
  const texts = files.map((file) => fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('\r\n', '\n'));
  return sha256(files.map((file, i) => `${file}\n${texts[i]}`).join('\n')).slice(0, 12);
}

/**
 * @param {Services} services of the measuring home
 * @param {{ question: string, size: Size, name: string }} task `name`: a collection of its own for each research, so
 *   that none can read the pages of another
 * @returns {string} id of the run
 */
export function startResearch({ engine }, { question, size, name }) {
  return engine.createRun({
    kind: 'research', title: 'Measurement', trigger: 'cli', input: { question, depth: 'deep', size, collection: name },
  }).id;
}

/**
 * Works on a research until it ends, also over many days of waiting for free models.
 * @param {Services} services of the measuring home
 * @param {string} runId
 * @param {Patience} [patience]
 * @returns {Promise<Ending>}
 */
export async function finishResearch({ engine, research, db, clock, bus }, runId, { signal, onWait, onStep } = {}) {
  // The run goes back into the queue, and the next start goes on with the step where it was.
  const stop = () => void engine.shutdown();
  signal?.addEventListener('abort', stop, { once: true });
  // Only the number: the words of a step name what it searches for, also for a question that is kept back.
  const stopListening = bus.on('run.progress', (_topic, { runId: id, progress }) => {
    const { percent } = /** @type {{ percent?: number }} */ (progress);
    if (id === runId && percent !== undefined) onStep?.(percent);
  });
  try {
    for (;;) {
      if (signal?.aborted) throw new CancelledError('The measurement was stopped.');
      const run = await engine.runToCompletion(runId, { waitForTimers: false });
      if (run.status === 'succeeded') {
        return { output: runOutput(/** @type {any} */ (run), { research, db }) };
      }
      if (TERMINAL_RUN_STATUSES.includes(/** @type {any} */ (run.status))) {
        const { message = 'The research ended without a report.', code } = run.error ?? {};
        return { problem: message, code };
      }
      if (!signal?.aborted && ['waiting_human', 'paused', 'running'].includes(run.status)) {
        throw new ForgeError(`The research ${runId} is ${run.status}, which cannot happen in a measurement.`);
      }
      const until = run.wakeAt ?? 0;
      if (until > clock.now()) await waitUntil(until, clock, { signal, onWait });
    }
  } finally {
    stopListening();
    signal?.removeEventListener('abort', stop);
  }
}

/** A computer that slept in between has a clock that jumps, so nobody waits for hours in one piece. */
const LOOK_AT_THE_CLOCK_MS = 30_000;

/**
 * @param {number} until
 * @param {import('../../types.js').Clock} clock
 * @param {Patience & { why?: string }} [patience]
 */
export async function waitUntil(until, clock, { signal, onWait, why } = {}) {
  onWait?.(until, why);
  while (clock.now() < until) await sleep(Math.min(until - clock.now(), LOOK_AT_THE_CLOCK_MS), signal);
}
