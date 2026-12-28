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
import { runLines } from './report-run.js';
import { hostOf, safeHeading, safeLink, safeText, shorten } from './safe-text.js';
import { claimAsSentence } from './writing-check.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Report} Report
 * @typedef {import('./shapes.js').ReportInput} ReportInput
 * @typedef {import('./shapes.js').SlotState} SlotState
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 * @typedef {{ n: number, title: string, uri: string, sourceId: string, quote: string, date?: string, kind?: string,
 *   tool: string }} Citation
 * @typedef {{ page: Page, quote: string, claims: Claim[] }} Evidence one quotation and what it is used for
 * @typedef {{ mark: (ids: string[]) => string, numbers: (ids: string[]) => number[], evidence: Evidence[] }} Citer
 */

/** What a reader calls the classes of sources. @type {Record<import('./shapes.js').SourceClass, string>} */
const CLASS_NAMES = {
  authority: 'official source', study: 'study', data: 'register or data set', maker: 'maker or operator',
  reference: 'reference work', press: 'news', community: 'comment or forum', shop: 'shop',
  unknown: 'unknown kind of site',
};
const TITLE_LENGTH = 100;
const SEARCHES_SHOWN = 6;

/**
 * @param {ReportInput} input
 * @returns {{ answerMd: string, citations: Citation[], report: Report }}
 */
export function renderReport(input) {
  const { claims, coverage, groups, pages, run } = input;
  const citer = newCiter(claims, pages);
  const askOf = new Map(input.brief.parts.flatMap(({ slots }) => slots).map(({ id, ask }) => [id, ask]));
  const ask = (/** @type {{ slot: string }} */ { slot }) => askOf.get(slot) ?? slot;
  const idsOf = (/** @type {string[]} */ ids) =>
    groups.filter(({ id }) => ids.includes(id)).flatMap((group) => group.claims);
  // The order of these lines gives the quotations their numbers.
  const parts = [
    section('Answer', answerLines(input, citer, ask)),
    section('How sure is this?', sureLines(input, citer, ask, idsOf)),
    ...input.sections.map(({ title, sentences }) => section(title, [paragraph(sentences, citer)])),
    section('Where sources disagree', disagreementLines(input, citer, ask, idsOf)),
    section('What we did not find', missingLines(input, ask)),
  ];
  citer.mark(groups.flatMap((group) => group.claims)); // what no sentence uses is listed last
  parts.push(section('The evidence', evidenceLines(citer.evidence, input)));
  parts.push(section('How this was made', runLines(input)));
  return {
    answerMd: `${parts.filter(Boolean).join('\n\n')}\n`,
    citations: citer.evidence.map(citationOf),
    report: {
      claims: groups.map(({ lead, claims: ids }) =>
        ({ text: claims.find(({ id }) => id === lead)?.text ?? '', citations: citer.numbers(ids) })),
      points: coverage.map((state) => ({ ask: ask(state), state: state.state, why: state.why })),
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

/**
 * Gives every quotation a number when it is used first. Two claims with the same quotation share one.
 * @param {Claim[]} claims
 * @param {Page[]} pages
 * @returns {Citer}
 */
function newCiter(claims, pages) {
  /** @type {Evidence[]} */
  const evidence = [];
  /** @type {Map<string, number>} */
  const numberOf = new Map();
  const numbers = (/** @type {string[]} */ ids) => {
    const found = ids.flatMap((id) => {
      const claim = claims.find((candidate) => candidate.id === id);
      const page = pages.find((candidate) => candidate.id === claim?.page);
      if (!claim || !page || claim.support === 'no') return [];
      const key = `${page.id}\n${claim.quote}`;
      if (!numberOf.has(key)) numberOf.set(key, evidence.push({ page, quote: claim.quote, claims: [] }));
      const n = /** @type {number} */ (numberOf.get(key));
      if (!evidence[n - 1].claims.includes(claim)) evidence[n - 1].claims.push(claim);
      return n;
    });
    return [...new Set(found)].sort((a, b) => a - b);
  };
  return { evidence, numbers, mark: (ids) => numbers(ids).map((n) => `[${n}]`).join('') };
}

/** @param {WrittenSentence[]} sentences @param {Citer} citer @returns {string} only sentences that rest on something */
function paragraph(sentences, citer) {
  return sentences.map(({ text, claims }) => withMark(text, citer.mark(claims))).filter(Boolean).join(' ');
}

/** @param {string} text @param {string} mark @returns {string} '' without a mark */
function withMark(text, mark) {
  if (mark === '') return '';
  const [, body, end] = /^(.*?)([.!?]*)$/s.exec(text.trim()) ?? [text, text, ''];
  return `${safeText(body)} ${mark}${end}`;
}

/** @typedef {(point: { slot: string }) => string} Ask what is looked for, by the id of the slot */

/** @param {ReportInput} input @param {Citer} citer @param {Ask} ask @returns {string[]} */
function answerLines(input, citer, ask) {
  const { answer, groups, claims } = input;
  const written = paragraph(answer, citer);
  if (written !== '') return [written, '', reservation(input, ask)];
  if (groups.length === 0) {
    return ['We did not find an answer. No page that we could read says something about it that can be checked.'];
  }
  const lines = groups.flatMap(({ lead }) => claims.find(({ id }) => id === lead) ?? []).map(claimAsSentence)
    .map(({ text, claims: ids }) => withMark(text, citer.mark(ids))).filter(Boolean).map((line) => `- ${line}`);
  return ['This is what the sources say, without a summary of our own:', '', ...lines, '', reservation(input, ask)];
}

/**
 * Many readers read the answer only, so what is weak in it has to stand there too.
 * @param {ReportInput} input
 * @param {Ask} ask
 */
function reservation({ coverage, conflicts }, ask) {
  const points = (/** @type {(state: SlotState) => boolean} */ matter) =>
    listed(coverage.filter((state) => state.key && matter(state)).map((state) => `“${safeText(ask(state))}”`));
  const missing = points(({ state }) => state === 'empty');
  const thin = points(({ state }) => state === 'thin');
  const disputed = points(({ slot }) =>
    conflicts.some((conflict) => conflict.slot === slot && conflict.likely === 'open'));
  const notes = [
    missing && `We found nothing about ${missing}.`, thin && `What we found about ${thin} is not certain.`,
    disputed && `The sources do not agree about ${disputed}.`,
  ].filter(Boolean);
  return notes.length === 0 ? '' : `**Please note:** ${notes.join(' ')}`;
}

/** @param {string[]} items "a", "a and b", "a, b and c" */
const listed = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * @param {ReportInput} input
 * @param {Citer} citer
 * @param {Ask} ask
 * @param {(ids: string[]) => string[]} idsOf
 * @returns {string[]}
 */
function sureLines({ coverage, conflicts, groups }, citer, ask, idsOf) {
  const inOrder = coverage.filter(({ state }) => state !== 'empty').sort((a, b) => Number(b.key) - Number(a.key));
  return inOrder.map((state) => {
    const newest = groups.filter(({ id }) => state.groups.includes(id))
      .flatMap((group) => group.newest ?? []).sort().at(-1);
    const open = conflicts.some(({ slot, likely }) => slot === state.slot && likely === 'open');
    return [
      `- **${safeText(ask(state))}:** ${safeText(state.why)}`,
      open && 'But the sources do not agree, see below.',
      newest && state.state === 'filled' && `Newest source: ${readableDate(newest)}.`,
      citer.mark(idsOf(state.groups)),
    ].filter(Boolean).join(' ');
  });
}

/**
 * @param {ReportInput} input
 * @param {Citer} citer
 * @param {Ask} ask
 * @param {(ids: string[]) => string[]} idsOf
 * @returns {string[]}
 */
function disagreementLines({ conflicts, groups, claims }, citer, ask, idsOf) {
  return conflicts.map((conflict) => {
    const sides = groups.filter(({ id }) => conflict.groups.includes(id)).map((group) => {
      const lead = claims.find(({ id }) => id === group.lead);
      return `${lead ? safeText(readableValue(lead)) : ''} ${citer.mark(group.claims)}`.trim();
    });
    const said = conflict.likely === 'open'
      ? `Some say ${sides.join(', others ')}. ${safeText(conflict.sentence) || 'We could not find out why.'}`
      : withMark(conflict.sentence, citer.mark(idsOf(conflict.groups)));
    return `- **${safeText(ask(conflict))}:** ${said}`;
  });
}

/** @param {ReportInput} input @param {Ask} ask @returns {string[]} */
function missingLines({ coverage, run }, ask) {
  return coverage.filter(({ state }) => state === 'empty').map((state) => {
    // A search for the whole question was a search for this as well.
    const searches = run.searches.filter(({ slots }) => slots.length === 0 || slots.includes(state.slot));
    const tried = [...new Set(searches.map(({ query }) => query))];
    const shown = tried.slice(0, SEARCHES_SHOWN).map((query) => `“${safeText(query)}”`);
    const more = tried.length > shown.length ? ` and ${tried.length - shown.length} more` : '';
    const said = tried.length === 0
      ? 'We did not get as far as searching for it.' : `We searched for ${shown.join(', ')}${more}.`;
    return `- **${safeText(ask(state))}:** ${said}`;
  });
}

/** @param {Evidence[]} evidence @param {ReportInput} input @returns {string[]} */
function evidenceLines(evidence, { pages, run }) {
  if (evidence.length === 0) return [];
  const rows = evidence.map(({ page, quote, claims }, i) => {
    const said = claims.map(({ text, support }) =>
      (comparable(text) === comparable(quote) ? '(as quoted)' : safeText(text))
      + (support === 'part' ? ' (the quotation covers this only in part)' : ''));
    const twins = pages.filter(({ id, origin }) => id !== page.id && origin === page.origin).map(({ url }) => url);
    const same = [...new Set([...twins, ...(run.copies[page.id] ?? [])].map(hostOf))].map(safeText);
    const facts = [CLASS_NAMES[page.class], page.date ? readableDate(page.date) : 'no date'];
    if (page.warning) facts.push(`**${safeText(page.warning)}**`);
    const cells = [
      String(i + 1), [...new Set(said)].join(' '), `“${safeText(quote)}”`,
      safeLink(shorten(page.title, TITLE_LENGTH), page.url) + (page.title ? ` (${safeText(hostOf(page.url))})` : ''),
      facts.join(', ') + (same.length > 0 ? `. Same text: ${same.join(', ')}` : ''),
    ];
    return `| ${cells.join(' | ')} |`;
  });
  return ['| No. | What it says | Word for word | Source | Kind and date |', '|---|---|---|---|---|', ...rows];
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
