// @ts-check
/** Why sources do not agree, where the fields of the claims do not tell it. */
import { callsLeft } from './budget.js';
import { factsIn } from './facts.js';
import { languageOf } from './language.js';
import { askModel, lineOf, listIn } from './model.js';
import { frameOf } from './phrases.js';
import { conflictPrompt } from './prompts.js';
import { pagesOf, slotsOf } from './study.js';

/**
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Conflict} Conflict
 * @typedef {import('./study.js').Study} Study
 */

const MOST = 6;

/**
 * Puts all open disagreements to the model in one call. It only chooses one of a few reasons, and the program writes
 * the sentence: a sentence of the model could hold a reason that nobody can check. Without a choice, or with one that
 * the claims cannot bear, the report says that the reason is not known.
 * @param {Study} study
 * @param {Conflict[]} conflicts
 * @param {ClaimGroup[]} groups
 * @returns {Promise<Conflict[]>}
 */
export async function explainConflicts(study, conflicts, groups) {
  const { brief, desk, claims } = study;
  const pages = pagesOf(study);
  const open = conflicts.filter(({ likely }) => likely === 'open').slice(0, MOST);
  if (open.length === 0 || callsLeft(desk.budget, 'check') === 0) return conflicts;
  const slots = slotsOf(study);
  const slotOf = (/** @type {Conflict} */ { slot }) => slots.find(({ id }) => id === slot);
  const sides = open.map(({ groups: ids }) => groups.filter(({ id }) => ids.includes(id))
    .flatMap(({ lead }) => claims.find(({ id }) => id === lead) ?? [])
    .map(({ id, text, page, year = '' }) => {
      const { title = '', date = null } = pages.find((candidate) => candidate.id === page) ?? {};
      return { id, claim: text, title, date: date ?? '', year };
    }));
  const reasons = await askModel(desk, {
    key: 'deep:conflicts', stage: 'check', role: 'review', purpose: 'research.deep.conflicts', percent: 84, tries: 1,
    doing: 'Looking why sources do not agree',
    prompt: () => conflictPrompt(brief.question, open.map((conflict, i) => ({
      ask: slotOf(conflict)?.ask ?? conflict.slot,
      sides: sides[i].map(({ id, claim, title, date, year }) => ({
        id, claim, from: [title, date && `published ${date}`, year && `about ${year}`].filter(Boolean).join(', '),
      })),
    }))),
    use: (value) => {
      const answers = listIn(value, 'disagreements');
      return answers && open.map((_, i) => lineOf(answers.find(({ number }) => Number(number) === i + 1)?.reason));
    },
  });
  if (!reasons) return conflicts;
  const { maybe } = frameOf(languageOf(brief.question)).disagree;
  return conflicts.map((conflict) => {
    const i = open.indexOf(conflict);
    const reason = reasons[i] ?? '';
    if (i < 0 || !Object.hasOwn(maybe, reason)) return conflict;
    // Where a date is asked for, two dates are the disagreement and not its reason.
    if (reason === 'other time' && (slotOf(conflict)?.kind === 'date' || !haveOwnTimes(sides[i]))) return conflict;
    return { ...conflict, sentence: maybe[/** @type {keyof typeof maybe} */ (reason)] };
  });
}

/**
 * Whether the sides can be about different times at all: every one has a time, and they are not all the same.
 * @param {Array<{ claim: string, date: string, year: string }>} sides
 */
function haveOwnTimes(sides) {
  const times = sides.map(({ claim, date, year }) =>
    year || factsIn(claim).dates.map((found) => found.year || '').find(Boolean) || date.slice(0, 4));
  return times.every(Boolean) && new Set(times.map(String)).size > 1;
}
