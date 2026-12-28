// @ts-check
/**
 * What came of a finished run that worked on a project: "Done" is only the end of the work, not its result. Pure, so
 * that the badge in every list and the page of the run say the same.
 */
import { claimsChecks, projectStatus, runStatus } from './status.js';

/** What the builder writes for a step that the person did not want; runs from before `declined` have only that. */
const SAID_NO = /\byou said no$/;

/** @param {any} run @returns {any[]} the steps that a person asked for, with what became of each; [] for every other run */
export function stepsOf(run) {
  const steps = run?.status === 'succeeded' ? run.output?.steps : undefined;
  return Array.isArray(steps) ? steps.filter((step) => step !== null && typeof step === 'object') : [];
}

/** @param {any} step @returns {'kept' | 'declined' | 'not kept'} */
export function stepState(step) {
  if (step.state === 'kept') return 'kept';
  return step.declined === true || SAID_NO.test(step.why ?? '') ? 'declined' : 'not kept';
}

/** Another run has stored the state of the project before this one came to its end, so this one stored nothing. @param {any} run @returns {boolean} */
export const isOvertaken = (run) => run?.status === 'succeeded' && run.output?.outdated === true;

/** The checks of a project found something wrong, which is more than something that is missing. @param {any} run */
const foundProblems = (run) => Boolean(run.input?.check) && !isOvertaken(run) && run.output?.status === 'unverified' && !claimsChecks(run.output.status, run.output);

/** The build of a tool came to its end, but the tool is not in AutoForge, so nothing can use it. @param {any} run @returns {boolean} */
const isNotInstalled = (run) => run?.status === 'succeeded' && run.input?.kind === 'capability' && run.input.install !== false && Boolean(run.output) && !run.output.capability?.installed;

/** @param {any} run @returns {import('./status.js').StatusLabel} for its badge */
export function runOutcome(run) {
  const states = stepsOf(run).map(stepState);
  const kept = states.filter((state) => state === 'kept').length;
  if (states.length > kept) {
    if (kept > 0) return { label: `${kept} of ${states.length} steps kept`, tone: 'warn' };
    return states.every((state) => state === 'declined') ? { label: 'Not added', tone: 'neutral' } : { label: 'Not kept', tone: 'warn' };
  }
  if (run?.status === 'succeeded' && foundProblems(run)) return { label: 'Problems found', tone: 'warn' };
  if (isNotInstalled(run)) return { label: 'Not installed', tone: 'warn' };
  return runStatus(run?.status);
}

const HEADLINES = { kept: 'Kept', declined: 'Not added', 'not kept': 'Not kept' };

/** @param {any} step @returns {string} "Kept: Order bread" */
export const stepHeadline = (step) => `${HEADLINES[stepState(step)]}: ${step.title || 'a step without a title'}`;

/** @param {any} run @returns {string} the outcome in one line for lists; '' when the badge says it all */
export function outcomeLine(run) {
  const steps = stepsOf(run).map(stepHeadline);
  if (isOvertaken(run)) return [...steps, 'Another run has stored the state of the project since'].join(' · ');
  if (steps.length > 0) return steps.join(' · ');
  if (isNotInstalled(run)) return 'The tool was built, but not installed. The report of the project says why.';
  if (run?.status !== 'succeeded' || !run.input?.check || !run.output?.status) return '';
  return `Result: ${projectStatus(run.output.status, run.output).label}`;
}

const STANDS_STILL = ['cancelled', 'failed', 'waiting_human', 'waiting_quota', 'sleeping', 'paused'];

/**
 * What a run that has not come to its end has moved into the project before that. It is there whatever becomes of the run.
 * @param {any} run @param {any} project of the run
 * @returns {{ features: string[], open: string[] } | null} `features`: "F2 Orders", empty when only their number is known;
 *   `open`: the known problems of the project; null when the run has moved nothing in, or works or is done
 */
export function movedIn(run, project) {
  const growth = project?.summary?.growth;
  if (run?.kind !== 'build' || !STANDS_STILL.includes(run.status) || !growth || project.status === 'archived') return null;
  const features = (growth.features ?? []).filter((/** @type {any} */ f) => f.state === 'kept' && f.run === run.id).map((/** @type {any} */ f) => `${f.id} ${f.title}`);
  return features.length === 0 && growth.versionBy !== run.id ? null : { features, open: project.summary.knownIssues ?? [] };
}

/**
 * The wish that a kept step was started for, as long as it is on the list of what is not built.
 * @param {any} step @param {any} project @returns {{ quote: string, why: string, unmet: number } | null} `unmet`: its place there
 */
export function wishOnList(step, project) {
  const unmet = step.wishStays ? (project?.summary?.growth?.unmet ?? []).findIndex((/** @type {any} */ entry) => entry.quote === step.wishStays.quote) : -1;
  return unmet < 0 ? null : { ...step.wishStays, unmet };
}

/**
 * Whether the server or the builder refused to go on with this run, because the project is not what it was when the run
 * began or because another run works on it. Trying again cannot help then; a new step can.
 * @param {any} error stored with a failed run, or the answer to "Try again"
 */
export const isRefusal = (error) => error?.code === 'E_CONFLICT' || error?.code === 'E_PROJECT_CHANGED';

/**
 * How to ask for the same work again in a run of its own.
 * @param {any} run @returns {{ to: 'steps' | 'check', body: any } | null} null when it cannot be asked for
 *   again. A wish that was picked by its place in a list goes with its words: the server refuses when they are not there now
 */
export function freshStart(run) {
  const { step, check } = run?.input ?? {};
  if (check) return { to: 'check', body: {} };
  if (step?.missing) return { to: 'steps', body: { missing: true } };
  if (!step?.wish) return null; // without its words nobody knows which wish the place meant
  return { to: 'steps', body: step.unmet === undefined ? { wish: step.wish } : { unmet: step.unmet, quote: step.wish } };
}
