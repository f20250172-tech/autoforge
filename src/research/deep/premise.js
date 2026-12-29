// @ts-check
/**
 * What a question takes for granted. "When did X do Y?" may ask about something that never happened, and then every
 * answer to it is wrong. So what is taken for granted gets a point of its own.
 */
import { languageOf } from './language.js';

/**
 * @typedef {import('./brief.js').Plan} Plan
 * @typedef {import('./brief.js').Wanted} Wanted
 * @typedef {import('./shapes.js').Slot} Slot
 */

/**
 * The part of the question that checks what it takes for granted, alone: it is looked up before the rest is planned.
 * @param {Plan} plan
 * @returns {Plan | null} null when nothing is taken for granted
 */
export function premiseFirst({ brief, queries, premises, packages, leads }) {
  const part = brief.parts.find(({ slots }) => slots.some(({ about }) => about === 'premise'));
  if (!part) return null;
  const ids = part.slots.map(({ id }) => id);
  return {
    brief: { ...brief, parts: [brief.parts[0], part] }, premises, packages, leads,
    queries: queries.filter(({ slots }) => slots.some((id) => ids.includes(id))),
  };
}

/** @type {Record<string, (premise: string) => string>} */
const IS_IT_TRUE = {
  en: (premise) => `whether it is true that “${premise}”, or what is true instead`,
  de: (premise) => `ob es stimmt, dass „${premise}“, oder was stattdessen gilt`,
};

/**
 * What the question takes for granted gets a point of its own, in the place of the one the plan may have for it. "Or
 * what is true instead": a reader who only looks for a confirmation finds nothing on a page that says otherwise.
 * @param {Wanted[]} wanted
 * @param {string[]} premises
 * @returns {Array<Wanted & Pick<Slot, 'about'>>}
 */
export function withPremises(wanted, premises) {
  if (premises.length === 0) return wanted;
  const planned = wanted.findIndex(({ kind, isFact }) => kind === 'yes or no' && !isFact);
  return [
    ...premises.map((premise) => /** @type {const} */ ({
      ask: (IS_IT_TRUE[languageOf(premise) ?? ''] ?? IS_IT_TRUE.en)(premise.replace(/[.\s]+$/, '')),
      kind: 'yes or no', about: 'premise',
    })),
    ...wanted.filter((_, i) => i !== planned),
  ];
}
