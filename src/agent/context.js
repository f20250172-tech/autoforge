// @ts-check
/**
 * Compact views of a project for prompts: what each file offers, a map of the repository, and which files matter
 * for a question. Pattern based on purpose: it must cope with any language and with half-broken files.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isProbablyBinary, listFiles } from '../core/fsx.js';
import { isPlainObject, mapLimit } from '../core/util.js';
import { exportSurface } from './protocol.js';

/** Larger files are generated or data; reading them would cost much and say little. */
const MAX_FILE_BYTES = 500_000;
const MAX_FILES = 5_000;
const MAX_ENTRIES = 40;
const MAX_CSS_SELECTORS = 30;
const MAX_ENTRY_CHARS = 200;
const READ_CONCURRENCY = 8;

/* ------------------------------------------------------------------------------------------------
 * One file
 * ---------------------------------------------------------------------------------------------- */

/**
 * Short description of what a file provides: exported signatures, selectors, keys…
 * @param {string} filePath only its extension matters
 * @param {string} content
 * @returns {string[]} at most 40 single-line entries
 */
export function summarizeFile(filePath, content) {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const extension = path.posix.extname(filePath.replaceAll('\\', '/')).toLowerCase();
  return summaryFor(extension, text)
    .map((entry) => clean(entry).slice(0, MAX_ENTRY_CHARS))
    .filter((entry) => entry.trim() !== '')
    .slice(0, MAX_ENTRIES);
}

/** @param {string} extension @param {string} text @returns {string[]} */
function summaryFor(extension, text) {
  switch (extension) {
    case '.js':
    case '.mjs':
    case '.cjs':
    case '.jsx':
    case '.ts':
    case '.mts':
    case '.tsx':
      return summarizeScript(text);
    case '.py':
      return text.split('\n').filter((l) => /^\s*(?:async\s+def|def|class)\s+\w/.test(l)).map((l) => l.trimEnd());
    case '.html':
    case '.htm':
      return summarizeHtml(text);
    case '.css':
      return cssSelectors(text);
    case '.json':
      return summarizeJson(text);
    default:
      return firstLines(text);
  }
}

/** @param {string} text */
function firstLines(text) {
  /** @type {string[]} */
  const out = [];
  for (const line of text.split('\n')) {
    if (line.trim() !== '') out.push(line.trim());
    if (out.length === 3) break;
  }
  return out;
}

/** Exports first: they are what other files can use. @param {string} text */
function summarizeScript(text) {
  const out = exportSurface(text);
  for (const line of text.split('\n')) {
    const local = /^(?:async\s+)?(function\s*\*?|class)\s*([A-Za-z_$][\w$]*)/.exec(line);
    if (local) out.push(`${local[1].startsWith('class') ? 'class' : 'function'} ${local[2]}`);
    else if (/^(?:module\.)?exports(?:\.[\w$]+)?\s*=/.test(line)) out.push(line);
  }
  return out;
}

/** @param {string} text */
function summarizeHtml(text) {
  /** @type {string[]} */
  const out = [];
  const title = /<title[^<>]*>([^<]*)/i.exec(text);
  if (title) out.push(`title: ${title[1].trim()}`);
  for (const tag of text.matchAll(/<(form|section)\b([^<>]*)>/gi)) {
    const id = /(?:^|\s)id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag[2]);
    if (id) out.push(`${tag[1].toLowerCase()}#${id[1] ?? id[2] ?? id[3]}`);
  }
  return out;
}

/** Top-level selectors and at-rules. @param {string} text @returns {string[]} */
function cssSelectors(text) {
  /** @type {Set<string>} */
  const found = new Set();
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length && found.size < MAX_CSS_SELECTORS; i++) {
    const ch = text[i];
    let token = ch;
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") { // braces inside strings do not count
      let end = i + 1;
      while (end < text.length && text[end] !== ch && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1;
      token = text.slice(i, end + 1);
      i = end;
    }
    if (token === '{') {
      if (depth === 0 && current.trim()) found.add(current.trim().replace(/\s+/g, ' '));
      depth++;
    } else if (token === '}') {
      depth = Math.max(0, depth - 1);
    } else if (token !== ';') {
      if (depth === 0) current += token;
      continue;
    }
    current = '';
  }
  return [...found];
}

/** @param {string} text */
function summarizeJson(text) {
  try {
    const value = JSON.parse(text);
    if (Array.isArray(value)) return [`array of ${value.length} items`];
    if (isPlainObject(value)) return Object.keys(value);
  } catch {
    // Invalid or commented JSON: its first lines still say something.
  }
  return firstLines(text);
}

/** One line without control characters, so that a file cannot forge the layout of a prompt. @param {string} text */
function clean(text) {
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ');
}

/* ------------------------------------------------------------------------------------------------
 * The whole project
 * ---------------------------------------------------------------------------------------------- */

/**
 * @param {string} workspace @param {string} rel
 * @returns {Promise<{ text: string } | { skipped: string }>}
 */
async function readProjectFile(workspace, rel) {
  const file = path.join(workspace, rel);
  try {
    const { size } = await fsp.stat(file);
    if (size > MAX_FILE_BYTES) return { skipped: `${Math.round(size / 1000)} kB` };
    const bytes = await fsp.readFile(file);
    return isProbablyBinary(bytes) ? { skipped: 'binary' } : { text: bytes.toString('utf8') };
  } catch (err) {
    return { skipped: err.code === 'ENOENT' ? 'removed' : 'unreadable' };
  }
}

/** @param {string} text */
function countLines(text) {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * Sorted list of all files, each with its line count and an indented summary. When the summaries do not fit, the
 * longest ones are shortened first, so small files keep theirs. Every path is always listed, even if the paths alone
 * exceed `maxChars`.
 * @param {string} workspace
 * @param {{ maxChars?: number, ignore?: readonly string[] }} [options] `ignore` replaces the default ignore list
 * @returns {Promise<string>}
 */
export async function buildRepoMap(workspace, options = {}) {
  const { maxChars = 8_000, ignore } = options;
  const files = await listFiles(workspace, ignore ? { ignore } : {});
  const entries = await mapLimit(files, READ_CONCURRENCY, async (rel) => {
    const file = await readProjectFile(workspace, rel);
    const name = clean(rel);
    if ('skipped' in file) return { head: `${name} (${file.skipped})`, summary: [] };
    const lines = summarizeFile(rel, file.text).map((line) => `  ${line}`);
    return { head: `${name} (${countLines(file.text)})`, summary: lines };
  });

  /** Cost of lines including their line breaks. @param {string[]} lines */
  const cost = (lines) => lines.reduce((sum, line) => sum + line.length + 1, 0);
  const room = maxChars + 1 - cost(entries.map((e) => e.head)); // +1: the last line has no line break
  const cap = fairCap(entries.map((e) => cost(e.summary)), room);
  return entries
    .flatMap((entry) => [entry.head, ...(cost(entry.summary) <= cap ? entry.summary : cutTo(entry.summary, cap))])
    .join('\n');
}

/**
 * The largest limit L for which the sum of min(size, L) stays within `room`.
 * @param {number[]} sizes @param {number} room
 */
function fairCap(sizes, room) {
  const sorted = [...sizes].sort((a, b) => a - b);
  let left = Math.max(0, room);
  for (let i = 0; i < sorted.length; i++) {
    const share = left / (sorted.length - i);
    if (sorted[i] > share) return Math.floor(share);
    left -= sorted[i];
  }
  return Infinity;
}

/** @param {string[]} lines @param {number} cap */
function cutTo(lines, cap) {
  const more = '  …';
  /** @type {string[]} */
  const kept = [];
  let left = cap - more.length - 1;
  if (left < 0) return kept;
  for (const line of lines) {
    left -= line.length + 1;
    if (left < 0) break;
    kept.push(line);
  }
  return [...kept, more];
}

/* ------------------------------------------------------------------------------------------------
 * Relevance
 * ---------------------------------------------------------------------------------------------- */

const STOP_WORDS = new Set((
  'a an and are as at be been but by can could do does for from had has have how i if in into is it its make me my no '
  + 'not of on or our please should so some that the their them then there these they this to use was we were what '
  + 'when where which who why will with would you your'
).split(' '));
/** A word in the path says more about a file than a word somewhere in its text. */
const PATH_WEIGHT = 5;

/** Words of prose and of identifiers: `getUserName` → get, user, name. @param {string} text @returns {string[]} */
function words(text) {
  return (text
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2') // `HTTPServer`
    .toLowerCase()
    .match(/\p{L}+|\p{N}+/gu) ?? [])
    .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w)); // `users` finds `user`
}

/**
 * Files that share words with the query, best first. Words that occur in few files count more.
 * @param {string} workspace
 * @param {string} query
 * @param {{ limit?: number }} [options]
 * @returns {Promise<Array<{ path: string, score: number }>>} only files with at least one matching word
 */
export async function selectRelevantFiles(workspace, query, options = {}) {
  const { limit = 8 } = options;
  const kept = query.split(/\s+/).filter((w) => !STOP_WORDS.has(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
  const terms = [...new Set(words(kept.join(' ')))].filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  if (terms.length === 0 || limit <= 0) return [];

  const files = await listFiles(workspace, { maxFiles: MAX_FILES });
  const counted = await mapLimit(files, READ_CONCURRENCY, async (rel) => {
    const file = await readProjectFile(workspace, rel);
    if ('skipped' in file) return null;
    const counts = new Map(terms.map((term) => [term, 0]));
    for (const word of words(file.text)) {
      const count = counts.get(word);
      if (count !== undefined) counts.set(word, count + 1);
    }
    const inPath = new Set(words(rel));
    return { path: rel, weights: terms.map((term) => (
      (inPath.has(term) ? PATH_WEIGHT : 0) + Math.log2(1 + (counts.get(term) ?? 0))
    )) };
  });
  const usable = counted.filter((entry) => entry !== null);
  const rarity = terms.map((_, i) => {
    const having = usable.filter((entry) => entry.weights[i] > 0).length;
    return Math.log(1 + usable.length / Math.max(1, having));
  });
  return usable
    .map((entry) => {
      const score = entry.weights.reduce((sum, weight, i) => sum + weight * rarity[i], 0);
      return { path: entry.path, score: Math.round(score * 1000) / 1000 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .slice(0, limit);
}
