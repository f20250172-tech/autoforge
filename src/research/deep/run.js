// @ts-check
/**
 * A deep research run: plan, then rounds of searching, reading and checking, then the report.
 *
 * Code decides what happens next; the models only read, judge and write. Every model call and every request to a source
 * is a durable step with a fixed name, and everything between them is computed from their results. So a run that was
 * stopped, or that waited for tomorrow's free requests, goes on where it was and pays nothing twice.
 * How it works and why: docs/design/research-bot/DECISIONS.md.
 */
import { getSetting } from '../../core/settings.js';
import { DEFAULT_COLLECTION } from '../kb.js';
import { saveOnce } from '../note.js';
import { planBrief, planByCode } from './brief.js';
import { callsLeft } from './budget.js';
import { checkClaims, quoteUnchecked } from './check.js';
import { conflictsOf, mergeClaims } from './claims.js';
import { explainConflicts } from './conflicts.js';
import { coverageOf, isOpen, nextStep } from './coverage.js';
import { entriesPerCall, readEntries } from './entries.js';
import { languageOf } from './language.js';
import { suggestedIn } from './leads.js';
import { isForProjects } from './lookups.js';
import { newDesk } from './model.js';
import { registersIn } from './names.js';
import { gatherForReading } from './pages.js';
import { checkPapers } from './papers.js';
import { showOwnEntries } from './own-entry.js';
import { frameOf } from './phrases.js';
import { premiseFirst } from './premise.js';
import { NOT_READ, lookAgain, readPages } from './read.js';
import { renderReport } from './report.js';
import { firstQueries, nextQueries, searchAll, searchWaiting } from './search.js';
import { SIZES } from './shapes.js';
import { BASE, READER, countClaims, dayOf, listSources, restoreSources } from './sources.js';
import { keepQuoted, newStudy, pagesOf, percentAt, slotsOf } from './study.js';
import { writeReport } from './write.js';

/**
 * @typedef {import('../../types.js').RunContext} RunContext
 * @typedef {import('./queries.js').Query} Query
 * @typedef {import('./shapes.js').SlotState} SlotState
 * @typedef {import('./study.js').Study} Study
 */

/** For what the question takes for granted, before the rest is planned. */
const PREMISE = { queries: 2, pages: 3 };
/** What a further round needs from the calls for reading: one that chooses, one that reads. */
const NEXT_ROUND = 2;

/**
 * @param {RunContext} ctx
 * @param {import('../researcher.js').ResearchInput} input checked before
 * @returns {Promise<import('../researcher.js').ResearchOutput & { pages: import('./shapes.js').OpenedPage[] }>}
 *   `pages`: all that were opened, in the order in which they were
 */
export async function runDeepResearch(ctx, input) {
  const { services } = ctx;
  const size = input.size ?? 'medium';
  const question = input.question.trim();
  const collection = input.collection?.trim() || undefined;
  // What is installed and which day it is may change while a run waits.
  const start = await ctx.step('deep:start', () => ({
    today: dayOf(services.clock.now()), webEnabled: Boolean(getSetting(services.settings, 'research').webEnabled),
    sources: listSources(services, { collection }).map(({ call, ...source }) => source),
  }));
  const desk = newDesk(ctx, size);
  const sources = restoreSources(services, start.sources, { collection });
  const { today } = start;
  const plan = await planBrief(desk, { question, today, key: 'deep:plan', ...namesIn(sources) })
    ?? planByCode({ question, today });
  const study = newStudy({ desk, brief: plan.brief, collection: collection ?? DEFAULT_COLLECTION, sources });
  study.packages = plan.packages;
  study.leads = plan.leads;
  for (const url of input.urls ?? []) addAskedFor(study, url);

  const queries = size === 'small' ? plan.queries : await lookUpPremise(study, plan);
  await searchAndRead(study, queries);

  await checkClaims(study, { key: 'deep:check', calls: callsLeft(desk.budget, 'check') - 1, percent: 82 });
  quoteUnchecked(study);
  showOwnEntries(study, standOf(study).coverage);
  const { groups, coverage } = standOf(study);
  const pages = pagesOf(study);
  const conflicts = await explainConflicts(study, conflictsOf(groups, pages, study.claims, study.brief), groups);
  const { answer, sections } = await writeReport(study, { groups, conflicts, coverage });

  const { brief, claims, searches, rounds, failed, copies, dropped } = study;
  const rendered = renderReport({
    brief, answer, sections, claims, groups, pages, conflicts, coverage,
    run: {
      searches, rounds, failed, copies, dropped, budget: desk.budget, models: [...desk.models],
      suggested: suggestedIn(study),
      // Several are asked at the same time, and the order of their answers is chance.
      sources: study.sources.flatMap(({ id }) => study.uses.get(id) ?? []),
    },
  });
  const { report, citations } = rendered;
  const answerMd = withNote(rendered.answerMd, noteFor(study, start.webEnabled));
  await ctx.step('deep:count', () => {
    countClaims(services.db, claims.filter(({ support }) => support !== 'no')
      .flatMap(({ page }) => pages.find(({ id }) => id === page)?.tool ?? []));
  });
  const noteId = await ctx.step('note', () => saveOnce(ctx, { question, answerMd, citations, collection }));
  ctx.progress({ phase: 'done', percent: 100 });
  const isNew = (/** @type {string} */ id) => services.research.getSource(id)?.meta?.runId === ctx.runId;
  return {
    noteId, answerMd, citations, size, report, pages: study.opened, usedWeb: pages.some(({ tool }) => tool !== BASE),
    sourcesAdded: new Set(pages.map(({ sourceId }) => sourceId).filter(isNew)).size,
  };
}

/** Which sources can be asked for a thing by its name. @param {import('./sources.js').SourceTool[]} sources */
const namesIn = (sources) => ({ registers: registersIn(sources), hasProjects: sources.some(isForProjects) });

/** The pages that the person named are read first. @param {Study} study @param {string} url */
function addAskedFor({ candidates }, url) {
  candidates.set(url, {
    url, title: url, snippet: '', tool: READER, kind: '', date: '', warning: '', text: '', doi: '', sourceId: '',
    slots: [], queries: [], score: Infinity,
  });
}

/**
 * "When did X do Y?" may ask about something that never happened. That is looked up before anything else is planned.
 * @param {Study} study its brief is changed
 * @param {import('./brief.js').Plan} plan
 * @returns {Promise<Query[]>} for the first full round
 */
async function lookUpPremise(study, plan) {
  const first = premiseFirst(plan);
  if (!first) return plan.queries;
  study.brief = first.brief;
  await oneRound(study, {
    round: 0, queries: firstQueries(study, first.queries, PREMISE.queries), pages: PREMISE.pages, checks: 1,
  });
  const known = study.claims.filter(({ support }) => support !== 'no').map(({ text }) => text);
  const { question, today } = plan.brief;
  const rest = known.length === 0 ? null : await planBrief(study.desk, {
    question, today, key: 'deep:plan:rest', first: { brief: first.brief, known }, ...namesIn(study.sources),
  });
  study.packages = [...study.packages, ...rest?.packages ?? []];
  if (rest) study.leads = rest.leads;
  // The first plan has the same part in its first place, so what was found keeps its point.
  const { brief, queries } = rest ?? plan;
  study.brief = brief;
  return queries;
}

/**
 * Rounds of searching, until enough is known or the calls for it are used up.
 * @param {Study} study
 * @param {Query[]} planned
 */
async function searchAndRead(study, planned) {
  const { size } = study.desk.budget;
  study.planned = planned.map(({ query }) => query);
  const { calls, keep, write, rounds, pages, queries: most } = SIZES[size];
  /** @type {SlotState[] | null} */
  let before = null;
  for (let round = 1; round <= rounds; round++) {
    const { coverage } = standOf(study);
    const queries = round === 1 ? firstQueries(study, planned, most) : await nextQueries(study, coverage, round);
    const left = callsLeft(study.desk.budget, 'read') - (round < rounds ? NEXT_ROUND : 0);
    const isAnswered = await oneRound(study, {
      round, queries, pages: Math.min(pages[round - 1], Math.max(1, left)),
      // One call stays for the disagreements.
      checks: Math.floor(((keep - write - 1) * round) / rounds) - study.desk.budget.used.check,
    });
    // Nobody can be asked at the moment.
    if (!isAnswered && study.documents.length === 0) break;
    const { coverage: now } = standOf(study);
    // Only calls for planning and reading count here: the others have their own share.
    const free = callsLeft(study.desk.budget, 'plan');
    const isDone = nextStep({ size, round, coverage: now, before, used: calls - keep - free }) === 'write';
    // However many sources a list has, nobody knows whether it is complete.
    const isShortList = study.brief.kind === 'list' && round === 1 && free >= NEXT_ROUND;
    if (isDone && !isShortList) break;
    before = now;
  }
  const { coverage } = standOf(study);
  const open = slotsOf(study).filter(({ id }) => coverage.some(({ slot, state, without = [] }) =>
    slot === id && (state !== 'filled' || without.length > 0)));
  if (open.length === 0) return;
  const known = study.claims.length;
  await lookAgain(study, open, 81);
  keepQuoted(study, known);
  await checkPapers(study, 81);
}

/**
 * @param {Study} study
 * @param {{ round: number, queries: Query[], pages: number, checks: number }} plan
 * @returns {Promise<boolean>} whether any source gave an answer
 */
async function oneRound(study, { round, queries, pages, checks }) {
  const { desk } = study;
  const isAnswered = await searchAll(study, queries, round);
  if (queries.length > 0) study.rounds++;
  // What the premise was looked up in often answers the rest as well.
  const again = round !== 1 ? []
    : study.documents.filter(({ page }) => study.claims.some((claim) => claim.page === page.id));
  const slots = openSlots(study);
  const perCall = perCallFor(study, slots.length);
  const before = study.claims.length;
  const percent = (/** @type {number} */ share) => percentAt(study, round, 0.35 + 0.5 * share);
  const key = `deep:r${round}`;
  const found = await gatherForReading(study, round, {
    calls: Math.min(pages, callsLeft(desk.budget, 'read')) - again.length, perCall,
    readFirst: async (entries) => {
      await readEntries(study, entries, slots, { key: `${key}:entries`, perCall, percent: () => percent(0) });
      if (isSettled(study)) return true;
      await searchWaiting(study, `${key}:later`, percent(0));
      return false;
    },
  });
  await readEntries(study, found.entries, slots, {
    key: `${key}:entries:more`, perCall, percent: (share) => percent(share / 2),
  });
  await readPages(study, [...again, ...found.pages], slots, { key: `${key}:read`, percent });
  // What is found now is read in the next round.
  if (round < SIZES[desk.budget.size].rounds) await searchWaiting(study, `${key}:last`, percent(1));
  keepQuoted(study, before);
  await checkPapers(study, percentAt(study, round, 0.86));
  await checkClaims(study, { key: `deep:r${round}:check`, calls: checks, percent: percentAt(study, round, 0.9) });
  return isAnswered;
}

/**
 * How many entries of registers and projects are read side by side. Where the question names packages, their entries
 * answer much of it, and one call for all of them leaves the others for pages.
 * @param {Study} study
 * @param {number} points
 */
const perCallFor = (study, points) => entriesPerCall(study.packages.length === 0 ? study
  : { ...study, leads: study.packages }, points);

/**
 * Whether every point has its answer from the place that decides it. Then more pages cost calls and bring noise. A list
 * is never known to be complete.
 * @param {Study} study
 */
function isSettled(study) {
  if (study.brief.kind === 'list') return false;
  const { coverage } = standOf(study);
  return coverage.length > 0 && coverage.every(({ state, settled }) => state === 'filled' && settled === true);
}

/** What a page is read for: everything for which another source would help. @param {Study} study */
function openSlots(study) {
  const { brief } = study;
  const slots = slotsOf(study);
  const { coverage } = standOf(study);
  // A new page of a list may name a new thing, and then every fact about it is wanted.
  const isList = brief.kind === 'list';
  const open = slots.filter(({ id, kind, of }) => (isList && (kind === 'list' || of !== undefined))
    || coverage.some((state) => state.slot === id && isOpen(state)));
  return open.length > 0 ? open : slots;
}

/** What is known at this moment. @param {Study} study */
function standOf({ brief, claims, documents }) {
  const pages = documents.map(({ page }) => page);
  const groups = mergeClaims(claims, pages, brief);
  // An entry of a register shows how things are today, however old the last change is.
  const asOfToday = pages.map((page) => (page.live ? { ...page, date: brief.today } : page));
  return { groups, coverage: coverageOf(brief, groups, asOfToday, claims) };
}

/* ───────────── when nothing could be asked ───────────── */

/** @param {Study} study @param {boolean} webEnabled @returns {string} '' when there is nothing to say */
function noteFor({ brief, documents, failed }, webEnabled) {
  const { notes } = frameOf(languageOf(brief.question));
  if (!webEnabled) return notes.webOff;
  return documents.length === 0 && failed.some(({ why }) => why === NOT_READ) ? notes.noModel : '';
}

/** Stands at the top, because many read no further. @param {string} answerMd @param {string} note */
const withNote = (answerMd, note) => (note ? answerMd.replace('\n\n', () => `\n\n${note}\n\n`) : answerMd);
