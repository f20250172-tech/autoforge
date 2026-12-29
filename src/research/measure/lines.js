// @ts-check
/**
 * What the lines of a page are: headings, points of a list, facts, rows of a table, code or running text.
 *
 * Only the signs that stand in the text can tell, because the measurement knows a page as text. So a line is taken for
 * running text, which may not be cut, when nothing speaks for something else.
 */

/**
 * @typedef {'heading' | 'label' | 'point' | 'fact' | 'head' | 'row' | 'code' | 'text' | 'rule'} Kind `label`: what
 *   names the things below it, "Bug fixes:"; `fact`: a line like "Height: 41 m" beside others of this form; `head`: the
 *   first row of a table, which names its columns; `rule`: no words, or it only divides
 *
 * @typedef {object} Line of a paragraph as it stands on the page
 * @property {string} raw
 * @property {Kind} kind
 * @property {number} level a unit stands under the last one before it that has a smaller level
 * @property {boolean} goesOn it belongs to the unit above
 * @property {boolean} isEnd something ends with this line, also when it is a line of running text
 *
 * @typedef {{ fence: string }} State `fence`: the signs that end the code in which the last paragraph stopped
 */

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})\s+\S/;
const UNDERLINE = /^\s{0,3}(?:(={2,})|-{3,})\s*$/;
/** A whole line in bold letters. With a full stop at its end it is a sentence, and a link alone leads elsewhere. */
const BOLD_LINE = /^\s{0,3}(\*\*|__)(?!\s|\[[^\]]*\]\([^)]*\)\1)(?:(?!\1).)*[^\s.!:]\1\s*$/;
const RULE = /^[\s|:=*_-]*$/;
const POINT = /^(\s*)(?:[-*+\u2022\u2023\u25aa\u25e6\u00b7\u2013]|\(?\d{1,3}[.)])\s+\S/;
/** "Height: 41 m", or "Height:" with "41 m" in the next line: so a list of names with their values stands in a page. */
const FACT = /^\s*[*_]{0,3}\p{L}[^.!?:|]{0,40}:[*_]{0,3}\s+\S.{0,80}$/u;
const NAME_OF_FACT = /^\s*[*_]{0,3}\p{L}[^.!?:|]{0,40}:[*_]{0,3}\s*$/u;
const ENDS_WITH_COLON = /:[*_\s]*$/;
/** "(1) These taxes go to the state:", as in a law. Its points have numbers of their own: "1. the tax on beer". */
const CLAUSE = /^\s*\(\d/;
/** Headings have the levels 1 to 6. A bold line stands below all of them, and above a label. */
export const LEVEL = { bold: 6.5, label: 7, text: 8, clause: 8.5, head: 9, code: 9, row: 10, point: 10, fact: 10 };
/** A shorter line of its own names something. A longer one says something: a sentence. */
const MOST_WORDS_OF_A_LABEL = 3;
/** A shorter line is not the wrapped line of a paragraph but a line of its own: an address, an entry of a menu. */
const LEAST_CHARS_WRAPPED = 45;

/**
 * @param {string} paragraph lines without an empty one between them
 * @param {State} state is changed
 * @returns {Line[]}
 */
export function linesOf(paragraph, state) {
  const raws = paragraph.split('\n');
  /** @type {Line[]} */
  const lines = [];
  raws.forEach((raw, i) => {
    const next = raws[i + 1] ?? '';
    const above = lines.at(-1)?.kind ?? 'rule';
    const last = lines.findLast((line) => line.kind !== 'rule')?.kind;
    const isInText = above === 'point' || above === 'text';
    let kind = kindOf(raw, next, state);
    if (kind === 'row' && last !== 'row' && last !== 'head') kind = 'head';
    if (kind === 'text' && !isInText && BOLD_LINE.test(raw) && !startsSmall(next)) kind = 'heading';
    const goesOn = kind === 'text' && isInText;
    const { level } = goesOn ? lines[i - 1] : { level: levelOf(raw, next, kind) };
    lines.push({ raw, goesOn, kind: goesOn ? above : kind, level, isEnd: true });
  });
  markFacts(lines);
  return lines.map((line, i) => ({ ...line, ...nameOf(lines, i), isEnd: isEndOfLine(line, lines[i + 1]) }));
}

/**
 * Two or more facts, line below line, are no running text, and one that is a whole paragraph is none either. Any other
 * may be the start of a sentence: "Note: the tower is closed when".
 * @param {Line[]} lines of a paragraph, are changed
 */
function markFacts(lines) {
  /** @type {Array<{ from: number, to: number }>} */
  const facts = [];
  const isText = (/** @type {number} */ i) => lines[i]?.kind === 'text';
  const isStart = (/** @type {number} */ i) => isText(i) && (FACT.test(lines[i].raw) || isNameOfFact(lines[i]));
  for (let from = 0, to = 1; from < lines.length; from = to, to = from + 1) {
    if (!isStart(from)) continue;
    const hasValueBelow = isNameOfFact(lines[from]);
    if (hasValueBelow) while (isText(to) && !isStart(to)) to += 1;
    const isWhole = hasValueBelow ? to > from + 1 : isStart(to) || isEndOfLine(lines[from], lines[to]);
    if (isWhole) facts.push({ from, to });
  }
  for (const { from, to } of facts) {
    const isParagraph = to - from === lines.length;
    if (!isParagraph && !facts.some((other) => other.to === from || other.from === to)) continue;
    const level = LEVEL.fact + indentOf(lines[from].raw);
    for (let i = from; i < to; i += 1) Object.assign(lines[i], { kind: 'fact', level, goesOn: i > from });
    if (lines[to]) lines[to].goesOn = false;
  }
}

/** @param {Line} line */
const isNameOfFact = ({ raw }) => NAME_OF_FACT.test(raw);

/**
 * A line that names what stands below it: one that ends with a colon, also a point of a list, or a short one of its
 * own. A short one that is moved to the right is a line of code.
 * @param {Line[]} lines @param {number} i @returns {Partial<Line>}
 */
function nameOf(lines, i) {
  const { kind, raw, goesOn, level } = lines[i];
  if ((kind !== 'text' && kind !== 'point') || lines[i + 1]?.goesOn) return {};
  const isFree = level === LEVEL.text;
  if (ENDS_WITH_COLON.test(raw)) return { kind: 'label', level: isFree ? LEVEL.label : level };
  if (kind === 'point' || lines.length > 1 || raw.trim().split(/\s+/).length > MOST_WORDS_OF_A_LABEL) return {};
  return isFree ? { kind: 'label', level: LEVEL.label } : { kind: 'code' };
}

/** @param {string} raw @param {string} next @param {State} state @returns {Kind} */
function kindOf(raw, next, state) {
  const fence = FENCE.exec(raw)?.[1];
  if (fence && (state.fence === '' || fence.startsWith(state.fence))) {
    state.fence = state.fence === '' ? fence : '';
    return 'rule';
  }
  if (state.fence !== '') return 'code';
  if (RULE.test(raw)) return 'rule';
  if (HEADING.test(raw) || (UNDERLINE.test(next) && !raw.includes('|') && !POINT.test(raw))) return 'heading';
  if (POINT.test(raw)) return 'point';
  return /^\s*\||\s\|\s/.test(raw) ? 'row' : 'text';
}

/** @param {string} raw @param {string} next @param {Kind} kind */
function levelOf(raw, next, kind) {
  if (kind === 'heading') {
    return HEADING.exec(raw)?.[1].length ?? (UNDERLINE.test(next) ? (next.includes('=') ? 1 : 2) : LEVEL.bold);
  }
  const indent = indentOf(raw);
  // A paragraph that starts as far to the right as the text of a point belongs to this point.
  if (kind === 'point') return (CLAUSE.test(raw) ? LEVEL.clause : LEVEL.point) + indent;
  if (kind === 'text' && indent > 1) return LEVEL.point + indent;
  return kind === 'rule' ? Infinity : LEVEL[kind];
}

/** @param {string} raw */
const indentOf = (raw) => /^\s*/.exec(raw)?.[0].length ?? 0;
/** @param {string} raw */
const startsSmall = (raw) => /^\s*\p{Ll}/u.test(raw);

/**
 * A point that is wrapped goes on in the next line. If it ended in the first one, "* Take it when you do not" could be
 * left out, and the rest would say the opposite.
 * @param {Line} line @param {Line | undefined} next
 */
function isEndOfLine({ raw, kind }, next) {
  if (!next || (kind !== 'text' && !next.goesOn)) return true;
  if (kind === 'fact' && NAME_OF_FACT.test(raw)) return false;
  return /[.!?:;]["')\]]*\s*$/.test(raw) || (raw.trim().length < LEAST_CHARS_WRAPPED && !startsSmall(next.raw));
}
