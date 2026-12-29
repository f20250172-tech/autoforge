// @ts-check
/**
 * Which documents are copies of one text, before any of them is read.
 *
 * About one news article in five is a near copy of another one, and a weak model takes three reprints for three
 * witnesses. The thresholds come from a study of news in English (docs/design/research-bot/DECISIONS.md, R8).
 */
import { originalOf, siteOf } from './source-class.js';

/** @typedef {import('./shapes.js').Page} Page */
/** @typedef {{ id: string, url: string, text: string, date?: string | null }} Document */

const RUN_WORDS = 5;
const ALIKE = 0.6;
/** An extract of 120 words from a story of 600 is not "alike" (0.19), but it is wholly contained. */
const CONTAINED = 0.8;
const MIN_EXTRACT_WORDS = 40;
/** Shorter than this share of the longest text, a document cannot stand for its group. */
const NEARLY_WHOLE = 0.8;

/**
 * For each document the id of the one that stands for its group: the oldest of those that have nearly the whole text.
 * The oldest is the most likely original. But an extract is often older than the page that is worth reading, and many
 * pages have no date, so length comes first. A document alone stands for itself.
 *
 * Each text is compared with the longest of a group only. Otherwise two different texts would be joined because a third
 * page has both of them.
 * @param {Document[]} documents
 * @returns {Record<string, string>}
 */
export function groupCopies(documents) {
  const texts = documents.map((document) => ({ document, ...runsOf(document.text) })).sort((a, b) => b.words - a.words);
  /** @type {Map<string, typeof texts>} */
  const byWork = new Map();
  for (const text of texts) {
    const work = workOf(text.document.url) || text.document.id;
    byWork.set(work, [...(byWork.get(work) ?? []), text]);
  }
  // Each work, and the works among each other, with the longest text first.
  const works = [...byWork.values()];
  /** @type {typeof works} */
  const groups = [];
  for (const work of works) {
    const group = groups.find(([longest]) => areCopies(longest, work[0]));
    if (group) group.push(...work);
    else groups.push(work);
  }
  /** @type {Array<[string, string]>} */
  const origins = groups.flatMap((group) => {
    const whole = group.filter(({ words }) => words >= NEARLY_WHOLE * group[0].words).map(({ document }) => document);
    const [oldest] = whole.filter(({ date }) => date).sort((a, b) => (String(a.date) < String(b.date) ? -1 : 1));
    return group.map(({ document }) => /** @type {[string, string]} */ ([document.id, (oldest ?? whole[0]).id]));
  });
  const originOf = new Map(origins);
  return Object.fromEntries(documents.map(({ id }) => [id, /** @type {string} */ (originOf.get(id))]));
}

/**
 * What tells that two addresses lead to the same work: its DOI, else the address without what does not matter in it.
 * @param {string} url
 */
function workOf(url) {
  url = originalOf(url);
  if (!URL.canParse(url)) return url;
  const { hostname, pathname, port, searchParams } = new URL(url);
  const host = hostname.replace(/^www\./, '');
  const preprint = host === 'arxiv.org' ? /^\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})/.exec(pathname)?.[1] : undefined;
  const doi = preprint ? `10.48550/arxiv.${preprint}` : /10\.\d{4,9}\/[^\s?#&]+/.exec(decoded(pathname))?.[0];
  if (doi) return `doi:${doi.toLowerCase().replace(/(?:\/|v\d+|\.(?:full|pdf|abstract|html?|full-text))+$/, '')}`;
  for (const name of [...searchParams.keys()]) if (/^(?:utm_|gclid$|fbclid$)/.test(name)) searchParams.delete(name);
  searchParams.sort();
  return `${host}${port && `:${port}`}${pathname.replace(/\/$/, '')}?${searchParams}`;
}

/** @param {string} path */
function decoded(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // a "%" that is no escape
  }
}

/**
 * The runs of five words as sorted numbers without doubles: two lists of 40,000 are compared in well under a
 * millisecond.
 * @param {string} text
 * @returns {{ words: number, runs: Uint32Array }}
 */
function runsOf(text) {
  const words = text.toLowerCase().replaceAll('\u00ad', '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const hashes = words.map(hashOf);
  const runs = new Uint32Array(Math.max(0, words.length - RUN_WORDS + 1));
  for (let i = 0; i < runs.length; i++) {
    let hash = 0;
    for (let k = 0; k < RUN_WORDS; k++) hash = Math.imul(hash ^ hashes[i + k], 0x9e3779b1) ^ (hash >>> 15);
    runs[i] = hash;
  }
  runs.sort();
  return { words: words.length, runs: runs.filter((run, i) => i === 0 || run !== runs[i - 1]) };
}

/** FNV-1a. @param {string} word */
function hashOf(word) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 0x01000193);
  return hash;
}

/** @param {{ words: number, runs: Uint32Array }} a @param {{ words: number, runs: Uint32Array }} b */
function areCopies(a, b) {
  const [short, long] = a.runs.length < b.runs.length ? [a, b] : [b, a];
  if (short.runs.length === 0) return false;
  let shared = 0;
  for (let i = 0, k = 0; i < short.runs.length && k < long.runs.length;) {
    const [x, y] = [short.runs[i], long.runs[k]];
    if (x === y) shared++;
    if (x <= y) i++;
    if (y <= x) k++;
  }
  if (shared / (short.runs.length + long.runs.length - shared) >= ALIKE) return true;
  return short.words >= MIN_EXTRACT_WORDS && shared / short.runs.length >= CONTAINED;
}

/**
 * How many of these pages speak for themselves, as far as can be told: copies count once, and so do several pages of
 * one publisher. A study or a comment has its own author, whoever publishes it. The entry of a package and the
 * repository that it names are written by the same people, often in the same words, so both are one voice.
 * @param {Array<Pick<Page, 'url' | 'origin' | 'class' | 'home'>>} pages
 * @returns {number}
 */
export function independentOrigins(pages) {
  /** @type {string[][]} the marks of pages that belong together */
  let groups = [];
  for (const page of pages) {
    const code = page.home || codeIn(page);
    const marks = [`text ${page.origin}`, `from ${publisherOf(page)}`, ...(code ? [`code ${code}`] : [])];
    const linked = groups.filter((group) => group.some((mark) => marks.includes(mark)));
    groups = [...groups.filter((group) => !linked.includes(group)), [...linked.flat(), ...marks]];
  }
  return groups.length;
}

/** The hosts on which "/owner/name" is a project. */
const CODE_HOST = /(?:^|\.)(?:github|githubusercontent|gitlab|codeberg)\.(?:com|org)$/;

/**
 * The project whose own page this is. A problem that somebody reported there has an author of its own.
 * @param {Pick<Page, 'url' | 'class'>} page
 * @returns {string} "owner/name" in small letters; '' for any other page
 */
function codeIn({ url: address, class: kind }) {
  const url = originalOf(address);
  if (kind === 'community' || !URL.canParse(url)) return '';
  const { hostname, pathname } = new URL(url);
  const [owner, name] = pathname.split('/').filter(Boolean);
  return CODE_HOST.test(hostname) && owner && name ? `${owner}/${name}`.toLowerCase().replace(/\.git$/, '') : '';
}

/** @param {Pick<Page, 'url' | 'class'>} page */
function publisherOf({ url: address, class: kind }) {
  const url = originalOf(address);
  if (!URL.canParse(url) || kind === 'study' || kind === 'community') return workOf(url);
  const { hostname, pathname } = new URL(url);
  // One project on a site for code: its pages and its files.
  const onGithub = /(?:^|\.)(?:github|githubusercontent)\.com$/.test(hostname);
  return onGithub ? `github.com/${pathname.split('/').find(Boolean) ?? ''}` : siteOf(hostname);
}
