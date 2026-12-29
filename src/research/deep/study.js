// @ts-check
/**
 * What a run knows so far.
 *
 * Nothing of this is stored as such: every change comes from the result of a durable step, so a run that goes on gets
 * the same study again without asking anybody.
 */
import { rethrowIfControl } from '../../core/errors.js';
import { isQuoteFrom } from '../quotes.js';
import { say } from './model.js';
import { GAP } from './sentences.js';
import { askSource } from './sources.js';
import { SIZES } from './shapes.js';

/**
 * @typedef {import('./model.js').Desk} Desk
 * @typedef {import('./leads.js').Lead} Lead
 * @typedef {import('./names.js').Package} Package
 * @typedef {import('./queries.js').Query} Query
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').SourceUse} SourceUse
 * @typedef {import('./sources.js').Answer} Answer
 * @typedef {import('./sources.js').SourceTool} SourceTool
 *
 * @typedef {object} Candidate a page that a search found
 * @property {string} url
 * @property {string} title
 * @property {string} snippet
 * @property {string} tool id of the source that found it first
 * @property {string} kind
 * @property {string} date '' without one
 * @property {string} warning
 * @property {string} text what the tool delivered of it, so that it need not be fetched; '' without
 * @property {string} doi of a paper; '' without one
 * @property {string} sourceId when it is in the research base already
 * @property {string[]} slots what it was searched for; empty: only for the question as a whole
 * @property {string[]} queries that found it
 * @property {number} score `Infinity`: the person asked for this page
 *
 * @typedef {Page & { live: boolean, doi: string, copyOf?: string }} KnownPage `live`: an entry of a register, which
 *   shows how things are on the day it is read; `copyOf`: the address that could not be opened, when a stored copy was
 *   read
 * @typedef {{ page: KnownPage, text: string, units: import('./sentences.js').Unit[], queries: string[],
 *   readFor: Set<string> }} Document a page whose text is there; `units`: its numbered sentences, `readFor`: the points
 *   that a model looked for in it
 *
 * @typedef {SourceUse} Use
 *
 * @typedef {object} Study
 * @property {Desk} desk
 * @property {string} collection of the research base where pages are stored
 * @property {SourceTool[]} sources
 * @property {Map<string, Use>} uses by the id of the source
 * @property {Brief} brief
 * @property {Query[]} searches
 * @property {Map<string, Candidate>} candidates by address, or by the id in the research base
 * @property {Set<Candidate>} tried those that were chosen in some round
 * @property {number} found how many pages have a number
 * @property {Document[]} documents those that were read, the pages of the report
 * @property {Claim[]} claims
 * @property {import('./shapes.js').OpenedPage[]} opened every page whose text was there, also copies and those that
 *   no model could read
 * @property {Array<{ url: string, why: string }>} failed
 * @property {Record<string, string[]>} copies
 * @property {string[]} dropped
 * @property {number} archived how often a stored copy was looked for
 * @property {Set<string>} papers DOIs that were looked up
 * @property {Package[]} packages of software that the plan names
 * @property {Lead[]} leads names that the model remembers, to be looked up
 * @property {Set<string>} looked names of leads for which a source gave an answer, also an empty one
 * @property {string[]} planned what the plan wanted to type into a search engine, in English too
 * @property {Map<string, any[]>} told what a source said to a question, by both: it is not asked the same thing twice
 * @property {Array<{ source: SourceTool, query: Query }>} waiting searches for which a source had no time yet
 * @property {number} rounds
 */

/**
 * @param {{ desk: Desk, brief: Brief, sources: SourceTool[], collection: string }} start
 * @returns {Study}
 */
export const newStudy = ({ desk, brief, sources, collection }) => ({
  desk, brief, sources, collection, uses: new Map(), searches: [], candidates: new Map(), tried: new Set(),
  found: 0, documents: [], claims: [], opened: [], failed: [], copies: {}, dropped: [], papers: new Set(),
  archived: 0, packages: [], leads: [], looked: new Set(), planned: [], told: new Map(), waiting: [], rounds: 0,
});

/** What a question to a source is remembered by. @param {SourceTool} source @param {string} question */
export const toldKey = ({ id }, question) => `${id} ${question.toLowerCase()}`;

/** @param {Study} study @returns {KnownPage[]} */
export const pagesOf = ({ documents }) => documents.map(({ page }) => page);

/** @param {Study} study */
export const slotsOf = ({ brief }) => brief.parts.flatMap(({ slots }) => slots);

/**
 * Leaves out what does not stand on the page that it names. A stored answer of the model knows its page by a number.
 * When a run goes on after an update of this program, the pages can have other numbers, and then a true quotation would
 * be cited with the address of another page.
 * @param {Study} study
 * @param {number} [from] so many statements were looked at before
 */
export function keepQuoted(study, from = 0) {
  const textOf = new Map(study.documents.map(({ page, text }) => [page.id, text]));
  // Mostly it stands there letter for letter, and the thorough look at a long page takes time.
  const stands = (/** @type {Claim} */ { page, quote }) => quote.split(GAP).every((piece) =>
    textOf.get(page)?.includes(piece) || isQuoteFrom(piece, textOf.get(page) ?? ''));
  const kept = study.claims.filter((claim, i) => i < from || stands(claim));
  study.dropped.push(...Array(study.claims.length - kept.length).fill('the page does not say it'));
  study.claims = kept;
}

/**
 * How far a run is. Each round has its share; nobody can know before how many there will be.
 * @param {Study} study
 * @param {number} round from 0, which looks up what the question takes for granted
 * @param {number} share of this round that is done, from 0 to 1
 */
export function percentAt({ desk }, round, share) {
  const { rounds } = SIZES[desk.budget.size];
  return round === 0 ? 3 + 10 * share : 14 + 66 * ((round - 1 + share) / rounds);
}

/**
 * One question to one source, as a durable step. What was found and what went wrong is noted for the report.
 * @param {Study} study
 * @param {SourceTool} source
 * @param {Record<string, unknown>} input
 * @param {{ key: string, doing?: string, percent?: number, keep?: (value: any) => unknown,
 *   onWait?: (ms: number, title: string) => void }} options `keep`: what of the answer is stored in the step;
 *   `onWait`: called before a pause that the source wants
 * @returns {Promise<Answer>}
 */
export async function ask(study, source, input, { key, doing, percent, keep = (value) => value, onWait }) {
  const { ctx } = study.desk;
  const { db, clock } = ctx.services;
  const answer = /** @type {Answer} */ (await ctx.step(key, async () => {
    if (doing) say(ctx, doing, percent);
    const tell = onWait ?? waitTeller(study, doing ?? `Asking ${source.title}`, percent);
    const given = await askSource(source, input, {
      db, clock, signal: ctx.signal, onWait: (ms) => tell(ms, source.title), checkpoint: () => ctx.checkpoint(),
    });
    if (given.ok) return { ok: true, value: await keep(given.value) };
    ctx.log('warn', given.message, { source: source.id, ...(given.detail && { detail: given.detail }) });
    return given;
  }));
  noteUse(study, source, answer);
  return answer;
}

/**
 * What several steps gave that ran side by side: each of them has to end before the run may stop.
 * @template T
 * @param {PromiseSettledResult<T>[]} settled
 * @returns {T[]}
 */
export function allOf(settled) {
  const failed = settled.filter((result) => result.status === 'rejected').map(({ reason }) => reason);
  for (const reason of failed) rethrowIfControl(reason);
  if (failed.length > 0) throw failed[0];
  return settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
}

/** A shorter pause is over before anybody has read about it. */
const LONG_WAIT_MS = 3_000;

/**
 * Tells the person who watches why nothing happens. Of several pauses at the same time the longest counts.
 * @param {Study} study
 * @param {string} doing
 * @param {number} [percent]
 * @returns {(ms: number, title: string) => void}
 */
export function waitTeller({ desk: { ctx } }, doing, percent) {
  let longest = LONG_WAIT_MS - 1;
  return (ms, title) => {
    if (ms <= longest) return;
    longest = ms;
    ctx.progress({
      phase: `${doing} (waiting ${Math.ceil(ms / 1000)} seconds, because ${title} wants a pause between two requests)`,
      ...(percent !== undefined && { percent: Math.round(percent) }),
    });
  };
}

/**
 * @param {Study} study
 * @param {SourceTool} source
 * @param {Answer} answer
 */
function noteUse({ uses }, { id, title, built, everySite }, answer) {
  /** @type {Use} */
  const use = uses.get(id) ?? { tool: id, title, calls: 0, results: 0, problem: '', built };
  if (answer.ok) {
    uses.set(id, { ...use, calls: use.calls + 1, results: use.results + (answer.value?.results?.length ?? 1) });
    return;
  }
  // A pause is no fault, and the time at which it ends is long past when somebody reads the report.
  if (answer.why === 'busy') {
    uses.set(id, { ...use, skipped: (use.skipped ?? 0) + 1 });
    return;
  }
  // A page that cannot be read says nothing about the page reader: it is named among the pages. And why a source failed
  // says more than that it rests since then.
  const wasAsked = !['resting', 'our fault'].includes(answer.why);
  const isKnown = wasAsked ? everySite : use.problem !== '';
  const problem = isKnown ? use.problem : answer.message.replace(`${title} `, '').replace(/[.\s]+$/, '');
  uses.set(id, { ...use, calls: use.calls + (wasAsked ? 1 : 0), problem });
}
