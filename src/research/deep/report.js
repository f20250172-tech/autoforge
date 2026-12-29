// @ts-check
/**
 * The report of a run: a view of the checked claims, put together by code.
 *
 * Hardly anybody follows a link to check it. So the exact words of the source stand next to every statement, each
 * number in brackets leads to one quotation and not to a whole page, and what was not found is said as plainly as what
 * was. "Claim" and "slot" are our words; a reader sees statements, points and quotations.
 */
import { comparable } from '../quotes.js';
import { callsUsed } from './budget.js';
import { readableValue } from './claims.js';
import { readableDate } from './facts.js';
import { languageOf } from './language.js';
import { newCiter } from './marks.js';
import { frameOf, storedText } from './phrases.js';
import { answerLines, cutIn, listed, paragraph, silentSources, unread } from './report-answer.js';
import { runLines } from './report-run.js';
import { shownQuote } from './rows.js';
import { hostOf, safeHeading, safeLink, safeText, shorten } from './safe-text.js';
import { tableLines } from './table.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Report} Report
 * @typedef {import('./shapes.js').ReportInput} ReportInput
 * @typedef {import('./shapes.js').SlotState} SlotState
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 * @typedef {{ n: number, title: string, uri: string, sourceId: string, quote: string, date?: string, kind?: string,
 *   tool: string }} Citation
 * @typedef {import('./phrases.js').Phrases} Phrases
 * @typedef {import('./marks.js').Evidence} Evidence
 * @typedef {import('./marks.js').Citer} Citer
 * @typedef {import('./report-answer.js').Ask} Ask
 */

const TITLE_LENGTH = 100;
const SEARCHES_SHOWN = 6;

/**
 * @param {ReportInput} input
 * @param {Phrases} [phrases] for what the program itself says
 * @returns {{ answerMd: string, citations: Citation[], report: Report }}
 */
export function renderReport(input, phrases = frameOf(languageOf(input.brief.question))) {
  const { claims, coverage, groups, pages, run } = input;
  const citer = newCiter({ claims, pages, groups, lang: languageOf(input.brief.question) });
  const askOf = new Map(input.brief.parts.flatMap(({ slots }) => slots).map(({ id, ask }) => [id, ask]));
  const ask = (/** @type {{ slot: string }} */ { slot }) => askOf.get(slot) ?? slot;
  const idsOf = (/** @type {string[]} */ ids) =>
    groups.filter(({ id }) => ids.includes(id)).flatMap((group) => group.claims);
  // The order of these lines gives the quotations their numbers.
  const parts = [
    section(phrases.headings.answer, answerLines(input, citer, ask, phrases)),
    tableLines(input, citer, phrases).join('\n'),
    section(phrases.headings.sure, sureLines(input, citer, ask, idsOf, phrases)),
    ...input.sections.map(({ title, sentences }) => section(title, [paragraph(sentences, citer, input, phrases)])),
    section(phrases.headings.disagree, disagreementLines(input, citer, ask, idsOf, phrases)),
    section(phrases.headings.missing, missingLines(input, ask, phrases)),
  ];
  citer.numbers(groups.flatMap((group) => group.claims)); // what no sentence uses is listed last
  parts.push(section(phrases.headings.evidence, evidenceLines(citer.evidence, input, phrases)));
  parts.push(section(phrases.headings.made, [...runLines(input, phrases), ...suggestedLines(input, phrases)]));
  return {
    answerMd: `${parts.filter(Boolean).join('\n\n')}\n`,
    citations: citer.evidence.map(citationOf),
    report: {
      claims: groups.map(({ lead, claims: ids }) =>
        ({ text: claims.find(({ id }) => id === lead)?.text ?? '', citations: citer.numbers(ids) })),
      points: coverage.map((state) => ({ ask: ask(state), state: state.state, why: whyOf(state, input, phrases) })),
      open: coverage.filter(({ state }) => state === 'empty').map(ask),
      sources: run.sources, modelCalls: callsUsed(run.budget), models: run.models,
    },
  };
}

/** @param {string} title @param {string[]} lines @returns {string} '' without lines */
function section(title, lines) {
  const text = lines.join('\n').trim();
  return text === '' ? '' : `${safeHeading(title)}\n\n${text}`;
}

/** @param {SlotState} state @param {ReportInput} input @param {Phrases} phrases */
const whyOf = ({ state, why }, input, phrases) =>
  (state === 'empty' && silentSources(input, phrases).isAll ? phrases.missing.notSearched : why);

/**
 * @param {ReportInput} input
 * @param {Citer} citer
 * @param {Ask} ask
 * @param {(ids: string[]) => string[]} idsOf
 * @param {Phrases} phrases
 * @returns {string[]}
 */
function sureLines({ coverage, conflicts, groups, claims }, citer, ask, idsOf, { sure, lang }) {
  const inOrder = coverage.filter(({ state }) => state !== 'empty').sort((a, b) => Number(b.key) - Number(a.key));
  return inOrder.map((state) => {
    const newest = groups.filter(({ id }) => state.groups.includes(id))
      .flatMap((group) => group.newest ?? []).sort().at(-1);
    const has = (/** @type {string} */ reason) =>
      conflicts.some(({ slot, likely }) => slot === state.slot && likely === reason);
    return [
      `- **${safeText(ask(state))}:** ${safeText(state.why)}`,
      has('open') ? sure.disagree : has('one page') && sure.onePage,
      // Beside "this stands on a page of 2012", a newer page about something else would only confuse.
      newest && state.state === 'filled' && !claims.some(({ slot, asOf }) => slot === state.slot && asOf)
        && sure.newest(readableDate(newest, lang)),
      citer.mark(idsOf(state.groups)),
    ].filter(Boolean).join(' ');
  });
}

/**
 * @param {ReportInput} input
 * @param {Citer} citer
 * @param {Ask} ask
 * @param {(ids: string[]) => string[]} idsOf
 * @param {Phrases} phrases
 * @returns {string[]}
 */
function disagreementLines({ conflicts, groups, claims }, citer, ask, idsOf, { disagree }) {
  return conflicts.map((conflict) => {
    const against = groups.filter(({ id }) => conflict.groups.includes(id))
      .map((group) => ({ group, lead: claims.find(({ id }) => id === group.lead) }));
    // Beside a whole sentence a bare "yes" cannot be compared with it, so then all of them are sentences.
    const isShort = against.every(({ lead }) => lead?.value);
    const sides = against.map(({ group, lead }) => {
      const said = lead && readableValue(isShort ? lead : { ...lead, value: '' });
      return `${safeText(said ?? '')} ${citer.mark(group.claims)}`.trim();
    });
    const said = conflict.likely === 'open'
      ? `${disagree.sides(sides)} ${safeText(conflict.sentence) || disagree.unknown}`
      : citer.sentence({ text: conflict.sentence, claims: idsOf(conflict.groups) });
    return `- **${safeText(ask(conflict))}:** ${said}`;
  });
}

/** @param {ReportInput} input @param {Ask} ask @param {Phrases} phrases @returns {string[]} */
function missingLines(input, ask, phrases) {
  const { missing, and } = phrases;
  const { coverage, run } = input;
  const { silent, isAll } = silentSources(input, phrases);
  const lost = unread(input);
  const cut = cutIn(input).map((point) => `- **${safeText(point)}:** ${missing.cut}`);
  return [...coverage.filter(({ state, lacks }) => state === 'empty' || lacks).map((state) => {
    // A search for the whole question was a search for this as well.
    const searches = run.searches.filter(({ slots }) => slots.length === 0 || slots.includes(state.slot));
    const tried = [...new Set(searches.map(({ query }) => query))];
    const shown = tried.slice(0, SEARCHES_SHOWN).map((query) => `“${safeText(query)}”`);
    const said = isAll ? missing.notSearched : tried.length === 0 ? missing.never
      : [
        missing.searched(shown, tried.length - shown.length),
        silent.length > 0 && missing.partly(listed(silent.map(safeText), and)),
        lost > 0 && missing.unread(lost),
      ].filter(Boolean).join(' ');
    return `- **${safeText(state.lacks?.parts.join(', ') ?? ask(state))}:** ${said}`;
  }), ...cut];
}

/**
 * Names that the model knew before anything was read. Which of them came to nothing is worth knowing.
 * @param {ReportInput} input
 * @param {Phrases} phrases
 * @returns {string[]}
 */
function suggestedLines({ run: { suggested = [] } }, { made }) {
  if (suggested.length === 0) return [];
  const names = suggested.map(({ name, state }) => `${safeText(name)} (${made.states[state]})`).join(', ');
  return [`- **${made.suggested}:** ${names}`];
}

/** @param {Evidence[]} evidence @param {ReportInput} input @param {Phrases} phrases @returns {string[]} */
function evidenceLines(evidence, { pages, run }, phrases) {
  if (evidence.length === 0) return [];
  const words = phrases.evidence;
  const rows = evidence.map(({ page, quote, claims }, i) => {
    // Beside other words for the same quotation "as quoted" says nothing.
    const own = claims.filter(({ text }) => comparable(text) !== comparable(quote));
    const said = (own.length > 0 ? own : claims).map(({ text, support }) =>
      (own.length > 0 ? safeText(text) : words.asQuoted) + (support === 'part' ? ` ${words.inPart}` : ''));
    const twins = pages.filter(({ id, origin }) => id !== page.id && origin === page.origin).map(({ url }) => url);
    const same = [...new Set([...twins, ...(run.copies[page.id] ?? [])].map(hostOf))].map(safeText);
    const facts = [words.classes[page.class], page.date ? readableDate(page.date, phrases.lang) : words.noDate];
    if (page.warning) facts.push(`**${safeText(storedText(phrases, page.warning))}**`);
    const cells = [
      String(i + 1), [...new Set(said)].join(' '), `“${safeText(shownQuote(claims[0]))}”`,
      safeLink(shorten(page.title, TITLE_LENGTH), page.url) + (page.title ? ` (${safeText(hostOf(page.url))})` : ''),
      facts.join(', ') + (same.length > 0 ? `. ${words.sameText(same.join(', '))}` : ''),
    ];
    return `| ${cells.join(' | ')} |`;
  });
  return [`| ${words.columns.join(' | ')} |`, '|---|---|---|---|---|', ...rows];
}

/**
 * For programs: plain text, without the signs of Markdown.
 * @param {Evidence} evidence
 * @param {number} i
 * @returns {Citation}
 */
function citationOf({ page, quote }, i) {
  return {
    n: i + 1, title: page.title || hostOf(page.url), uri: page.url, sourceId: page.sourceId, quote,
    ...(page.date && { date: page.date }), ...(page.kind && { kind: page.kind }), tool: page.tool,
  };
}
