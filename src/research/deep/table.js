// @ts-check
/**
 * "Find all of…" is answered by a table: one row for each thing, one column for each fact that was asked for.
 *
 * It is made of checked claims by code, so nothing can be added or lost on the way. What was asked and is not known is
 * said in its cell: an empty place looks as if nobody had looked. What was found and is not counted stands below the
 * table with the reason, so that a reader who knows it does not think it was overlooked.
 */
import { shortAnswer, statementIn, yearOf } from './cells.js';
import { ACTIVE_MONTHS, conditionOf, isShownByDate } from './conditions.js';
import { readableDate } from './facts.js';
import { languageOf } from './language.js';
import { ownNameOf } from './names.js';
import { safeText } from './safe-text.js';
import { listOf, sortRows } from './things.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ReportInput} ReportInput
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {import('./phrases.js').Phrases} Phrases
 * @typedef {import('./things.js').Cell} Cell
 */

/** In one cell. More of them stand in the evidence. */
const MOST_ANSWERS = 3;
const MOST_TEXTS = 3;
const MARKS = 2;
const MOST_NAMES = 4;

/** @param {Slot} slot the head of its column */
const labelOf = ({ label, ask }) => label ?? ask;

/**
 * @param {ReportInput} input
 * @param {import('./marks.js').Citer} citer
 * @param {Phrases} phrases
 * @returns {string[]} the lines of the table with its heading; none when no list was asked for or found
 */
export function tableLines({ brief, groups, claims, pages }, citer, { list, lang: frame }) {
  const asked = listOf(brief);
  const { rows, leftOut } = sortRows(brief, groups, claims, pages);
  if (!asked || rows.length + leftOut.length === 0) return [];
  const lang = languageOf(brief.question);
  const known = (/** @type {string[]} */ ids) => ids.flatMap((id) => claims.find((claim) => claim.id === id) ?? []);
  const textsOf = (/** @type {string[]} */ ids) => [...new Set(known(ids).map((claim) => statementIn(claim, lang)))]
    .slice(0, MOST_TEXTS).map(safeText).join(' ');
  // What is known of nothing is said once, below the answer.
  const facts = asked.facts.filter(({ id }) => rows.some(({ cells }) => cells.has(id)));
  const lines = rows.map(({ name, claims: ids, cells }) => {
    const naming = groups.filter(({ claims: own }) => own.some((id) => ids.includes(id)));
    /** @type {CellInput} */
    const input = { known, citer, list, lang, brief, thing: name, pages };
    return `| ${[
      facts.length > 0 ? `${safeText(name)} ${citer.mark(ids, MARKS)}` : safeText(name),
      ...facts.map((slot) => cellOf(slot, cells.get(slot.id), input)),
      ...(facts.length > 0 ? [] : [`${textsOf(ids)} ${citer.mark(ids)}`]),
      Math.max(...naming.map(({ origins }) => origins)),
    ].join(' | ')} |`;
  });
  const head = [list.name, ...(facts.length > 0 ? facts.map(labelOf) : [list.says]), list.origins];
  const table = rows.length === 0 ? []
    : [`| ${head.map(safeText).join(' | ')} |`, `|${'---|'.repeat(head.length)}`, ...lines, ''];
  const others = leftOut.map(({ name, claims: ids, why, condition, date, state }) => {
    // Whatever a source says about it stands there in its words. The rest is what the program worked out.
    const reason = why === 'old' ? list.old(safeText(condition), readableDate(date, frame))
      : state !== '' ? list.ended(safeText(condition), list.states[state]) : textsOf(ids);
    return `- ${safeText(name)}: ${reason} ${citer.mark(ids, MARKS)}`;
  });
  const ended = rows.flatMap(({ name, ended: own }) =>
    (own ? [`${safeText(name)} (${list.states[own.state]}) ${citer.mark(own.claims, MARKS)}`] : []));
  return [
    `## ${list.heading(rows.length)}`, '', ...table,
    [
      ...demandsOf(brief, asked.facts, rows, list), ended.length > 0 && list.stillListed(ended.join('; ')),
      rows.length > 0 && list.more,
    ].filter(Boolean).join(' '),
    ...(others.length > 0 ? ['', list.notCounted(others.length), '', ...others] : []),
  ];
}

/**
 * How the program read what the question demands of every row, and for which rows nobody can tell.
 * @param {ReportInput['brief']} brief
 * @param {Slot[]} facts
 * @param {import('./things.js').Row[]} rows
 * @param {Phrases['list']} list
 */
function demandsOf({ question }, facts, rows, list) {
  return facts.flatMap((slot) => {
    const condition = conditionOf(slot, question);
    if (condition === '') return [];
    // Also where a statement stands in the cell: "Quillpad shows ads" beside a "yes" to "free of ads" decides nothing.
    const open = rows.filter(({ open: ids }) => ids.includes(slot.id)).map(({ name }) => safeText(name));
    const more = open.length > MOST_NAMES ? `, +${open.length - MOST_NAMES}` : '';
    return [
      ...(isShownByDate(condition) && slot.kind === 'date' ? [list.limit(safeText(condition), ACTIVE_MONTHS)] : []),
      ...(open.length > 0 ? [list.untold(safeText(condition), open.slice(0, MOST_NAMES).join(', ') + more)] : []),
    ];
  });
}

/**
 * @typedef {{ known: (ids: string[]) => Claim[], citer: import('./marks.js').Citer, list: Phrases['list'],
 *   lang: string | null, brief: ReportInput['brief'], thing: string, pages: ReportInput['pages'] }} CellInput `thing`:
 *   the name of the row
 *
 * @param {Slot} slot
 * @param {Cell | undefined} cell
 * @param {CellInput} input
 */
function cellOf(slot, cell, { known, citer, list, lang, brief, thing, pages }) {
  if (!cell) return list.gap;
  if (cell.groups.length === 0) {
    return cell.claims.map((id) => `${safeText(statementIn(known([id])[0], lang))} ${citer.mark([id])}`).join(' ');
  }
  // Two sources that do not agree both stand there.
  /** @type {Map<string, string[]>} */
  const answers = new Map();
  for (const { lead, claims: ids } of cell.groups.toSorted((a, b) => b.origins - a.origins)) {
    const [claim] = known([lead]);
    const isEntry = pages.some((page) => page.id === claim.page && ownNameOf(page) !== '');
    const short = shortAnswer(claim, { slot, brief, thing, isEntry });
    const answer = safeText(short === '' ? statementIn(claim, lang) : short + yearOf(claim, lang));
    answers.set(answer, [...answers.get(answer) ?? [], ...ids]);
  }
  return [...answers].slice(0, MOST_ANSWERS).map(([answer, ids]) => `${answer} ${citer.mark(ids, MARKS)}`).join('; ');
}

/**
 * What was asked for each thing and is not known for some: "Licence (Zola, Hugo)".
 * @param {ReportInput} input
 * @returns {string[]} nothing for a fact that is known of no thing at all
 */
export function gapsOf({ brief, coverage }) {
  return (listOf(brief)?.facts ?? []).flatMap((slot) => {
    const { without = [], state = 'empty' } = coverage.find((one) => one.slot === slot.id) ?? {};
    if (without.length === 0 || state === 'empty') return [];
    const more = without.length > MOST_NAMES ? `, +${without.length - MOST_NAMES}` : '';
    return safeText(`${labelOf(slot)} (${without.slice(0, MOST_NAMES).join(', ')}${more})`);
  });
}
