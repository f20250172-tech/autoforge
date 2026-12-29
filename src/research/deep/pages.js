// @ts-check
/**
 * From the addresses that were found to texts that can be read: which pages, their text and date, and what is a copy
 * of another one.
 */
import { errorMessage, rethrowIfControl } from '../../core/errors.js';
import { sha256 } from '../../core/util.js';
import { groupCopies } from './copies.js';
import { isEntry } from './entries.js';
import { readableDate } from './facts.js';
import { notFor } from './fitting.js';
import { isInLanguage } from './lookups.js';
import { isForProgram } from './guard-orders.js';
import { homeIn, homesOf, packageOf } from './names.js';
import { doiOf } from './papers.js';
import { hostOf } from './safe-text.js';
import { splitSentences } from './sentences.js';
import { classOf, productIn, siteOf } from './source-class.js';
import { READER, takes } from './sources.js';
import { allOf, ask, percentAt, slotsOf } from './study.js';

/**
 * @typedef {import('./study.js').Candidate} Candidate
 * @typedef {import('./study.js').Document} Document
 * @typedef {import('./study.js').Study} Study
 *
 * @typedef {{ url: string, title: string, sourceId: string, date: string, dateFrom: string, kind: string,
 *   isData: boolean, problem: string, gone?: boolean, warning?: string, readAt?: number }} Fetched `problem`: why
 *   there is no text; '' when there is. `gone`: an archive may still have it. `readAt`: taken within the step, so that
 *   a run that goes on tomorrow does not say that it read the page then
 */

const PER_SITE = 2;
const AT_ONCE = 4;
/** So much is a project worth that is written in another language than the one the question speaks of. */
const OTHER_LANGUAGE = 0.5;
/** So many pages may turn out to be missing or copies for each one that is wanted. */
const TRIES_PER_PAGE = 2;
const MAX_PAGE_CHARS = 200_000;
/** A web page with less text than this shows a notice about cookies or scripts. Other texts may be one line. */
const MIN_HTML_CHARS = 200;
const MIN_TEXT_CHARS = 30;
/** So often a run looks for a stored copy. A page that is gone is mostly not the only one that knows something. */
const MOST_COPIES = { small: 2, medium: 4, large: 6 };

/**
 * What is read in a round: whole pages, and short entries of which several go into one call.
 *
 * The entries come first, because they are certain and cheap. But no more than half of the calls go to them as long as
 * there are pages: a register knows the licence of a program and not what people say about it.
 * @param {Study} study
 * @param {number} round
 * @param {{ calls: number, perCall: number, readFirst?: (entries: Document[]) => Promise<boolean> }} room `calls`: for
 *   reading; `perCall`: how many entries go into one, 1 when each page is read alone; `readFirst`: reads the first
 *   entries, and tells whether they say everything, because then no page has to be opened
 * @returns {Promise<{ entries: Document[], pages: Document[] }>} the best first
 */
export async function gatherForReading(study, round, { calls, perCall, readFirst }) {
  /** @type {Document[]} */
  const ready = [];
  /** @type {Map<string, number>} */
  const perSite = new Map();
  if (perCall === 1) return { entries: [], pages: await gatherPages(study, round, calls) };
  const gather = (/** @type {number} */ most, /** @type {(candidate: Candidate) => boolean} */ fits) =>
    gatherPages(study, round, most, { ready, perSite, fits });
  const isPage = (/** @type {Candidate} */ candidate) => !isEntry(candidate);
  const waiting = [...study.candidates.values()].filter((one) => !study.tried.has(one) && isPage(one)).length;
  const first = await gather((calls - Math.min(Math.floor(calls / 2), waiting)) * perCall, isEntry);
  if (first.length > 0 && await readFirst?.(first)) return { entries: [], pages: [] };
  const pages = await gather(calls - Math.ceil(first.length / perCall), isPage);
  // Pages that cannot be opened leave their calls behind.
  const free = calls - pages.length - Math.ceil(first.length / perCall);
  const more = free > 0 ? await gather(calls * perCall - pages.length * perCall - first.length, isEntry) : [];
  return { entries: readFirst ? more : [...first, ...more], pages };
}

/**
 * Up to `most` documents that nobody has read yet, the best first.
 * @param {Study} study
 * @param {number} round
 * @param {number} most
 * @param {{ ready?: Document[], perSite?: Map<string, number>, fits?: (candidate: Candidate) => boolean }} [options]
 *   `ready`: the documents of this round so far, which grow; `perSite`: how many each site has given; `fits`: which
 *   candidates are meant
 * @returns {Promise<Document[]>} the new ones
 */
export async function gatherPages(study, round, most, { ready = [], perSite = new Map(), fits = () => true } = {}) {
  const before = ready.length;
  let left = most * TRIES_PER_PAGE;
  while (ready.length - before < most && left > 0) {
    const chosen = choose(study, perSite, Math.min(most - (ready.length - before), left, AT_ONCE), fits);
    if (chosen.length === 0) break;
    left -= chosen.length;
    const percent = percentAt(study, round, 0.2 + 0.15 * ((ready.length - before) / most));
    const fetched = allOf(await Promise.allSettled(chosen.map((candidate) => fetchPage(study, candidate, percent))));
    /** @type {Document[]} */
    const batch = [];
    // One after the other and in the order of the choice: a limit must fall on the same pages when a run goes on.
    for (const [i, candidate] of chosen.entries()) {
      const page = fetched[i].gone ? await storedCopy(study, candidate, fetched[i], percent) : fetched[i];
      const document = documentFor(study, candidate, page);
      if (document) batch.push(document);
    }
    ready.push(...withoutCopies(study, ready, batch));
  }
  return ready.slice(before);
}

/**
 * The best candidates, but some for every part of the question, and few of one site.
 * @param {Study} study
 * @param {Map<string, number>} perSite counts in this round
 * @param {number} most
 * @param {(candidate: Candidate) => boolean} isWanted
 * @returns {Candidate[]}
 */
function choose(study, perSite, most, isWanted) {
  const { candidates, tried, brief } = study;
  const all = slotsOf(study).length;
  const homes = homesOf(study);
  // Asked for packages for Node.js, a project in Julia is seldom one of them, and each reading costs a call.
  const worth = (/** @type {Candidate} */ one) => one.score * (isInLanguage(study, one) ? 1 : OTHER_LANGUAGE);
  // Without any points is what a register has under a name that a model remembered, and it is something else.
  const free = [...candidates.values()].filter((candidate) => !tried.has(candidate) && candidate.score > 0
    && isWanted(candidate) && (all === 0 || notFor(study, candidate, homes).length < all))
    .sort((a, b) => worth(b) - worth(a));
  /** @type {Candidate[]} */
  const chosen = [];
  /** @param {(candidate: Candidate) => boolean} fits */
  const take = (fits) => {
    const best = chosen.length < most && free.find((candidate) => !tried.has(candidate) && fits(candidate)
      && (isAskedFor(candidate) || (perSite.get(siteFor(candidate)) ?? 0) < PER_SITE));
    if (!best) return false;
    tried.add(best);
    perSite.set(siteFor(best), (perSite.get(siteFor(best)) ?? 0) + 1);
    chosen.push(best);
    return true;
  };
  while (take(isAskedFor));
  for (const part of brief.parts) take(({ slots }) => part.slots.some(({ id }) => slots.includes(id)));
  while (take(() => true));
  return chosen;
}

/** The person named this page. @param {Candidate} candidate */
const isAskedFor = ({ score }) => score === Infinity;

/**
 * Behind doi.org and on a site for code are many publishers: there the first part of the path counts. In a register
 * each entry is about something else.
 * @param {Candidate} candidate
 */
function siteFor({ url, tool, kind }) {
  if (!URL.canParse(url)) return tool;
  const { hostname, pathname } = new URL(url);
  if (kind === 'package') return siteOf(hostname) + pathname;
  const shared = /(?:^|\.)(?:doi\.org|github\.com|githubusercontent\.com)$/.test(hostname);
  return siteOf(hostname) + (shared ? `/${pathname.split('/')[1]}` : '');
}

/* ───────────── the text ───────────── */

/**
 * The text of a candidate, stored in the research base: from the tool that found it, or fetched.
 * @param {Study} study
 * @param {Candidate} candidate
 * @param {number} percent
 * @returns {Promise<Fetched>}
 */
async function fetchPage(study, candidate, percent) {
  if (candidate.sourceId || candidate.text) return storeText(study, candidate);
  return readPage(study, candidate, candidate.url, percent, `Opening ${hostOf(candidate.url)}: ${candidate.title}`);
}

/**
 * @param {Study} study
 * @param {Candidate} candidate
 * @param {Fetched} fetched
 * @returns {Document | null} null when it has no text that can be read
 */
function documentFor(study, candidate, fetched) {
  const { research } = study.desk.ctx.services;
  const source = fetched.problem ? null : research.getSource(fetched.sourceId);
  const text = source?.text ?? '';
  if (!source || text === '') {
    study.failed.push({ url: candidate.url, why: fetched.problem || 'its text is no longer in the research base' });
    return null;
  }
  const { url, sourceId, date, dateFrom, isData, warning: isCopy = '', readAt = source.createdAt } = fetched;
  // A title can hold an order to the model that reads it, and it would stand in the report as well.
  const title = isForProgram(fetched.title, []) ? hostOf(url) : fetched.title;
  study.opened.push({ url, sourceId, tool: candidate.tool, readAt });
  const kind = fetched.kind || candidate.kind;
  const sort = classOf({ url: candidate.url, kind, question: productIn(study.brief) });
  // A version that was taken back from a register is no withdrawn paper: what the register says of it is still true.
  const isWithdrawn = kind !== 'package' && /withdrawn|retract/i.test(candidate.warning);
  const about = packageOf({ kind, title }, homesOf(study));
  const home = kind === 'package' ? homeIn(text) : '';
  return {
    text, units: splitSentences(text), queries: candidate.queries,
    readFor: new Set(notFor(study, { kind, title: candidate.title, snippet: candidate.snippet, text })),
    page: {
      id: '', url, title, tool: candidate.tool, kind, class: sort, date: date || null, dateFrom, origin: '',
      warning: isWithdrawn ? 'withdrawn' : [candidate.warning, isCopy].filter(Boolean).join('; '), sourceId,
      doi: candidate.doi || doiOf(url), ...(isCopy && { copyOf: candidate.url }), ...(about && { about }),
      ...(home && { home }),
      live: !isCopy && sort === 'data' && (isData || kind === 'package' || kind === 'data'),
    },
  };
}

/**
 * A page that is gone, as an archive has stored it.
 * @param {Study} study
 * @param {Candidate} candidate
 * @param {Fetched} missing
 * @param {number} percent
 * @returns {Promise<Fetched>} `missing` when there is no copy that can be read
 */
async function storedCopy(study, candidate, missing, percent) {
  const { sources, desk } = study;
  const archive = sources.find((source) => source.role === 'research.check' && source.goodFor.includes('archive')
    && takes(source, 'url'));
  if (!archive || study.archived >= MOST_COPIES[desk.budget.size]) return missing;
  study.archived++;
  const answer = await ask(study, archive, { url: candidate.url }, {
    key: `deep:copy:${keyOf(candidate.url)}`, percent,
    doing: `Looking for a stored copy of a page that cannot be opened: ${candidate.title}`,
  });
  if (!answer.ok) return missing;
  const { state, url = '', date = '' } = /** @type {{ state: string, url?: string, date?: string }} */ (answer.value);
  if (state !== 'found' || !url) return { ...missing, problem: `${missing.problem}, and no stored copy was found` };
  // With "id_" the archive gives the page as it was, without its own bar at the top.
  const plain = url.replace(/^(https?:\/\/web\.archive\.org\/web\/\d+)(?=\/)/, '$1id_');
  const page = await readPage(study, candidate, plain, percent, `Opening the stored copy: ${candidate.title}`);
  if (page.problem) return { ...missing, problem: `${missing.problem}, and its stored copy could not be read` };
  return {
    ...page, url,
    warning: `read in a stored copy${date && ` of ${readableDate(date)}`}, because the page itself could not be opened`,
  };
}

/** @param {string} url */
const keyOf = (url) => sha256(url).slice(0, 12);

/**
 * What a tool delivered counts as a page of its own.
 * @param {Study} study
 * @param {Candidate} candidate
 * @returns {Promise<Fetched>}
 */
function storeText({ desk: { ctx }, collection }, { url, title, text, date, kind, sourceId }) {
  const known = { url, title, date, dateFrom: date && 'the source that found it', kind, isData: false, problem: '' };
  return ctx.step(`deep:text:${keyOf(sourceId || url)}`, () => {
    const id = sourceId || stored(ctx, { uri: url, title, text, collection, meta: {} });
    return { ...known, sourceId: id, problem: id ? '' : TOO_SHORT, readAt: ctx.services.clock.now() };
  });
}

/**
 * @param {import('./model.js').RunContext} ctx
 * @param {{ uri: string, title: string, text: string, collection: string, meta: Record<string, unknown> }} page
 * @returns {string} its id in the research base; '' when it is too short to say anything
 */
function stored({ services, runId }, { text, meta, ...page }) {
  const isHtml = /\bhtml\b/i.test(String(meta.contentType ?? ''));
  if (text.replaceAll('\0', '').trim().length < (isHtml ? MIN_HTML_CHARS : MIN_TEXT_CHARS)) return '';
  const { id } = services.research.addText({
    ...page, kind: 'url', text: text.slice(0, MAX_PAGE_CHARS), meta: { ...meta, runId },
  });
  return id;
}

/**
 * @param {Study} study
 * @param {Candidate} candidate
 * @param {string} url its own, or that of a stored copy
 * @param {number} percent
 * @param {string} doing
 * @returns {Promise<Fetched>}
 */
async function readPage(study, candidate, url, percent, doing) {
  const readers = study.sources.filter(({ role }) => role === 'research.read');
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  const source = readers.find(({ hosts }) => hosts.includes(host)) ?? readers.find(({ id }) => id === READER);
  if (!source) return { ...EMPTY, url, problem: 'web access is turned off' };
  const answer = await ask(study, source, { url, withHtml: true }, {
    key: `deep:page:${keyOf(url)}`, doing, percent,
    keep: (page) => storePage(study, candidate, page),
  });
  return answer.ok ? answer.value
    : { ...EMPTY, url, problem: reasonFor(answer.message), gone: answer.gone === true };
}

const TOO_SHORT = 'it has hardly any text';
/** @type {Fetched} */
const EMPTY = { url: '', title: '', sourceId: '', date: '', dateFrom: '', kind: '', isData: false, problem: '' };

/**
 * For the list of pages that could not be read: short, and without the address, which stands there already.
 * @param {string} message
 */
const reasonFor = (message) => message.replace(/\s*https?:\/\/\S+/g, '').replace(/[.\s]+$/, '').trim().slice(0, 160)
  || 'it could not be opened';

/**
 * @param {Study} study
 * @param {Candidate} candidate
 * @param {{ url: string, title: string, text: string, date?: string, kind?: string, contentType?: string,
 *   html?: string }} page
 * @returns {Promise<Fetched>}
 */
async function storePage(study, candidate, { url, title, text, date = '', kind = '', contentType = '', html = '' }) {
  const { desk: { ctx }, collection } = study;
  const isData = /\bjson\b/i.test(contentType);
  // A text file has only the name of the file, and "README.md" does not say what it is about.
  const isFileName = candidate.title !== candidate.url && url.endsWith(`/${title}`);
  const name = (isFileName ? candidate.title : title) || candidate.title;
  const id = stored(ctx, { uri: url, title: name, text, collection, meta: { contentType } });
  if (!id) return { ...EMPTY, url, problem: TOO_SHORT, gone: true };
  const found = date ? { date, dateFrom: 'the page' }
    : candidate.date ? { date: candidate.date, dateFrom: 'the source that found it' } : await dateOf(study, url, html);
  return { url, title: name, sourceId: id, ...found, kind, isData, problem: '', readAt: ctx.services.clock.now() };
}

/**
 * The date by a tool that looks for it in the head of the page. Without one the page stays undated: a guessed date is
 * worse than none.
 * @param {Study} study
 * @param {string} url
 * @param {string} html
 */
async function dateOf({ sources, desk: { ctx } }, url, html) {
  const none = { date: '', dateFrom: '' };
  const tool = html && sources.find(({ role }) => role === 'research.date');
  if (!tool) return none;
  try {
    const { signal } = ctx;
    const { date, from = '' } = /** @type {{ date: string | null, from?: string }} */ (
      await tool.call({ url, html }, { signal, timeoutMs: tool.timeoutMs }));
    return date ? { date, dateFrom: from || 'the page' } : none;
  } catch (err) {
    rethrowIfControl(err);
    ctx.log('warn', `The date of a page could not be looked up: ${errorMessage(err)}`, { url });
    return none;
  }
}

/* ───────────── copies ───────────── */

/**
 * The new documents without those whose text is known. The groups are made anew each time: a page of this round can
 * show that two earlier ones have one origin.
 * @param {Study} study
 * @param {Document[]} ready of this round
 * @param {Document[]} batch
 * @returns {Document[]}
 */
function withoutCopies(study, ready, batch) {
  const known = [...study.documents, ...ready];
  for (const { page } of batch) page.id = `P${++study.found}`;
  // Two entries of a register have nearly the same sentences and are still about two packages.
  const origins = groupCopies([...known, ...batch].filter(({ page }) => page.kind !== 'package').map(({ page, text }) =>
    ({ id: page.id, url: page.url, text, date: page.date })));
  for (const { page } of [...known, ...batch]) page.origin = origins[page.id] ?? page.id;
  /** @type {Document[]} */
  const fresh = [];
  // The one that stands for its group comes first, so that the others are found to be its copies.
  for (const document of batch.toSorted((a, b) => Number(isFirst(b)) - Number(isFirst(a)))) {
    const { page } = document;
    const same = [...known, ...fresh].find((other) =>
      other.page.origin === page.origin || other.page.sourceId === page.sourceId);
    if (!same) {
      fresh.push(document);
      continue;
    }
    // Withdrawn stays withdrawn, whichever address tells it. That a page was read in a copy says nothing about another.
    if (!page.copyOf || page.warning === 'withdrawn') same.page.warning ||= page.warning;
    study.copies[same.page.id] = [...(study.copies[same.page.id] ?? []), page.url];
  }
  return batch.filter((document) => fresh.includes(document));
}

/** @param {Document} document */
const isFirst = ({ page }) => page.origin === page.id;
