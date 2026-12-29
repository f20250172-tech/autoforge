// @ts-check
/**
 * How far a deep research is, in numbers, while it goes on.
 *
 * Read from the results of its durable steps, whose names are fixed: so it is right after a restart as well, and the
 * run need not report anything.
 */
import { SIZES } from './shapes.js';

/**
 * @typedef {import('../../types.js').RunStep} RunStep
 * @typedef {import('../researcher.js').ResearchSize} ResearchSize
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 *
 * @typedef {object} Progress
 * @property {number} pagesRead
 * @property {{ asked: number, found: number } | null} points `found`: there is a statement about it, which may still be
 *   refused when it is checked; null before the plan is there
 * @property {{ used: number, most: number }} calls questions to the language model
 */

const PLAN = /^deep:plan(?::rest)?(?::again)?$/;
const PAGE = /^deep:(?:page|text):/;
const READ = /^deep:r\d+:read:\d+(?::again)?$/;
/** Several short entries of a register that were read in one call. */
const ENTRIES = /^deep:r\d+:entries:\d+(?::again)?$/;
const SECOND_LOOK = /^deep:again:read:\d+(?::again)?$/;

/**
 * @param {RunStep[]} steps
 * @param {ResearchSize} [size] an unknown one is refused by the run itself
 * @returns {Progress}
 */
export function progressOf(steps, size = 'medium') {
  const done = steps.filter(({ status }) => status === 'done');
  /** Of a question to the model: `result` is null when its answer could not be used. @param {RegExp} name */
  const answers = (name) => done.filter(({ key }) => name.test(key))
    .flatMap(({ result }) => /** @type {{ result?: any } | null} */ (result)?.result ?? []);
  const read = answers(READ);
  const together = answers(ENTRIES);
  const pagesRead = read.length + together.reduce((sum, { pages }) => sum + pages, 0);
  // A page that says something about the premise is read once more for the other points, but it is one page.
  const opened = done.filter(({ key, result }) => PAGE.test(key) && hasText(result)).length;
  // A plan that was made again after the premise replaces the first one.
  const brief = /** @type {Brief | undefined} */ (answers(PLAN).at(-1)?.brief);
  const wanted = brief?.parts.flatMap(({ slots }) => slots.map(({ id }) => id)) ?? [];
  const claims = /** @type {Claim[]} */ ([...read, ...together, ...answers(SECOND_LOOK)]
    .flatMap((answer) => answer.claims));
  const found = new Set(claims.map(({ slot }) => slot).filter((id) => wanted.includes(id)));
  return {
    pagesRead: Math.min(pagesRead, opened),
    points: brief ? { asked: wanted.length, found: found.size } : null,
    calls: { used: done.filter(({ result }) => isQuestion(result)).length, most: (SIZES[size] ?? SIZES.medium).calls },
  };
}

/** @param {any} result of the step that opened a page, or that took over the text a tool delivered */
const hasText = (result) => (typeof result === 'string' ? result !== ''
  // A page that was opened is the answer of a source; the text that a tool delivered was stored without one.
  : Boolean(result?.value?.sourceId ?? result?.sourceId));

/** Every question to the model leaves this behind, also one without an answer. @param {any} result */
const isQuestion = (result) => typeof result?.tooLong === 'boolean';
