// @ts-check
/**
 * Which whole units a page is made of: headings, list points, rows of a table, lines of code and paragraphs.
 *
 * Whoever quotes whole units and leaves whole units out changes no sentence, however short the units are: "Dose [...]
 * 5 mg" is honest when "Dose" is a heading and "5 mg" a point below it. It is not when another heading stands between
 * them. So every unit also knows what it stands under.
 */

import { LEVEL, linesOf } from './lines.js';

/**
 * @typedef {import('./lines.js').Kind} Kind
 *
 * @typedef {object} Unit
 * @property {Kind} kind
 * @property {number} level a unit stands under the last one before it that has a smaller level
 * @property {number} start place in the normal form of the page
 * @property {number} end
 * @property {Unit | null} under the heading, the label or the point that it belongs to
 *
 * @typedef {{ units: Unit[], ends: Set<number> }} Structure `ends`: where a unit ends, or a line of running text that
 *   is not wrapped
 */

/**
 * What names the things below it, and which units end that.
 * @type {Partial<Record<Kind, Kind[]>>}
 */
const REPLACED_BY = { heading: ['heading'], label: ['heading', 'label'], head: ['head'] };
const OPEN_LINK = /\[[^\]]*$|\]\([^)\s]*$/;
const MOST_LINES_OF_A_LINK = 5;

/**
 * The units, by their places in the normal form of the page.
 * @param {{ text: string, blocks: number[], raws: string[], written: string }} form
 * @param {(raw: string) => string} normal gives the normal form of a part
 * @returns {Structure}
 */
export function divide({ text, blocks, raws, written }, normal) {
  /** @type {Array<Omit<Unit, 'under'>>} */
  const units = [];
  const ends = new Set();
  const state = { fence: '' };
  raws.forEach((raw, i) => {
    let at = blocks[i];
    const stop = (blocks[i + 1] ?? text.length + 1) - 1;
    const lines = linesOf(raw, state);
    for (let from = 0, to = 1; to <= lines.length; to += 1) {
      const { kind, level, goesOn } = lines[from];
      const whole = lines.slice(from, to).map((line) => line.raw).join('\n');
      // Only together with its second line a link has the same normal form as on the page.
      if (OPEN_LINK.test(whole) && to < lines.length && to - from < MOST_LINES_OF_A_LINK) continue;
      const part = normal(whole);
      const start = text[at] === ' ' ? at + 1 : at;
      if (!text.startsWith(part, start)) {
        units.push({ kind: 'text', level, start, end: stop });
        break;
      }
      from = to;
      if (part === '') continue;
      at = start + part.length;
      const last = units.at(-1);
      if (goesOn && last) last.end = at;
      else if (kind !== 'rule') units.push({ kind, level, start, end: at });
      if (lines[to - 1].kind === 'label') takeLabelOut(units, lines[to - 1].level, written);
      if (lines[to - 1].isEnd) ends.add(at);
    }
    ends.add(stop);
  });
  return { units: withParents(units), ends };
}

/**
 * "Version 4 is ready. These systems are supported:" Only the last sentence is the label of the list below.
 * @param {Array<Omit<Unit, 'under'>>} units the last one ends with the label, is changed
 * @param {number} level @param {string} written the text with its capital letters
 */
function takeLabelOut(units, level, written) {
  const last = units[units.length - 1];
  let from = last.end - 1;
  while (from > last.start && !(written[from] === ' ' && isSentenceEnd(written, from))) from -= 1;
  if (from <= last.start) Object.assign(last, { kind: 'label', level });
  else {
    units.push({ kind: 'label', level, start: from + 1, end: last.end });
    Object.assign(last, { kind: 'text', level: level === LEVEL.label ? LEVEL.text : level, end: from });
  }
}

/**
 * Finds for each unit what it stands under.
 * @param {Array<Omit<Unit, 'under'>>} units in the order of the page
 * @returns {Unit[]}
 */
function withParents(units) {
  /** @type {Unit[]} */
  let above = [];
  return units.map((unit, i) => {
    // A paragraph behind a list is no longer about the label over the list.
    const isBehindList = unit.level === LEVEL.text && (isInList(above.at(-1)) || units[i - 1]?.kind === 'fact');
    above = above.filter(({ kind, level }) => level < unit.level && !(isBehindList && kind === 'label'));
    /** @type {Unit} */
    const placed = { ...unit, under: above.at(-1) ?? null };
    if (unit.kind in REPLACED_BY || unit.kind === 'point') above.push(placed);
    return placed;
  });
}

/**
 * Whether each piece stands under the heading that the quotation shows for it. "Side effects [...] Headache" is not
 * fair when "Headache" stands under another heading, "What it helps against", that the quotation leaves out.
 *
 * Two sentences may come from two sections. A short piece may not, because it says too little without its heading.
 * @param {Unit[]} units of the page
 * @param {Array<{ start: number, end: number, isShort: boolean }>} pieces of the quotation, in order
 * @returns {boolean}
 */
export function namesHeadings(units, pieces) {
  const under = pieces.map(({ start }) => {
    const unit = unitAt(units, start);
    // "Windows: It is hard. See the wiki." The second sentence of a point stands under the first.
    return [...(unit?.kind === 'point' && unit.start < start ? [unit] : []), ...headingsOver(unit)];
  });
  const quoted = pieces.map((piece) => unitsOf(units, piece));
  return pieces.every((piece, i) => {
    const unit = unitAt(units, piece.start);
    return pieces.slice(0, i).every((before, k) => {
      const hides = (/** @type {Kind[]} */ kinds) => under[i].some((name) => kinds.includes(name.kind)
        && name.start >= before.end && !quoted.some((all, at) => at !== i && all.includes(name)));
      if ((piece.isShort || before.isShort) && !quoted[k].some((name) => under[i].includes(name))
        && hides(['heading', 'label', 'point'])) return false;
      // Each name by itself: the title of the page stands over everything, and so excuses no wrong label behind it.
      return quoted[k].every((name) => {
        if (under[i].includes(name)) return true;
        const hidesNext = hides(REPLACED_BY[name.kind] ?? []);
        if (name.kind !== 'label') return !hidesNext;
        return !hidesNext && (!isInList(unit) || showsEndOf(name, unit, quoted.flat()));
      });
    });
  });
}

/**
 * A point, a fact or a row says little without the label over it: "Windows 7" stands below "Supported:" or below "Not
 * supported:".
 * @param {{ kind: Kind, level: number } | null | undefined} unit
 */
const isInList = (unit) => (unit?.level ?? 0) > LEVEL.text && unit?.kind !== 'code';

/**
 * Whether the quotation shows something that stands behind the list of this label. Without it a point of a later list
 * reads as if it stood in this one, also when nothing stands over the later one.
 * @param {Unit} label @param {Unit | null} point @param {Unit[]} quoted
 */
const showsEndOf = (label, point, quoted) => point === null || point.level <= label.level || quoted.some((unit) => (
  unit.start > label.start && unit.start < point.start && unit.level <= Math.max(label.level, LEVEL.text)
    && !isUnder(unit, label)));

/** @param {Unit | null} unit @param {Unit | null} other @returns {boolean} whether `other` is a heading over it */
export const isUnder = (unit, other) => other !== null && headingsOver(unit).includes(other);

/** @param {Unit[]} units @param {number} at @returns {Unit | null} the last unit that starts here or before */
export const unitAt = (units, at) => units[indexAt(units, at)] ?? null;

/** @param {Unit[]} units @param {number} at @returns {number} -1 when the first unit starts later */
export function indexAt(units, at) {
  // A long page has tens of thousands of units, and a short piece can stand at thousands of places.
  let [from, to] = [0, units.length];
  while (from < to) {
    const middle = Math.floor((from + to) / 2);
    if (units[middle].start <= at) from = middle + 1;
    else to = middle;
  }
  return from - 1;
}

/** @param {Unit[]} units @param {{ start: number, end: number }} piece @returns {Unit[]} units that it is taken from */
export const unitsOf = (units, { start, end }) => (
  units.slice(Math.max(0, indexAt(units, start)), indexAt(units, end - 1) + 1).filter((unit) => unit.end > start));

/**
 * Whether the piece is made of whole headings, list points, rows and so on. A sentence is no unit of its own here.
 * @param {Unit[]} units @param {{ start: number, end: number }} piece @returns {boolean}
 */
export function isWhole(units, { start, end }) {
  const [first, last] = [unitAt(units, start), unitAt(units, end - 1)];
  return first?.start === start && first.kind !== 'text' && last?.end === end && last.kind !== 'text';
}

/** "Forbidden: " in "The park is open. Forbidden: dogs and cats." */
const NAME_BEFORE = /(?:^|[.!?] )([^.!?:]{1,60}: ["'(]*)$/;

/**
 * Whether a piece that starts at `at`, inside of a sentence or a row, is the rest of something whose name the quotation
 * does not show. "Kiel [...] 9 s | 80 MB" is not fair when these cells stand beside "Bonn", nor "Rules [...] dogs and
 * cats" when "Forbidden:" stands before them.
 * @param {Unit[]} units @param {string} text of the page
 * @param {{ end: number }} before the piece before it @param {number} at @returns {boolean}
 */
export function isRestOfOther(units, text, before, at) {
  const unit = unitAt(units, at);
  if (!unit) return false;
  if (unit.kind === 'row' || unit.kind === 'fact') return before.end <= unit.start;
  const name = NAME_BEFORE.exec(text.slice(Math.max(unit.start, at - 80), at))?.[1];
  return name !== undefined && before.end <= at - name.length;
}

/** @param {Unit | null} unit @returns {Unit[]} */
function headingsOver(unit) {
  const over = [];
  for (let above = unit?.under; above; above = above.under) over.push(above);
  return over;
}

const BEFORE_SENTENCE = /^ ["'(]*[\p{Lu}\p{N}]/u;
/** Behind these a full stop often ends nothing: "Dr. Smith", "z.B. Kiel", "13. Mai". */
const SHORTENED = new RegExp(String.raw`(?:^|[ ("'])(?:\p{L}|\d{1,2}|dr|prof|mrs?|ms|st|vs|ca|approx|no|nr|fig|inc|ltd`
  + String.raw`|jr|sr|bzw|sog|bspw|vgl|abs|art|(?:\p{L}\.)+\p{L})\.$`, 'iu');

/**
 * @param {string} text with its capital letters
 * @param {number} at the space behind the sentence
 * @returns {boolean}
 */
export function isSentenceEnd(text, at) {
  const before = text.slice(Math.max(0, at - 20), at);
  return /[.!?\u2026]["')]*$/.test(before) && BEFORE_SENTENCE.test(text.slice(at, at + 6)) && !SHORTENED.test(before);
}
