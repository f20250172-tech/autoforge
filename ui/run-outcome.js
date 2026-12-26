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

/** The checks of a project found something wrong, which is more than something that is missing. @param {any} run */
const foundProblems = (run) => Boolean(run.input?.check) && run.output?.status === 'unverified' && !claimsChecks(run.output.status, run.output);

/** @param {any} run @returns {import('./status.js').StatusLabel} for its badge */
export function runOutcome(run) {
  const states = stepsOf(run).map(stepState);
  const kept = states.filter((state) => state === 'kept').length;
  if (states.length > kept) {
    if (kept > 0) return { label: `${kept} of ${states.length} steps kept`, tone: 'warn' };
    return states.every((state) => state === 'declined') ? { label: 'Not added', tone: 'neutral' } : { label: 'Not kept', tone: 'warn' };
  }
  if (run?.status === 'succeeded' && foundProblems(run)) return { label: 'Problems found', tone: 'warn' };
  return runStatus(run?.status);
}

const HEADLINES = { kept: 'Kept', declined: 'Not added', 'not kept': 'Not kept' };

/** @param {any} step @returns {string} "Kept: Order bread" */
export const stepHeadline = (step) => `${HEADLINES[stepState(step)]}: ${step.title || 'a step without a title'}`;

/** @param {any} run @returns {string} the outcome in one line for lists; '' when the badge says it all */
export function outcomeLine(run) {
  const steps = stepsOf(run);
  if (steps.length > 0) return steps.map(stepHeadline).join(' · ');
  if (run?.status !== 'succeeded' || !run.input?.check || !run.output?.status) return '';
  return `Result: ${projectStatus(run.output.status, run.output).label}`;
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
