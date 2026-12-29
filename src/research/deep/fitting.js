// @ts-check
/**
 * What an entry of a register or of a site for code can say anything about.
 *
 * Such an entry looks like an answer to every question: it has a name, a licence and a day. So it is asked only what it
 * can know, about the thing that it is about.
 */
import { isOfKind } from './leads.js';
import { homesOf, isForRegister, isNameOf, ownNameOf, packagesAskedFor, saysNothing } from './names.js';
import { slotsOf } from './study.js';

/** @typedef {import('./study.js').Study} Study */

/**
 * The open points about which a candidate can say nothing. They count as looked for there.
 * @param {Study} study
 * @param {Entry} candidate
 * @param {Map<string, string>} [homes]
 * @returns {string[]}
 */
export function notFor(study, candidate, homes = homesOf(study)) {
  const canBeOne = isOneOfThem(study, candidate, homes);
  // What another page has put on the list is a thing whose licence and age are wanted from here.
  const isListed = canBeOne || study.claims.some(({ thing = '' }) => isNameOf(thing, candidate));
  return slotsOf(study).filter(({ ask: wanted, of, kind }) => (kind === 'list' && !canBeOne)
    || saysNothing(candidate, wanted, { packages: study.packages, homes })
    || (of !== undefined && (!isListed || isForRegister(candidate, wanted, homes)))).map(({ id }) => id);
}

/**
 * Whether an entry of a register or of a site for code can put its thing on the list. A search there also finds what
 * only mentions a word, and a model that is asked for names takes every one. So the entry has to say something about
 * the kind of thing, and where packages are asked for, a project is one when the register knows it.
 * @param {Study} study
 * @param {Entry} entry
 * @param {Map<string, string>} homes
 *
 * @typedef {{ kind: string, title: string, snippet: string, text?: string }} Entry
 */
function isOneOfThem(study, entry, homes) {
  if (entry.kind !== 'repository' && entry.kind !== 'package') return true;
  if (!isOfKind(study, entry)) return false;
  if (entry.kind === 'package' || packagesAskedFor(study.brief.question) === '') return true;
  // As long as no register has told anything, nobody knows it.
  return homes.size === 0 || [...homes.values()].includes(ownNameOf(entry).toLowerCase());
}
