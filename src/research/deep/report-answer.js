// @ts-check
/**
 * The answer at the top of a report, with what a reader has to know before it and after it. Many read nothing else.
 */
import { claimAsSentence, readerOf } from './claim-words.js';
import { asksForChoice, judges } from './judgement.js';
import { isOwnEntry, isPremiseOpen, isUnansweredBut } from './own-entry.js';
import { toolName } from './phrases.js';
import { safeText } from './safe-text.js';
import { BASE, READER } from './sources.js';
import { gapsOf } from './table.js';
import { listOf, sortRows } from './things.js';

/**
 * @typedef {import('./coverage.js').State} State
 * @typedef {import('./marks.js').Citer} Citer
 * @typedef {import('./phrases.js').Phrases} Phrases
 * @typedef {import('./shapes.js').ReportInput} ReportInput
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 * @typedef {(point: { slot: string }) => string} Ask what is looked for, by the id of the slot
 */

/**
 * Only sentences that rest on something. What stands on an old page gets its year, whoever wrote the sentence.
 * @param {WrittenSentence[]} sentences
 * @param {Citer} citer
 * @param {ReportInput} input
 * @param {Phrases} phrases
 * @returns {string}
 */
export const paragraph = (sentences, citer, { claims }, { asOf }) => sentences.map((sentence) => {
  const own = claims.filter(({ id }) => sentence.claims.includes(id));
  const years = own.flatMap(({ asOf: year }) => year ?? []).toSorted();
  const newest = years.at(-1) ?? '';
  if (newest === '' || years.some((year) => sentence.text.includes(year))) return citer.sentence(sentence);
  const [, body, end] = /^(.*?)([.!?]?)$/s.exec(sentence.text.trim()) ?? [];
  return citer.sentence({ ...sentence, text: `${body}${asOf(newest, years.length < own.length)}${end}` });
}).filter(Boolean).join(' ');

/**
 * The sources that were to be searched and gave no answer at all. "Nothing was found" would be wrong about them.
 * @param {ReportInput} input
 * @param {Phrases} phrases
 * @returns {{ silent: string[], isAll: boolean }} `isAll`: nothing could be searched
 */
export function silentSources({ run: { sources } }, phrases) {
  const asked = sources.filter(({ tool }) => tool !== BASE && tool !== READER);
  // One that had no time for any search was not asked either.
  const silent = asked.filter(({ problem, results, calls, skipped = 0 }) =>
    results === 0 && (problem !== '' || (calls === 0 && skipped > 0))).map(({ title }) => toolName(phrases, title));
  return { silent, isAll: silent.length > 0 && silent.length === asked.length };
}

/**
 * How many of the pages that the search gave could not be read. "Nothing was found" would be wrong about them too.
 * @param {ReportInput} input
 */
export const unread = ({ pages, run }) =>
  new Set(run.failed.map(({ url }) => url).filter((url) => !pages.some((page) => page.url === url))).size;

/** Points of the plan that nobody looked for, because there were too many. @param {ReportInput} input */
export const cutIn = ({ brief }) => brief.leftOut ?? [];

/** @param {ReportInput} input @param {Citer} citer @param {Ask} ask @param {Phrases} phrases @returns {string[]} */
export function answerLines(input, citer, ask, phrases) {
  const { answer, groups, claims, brief, pages } = input;
  // What an entry says beside an answer is a paragraph of its own: a reader compares the two.
  const states = input.coverage;
  const own = new Set(claims.filter(isOwnEntry).map(({ id }) => id));
  const isOwn = (/** @type {WrittenSentence} */ sentence) => own.size > 0 && sentence.claims.every((id) => own.has(id));
  const isBeside = !isUnansweredBut(brief, states) && answer.some(isOwn) && !answer.every(isOwn);
  const written = paragraph(isBeside ? answer.filter((one) => !isOwn(one)) : answer, citer, input, phrases);
  const beside = isBeside
    ? ['', phrases.answer.beside, '', paragraph(answer.filter(isOwn), citer, input, phrases)] : [];
  const judgement = judgementLines(input, phrases);
  const opening = openingOf(input, ask, phrases);
  if (written !== '') {
    return [...(opening ? [opening, ''] : []), written, ...beside, ...judgement, '', reservation(input, ask, phrases)];
  }
  if (groups.length === 0) {
    const { silent, isAll } = silentSources(input, phrases);
    const names = listed(silent.map(safeText), phrases.and);
    if (isAll) return [phrases.answer.notSearched(names)];
    const lost = unread(input);
    return [[
      pages.length === 0 && lost > 0 ? phrases.answer.noneRead(lost) : phrases.answer.none,
      pages.length > 0 && lost > 0 && phrases.answer.unread(lost),
      silent.length > 0 && phrases.answer.partly(names),
    ].filter(Boolean).join(' ')];
  }
  const reader = readerOf(brief.question, pages);
  const lines = groups.flatMap(({ lead }) => claims.find(({ id }) => id === lead) ?? [])
    .map((claim) => claimAsSentence(claim, reader))
    .map((sentence) => paragraph([sentence], citer, input, phrases)).filter(Boolean).map((line) => `- ${line}`);
  return [opening || phrases.answer.bare, '', ...lines, ...judgement, '', reservation(input, ask, phrases)];
}

/** Of a question for yes or no, the points that got neither. @param {ReportInput} input */
const undecidedIn = ({ coverage }) =>
  coverage.filter(({ key, undecided }) => key && undecided === true);

/**
 * What a reader has to know before the first statement: that it is not the answer. Statements about the thing that was
 * asked for, without this line, are taken for the answer.
 * @param {ReportInput} input
 * @param {Ask} ask
 * @param {Phrases} phrases
 * @returns {string} '' when the statements answer the question
 */
function openingOf(input, ask, { answer, list }) {
  const { brief, coverage, claims, pages } = input;
  const states = coverage;
  const entries = claims.filter(isOwnEntry);
  const planned = states.filter((state) => state.key);
  if (entries.length > 0 && isUnansweredBut(brief, states)) {
    // "Nothing says so" would be wrong beside an entry that speaks of an end itself.
    const hasState = entries.some(({ isQuote }) => isQuote);
    if (hasState) return answer.onlyState;
    if (isPremiseOpen(brief, states)) return answer.nothingSays;
    return planned.some(({ undecided }) => undecided) ? answer.open('') : answer.onlyEntry;
  }
  const undecided = undecidedIn(input);
  if (undecided.length > 0 && undecided.length === planned.filter(({ state }) => state !== 'empty').length) {
    return answer.open('');
  }
  const things = listOf(brief)?.things;
  if (things && sortRows(brief, input.groups, claims, pages).rows.length === 0
    && !input.groups.some(({ slot }) => slot === things.id)) return list.unnamed(safeText(ask({ slot: things.id })));
  return '';
}

/**
 * Whoever asks for the better choice has to be told that the facts above are none.
 * @param {ReportInput} input
 * @param {Phrases} phrases
 * @returns {string[]}
 */
function judgementLines({ answer, brief, claims }, phrases) {
  if (!asksForChoice(brief.question)) return [];
  const used = new Set(answer.flatMap(({ claims: ids }) => ids));
  return ['', phrases.answer.judgement(claims.some(({ id, text }) => used.has(id) && judges(text)))];
}

/**
 * Many readers read the answer only, so what is weak in it has to stand there too.
 * @param {ReportInput} input
 * @param {Ask} ask
 * @param {Phrases} phrases
 */
function reservation(input, ask, phrases) {
  const { answer, and } = phrases;
  const { conflicts, coverage } = input;
  const points = (/** @type {(state: State) => boolean} */ matter) =>
    listed(coverage.filter((state) => state.key && matter(state)).map((state) => `“${safeText(ask(state))}”`), and);
  const parts = coverage.flatMap(({ key, lacks }) => (key && lacks ? lacks.parts : []))
    .map((part) => `“${safeText(part)}”`);
  const empty = coverage.filter(({ state, key }) => key && state === 'empty')
    .map((state) => `“${safeText(ask(state))}”`);
  const missing = listed([...empty, ...parts], and);
  // Of a point with several parts the found ones may be certain, and what is missing is named above.
  const thin = points(({ state, lacks, undecided }) => state === 'thin' && !lacks?.isSure && !undecided);
  // When the whole question stayed open, the first line said it.
  const undecided = undecidedIn(input);
  const isAllOpen = undecided.length === coverage.filter(({ key, state }) => key && state !== 'empty').length;
  const open = isAllOpen ? '' : points((state) => state.undecided === true);
  const cut = listed(cutIn(input).map((point) => `“${safeText(point)}”`), and);
  const disputed = points(({ slot }) =>
    conflicts.some((conflict) => conflict.slot === slot && conflict.likely === 'open'));
  const gaps = gapsOf(input);
  const { silent, isAll } = silentSources(input, phrases);
  // Where something is missing, it matters that a source could not be asked.
  const hasGaps = missing !== '' || gaps.length > 0;
  const isPartly = isAll || (silent.length > 0 && hasGaps);
  const lost = unread(input);
  const notes = [
    missing && answer.empty(missing), gaps.length > 0 && answer.gaps(gaps),
    isPartly && answer.partly(listed(silent.map(safeText), and)), hasGaps && lost > 0 && answer.unread(lost),
    open && answer.open(open), cut && answer.cut(cut), thin && answer.thin(thin), disputed && answer.disputed(disputed),
  ].filter(Boolean);
  return notes.length === 0 ? '' : `**${answer.note}** ${notes.join(' ')}`;
}

/** @param {string[]} items "a", "a and b", "a, b and c" @param {string} and */
export const listed = (items, and) =>
  (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}`);
