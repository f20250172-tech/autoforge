// @ts-check
/**
 * Several short entries of registers and of sites for code in one reading call.
 *
 * A question for "all programs that do X" needs an entry for each of them, and a run has only a few calls for reading.
 * A program of ours wrote these texts from the fields of a register: a few sentences, and each of them names its thing.
 * So a model can read five of them side by side. It must not mix them up, and code looks after that: a statement
 * belongs to the one entry whose sentence it names, and it is bound to that page as if it had been read alone.
 */
import { callsLeft } from './budget.js';
import { bindClaims } from './claims.js';
import { hasCode } from './facts.js';
import { askModel, listIn } from './model.js';
import { bareName, isSame, ownNameOf } from './names.js';
import { readPrompt } from './prompts.js';
import { NOT_READ, pointLine, withoutOrders } from './read.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {import('./study.js').Document} Document
 * @typedef {import('./study.js').Study} Study
 */

/** An answer has room for so many statements. */
const ITEMS = 24;
/** With more of them side by side a weak model overlooks some. */
const MOST = 5;
/** A longer text is a page like any other. */
const MAX_CHARS = 2_000;
const NOT_THERE = 'the page does not say it';

/**
 * So many entries go into one call: each of them can answer every point.
 * @param {Study} study
 * @param {number} points that are open
 * @returns {number} 1: every page is read alone, because the question does not ask for things of a kind
 */
export function entriesPerCall({ brief, leads }, points) {
  if (brief.kind !== 'list' && leads.length === 0) return 1;
  return Math.max(2, Math.min(MOST, Math.floor(ITEMS / Math.max(1, points))));
}

/** Whether a candidate is such an entry. @param {import('./study.js').Candidate} candidate */
export const isEntry = ({ kind, text, sourceId, score }) => (kind === 'package' || kind === 'repository')
  && sourceId === '' && text !== '' && text.length <= MAX_CHARS && score !== Infinity;

/**
 * @param {Study} study
 * @param {Document[]} documents of entries that nobody has read yet
 * @param {Slot[]} slots what is still open
 * @param {{ key: string, perCall: number, percent: (share: number) => number }} options
 */
export async function readEntries(study, documents, slots, { key, perCall, percent }) {
  const { desk, brief } = study;
  const isList = slots.some(({ kind, of }) => kind === 'list' || of !== undefined);
  const calls = Math.ceil(documents.length / perCall);
  for (let i = 0; i < calls && callsLeft(desk.budget, 'read') > 0; i++) {
    const some = documents.slice(i * perCall, (i + 1) * perCall);
    const open = slots.filter(({ id }) => some.some(({ readFor }) => !readFor.has(id)));
    if (open.length === 0) continue;
    const names = some.map(({ page }) => ownNameOf(page));
    const nextId = 1 + Math.max(0, ...study.claims.map(({ id }) => Number(id.slice(1))));
    const read = await askModel(desk, {
      key: `${key}:${i + 1}`, stage: 'read', role: 'fast', purpose: 'research.deep.read',
      doing: `Reading ${some.length} entries, ${i + 1} of ${calls}: ${names.join(', ')}`,
      percent: percent(i / calls),
      prompt: () => readPrompt({
        question: brief.question, title: `${some.length} separate entries`, points: open.map(pointLine), items: ITEMS,
        isList, lines: linesOf(some, brief.question),
      }),
      use: (value) => {
        const found = listIn(value, 'items');
        if (!found) return null;
        /** @type {{ claims: Claim[], refused: string[], pages: number }} */
        const result = { claims: [], refused: [], pages: some.length };
        const { sorted, refused } = byEntry(found, some);
        for (const [at, { page, text, units, readFor }] of some.entries()) {
          // What the page cannot say was not asked of it alone, and here it is not taken from it either.
          const items = sorted[at].filter((item) => !readFor.has(String(item.slot ?? '').toUpperCase()));
          const bound = bindClaims({
            items, page, text, sentences: units, brief, nextId: nextId + result.claims.length,
          });
          result.claims.push(...bound.claims);
          result.refused.push(...bound.refused.map(({ why }) => why));
        }
        result.refused.push(...refused);
        return result;
      },
    });
    for (const document of some) {
      if (!read) {
        study.failed.push({ url: document.page.url, why: NOT_READ });
        continue;
      }
      for (const { id } of open) document.readFor.add(id);
      study.documents.push(document);
    }
    study.claims.push(...read?.claims ?? []);
    study.dropped.push(...read?.refused ?? []);
  }
}

/**
 * All sentences of all entries, numbered through. The line above each entry has no number, so nothing can rest on it.
 * @param {Document[]} documents
 * @param {string} question
 */
function linesOf(documents, question) {
  let before = 0;
  return documents.map(({ page, units }) => {
    const lines = units.map(({ n, text }) => `[${before + n}] ${text}`).join('\n');
    before += units.length;
    return `Entry: ${ownNameOf(page)}\n${withoutOrders(lines, question)}`;
  }).join('\n\n');
}

/**
 * What the model returned, for each entry with the numbers of its own sentences.
 * @param {Array<Record<string, any>>} items
 * @param {Document[]} documents
 * @returns {{ sorted: Array<Array<Record<string, any>>>, refused: string[] }}
 */
function byEntry(items, documents) {
  /** @type {Array<{ at: number, n: number }>} */
  const places = documents.flatMap(({ units }, at) => units.map(({ n }) => ({ at, n })));
  /** @type {Array<Array<Record<string, any>>>} */
  const sorted = documents.map(() => []);
  /** @type {string[]} */
  const refused = [];
  for (const item of items) {
    const said = Array.isArray(item.sentences) ? item.sentences : [item.sentences];
    const found = said.flatMap((n) => places[Number(String(n).replace(/[^\d-]/g, '') || Number.NaN) - 1] ?? []);
    const entries = [...new Set(found.map(({ at }) => at))];
    const isOne = entries.every((at) => isSameThing(documents[entries[0]], documents[at]));
    if (entries.length === 0 || !isOne || entries.some((at) => isAboutAnother(item, documents, at))) {
      refused.push(NOT_THERE);
      continue;
    }
    // The register and the project of one thing: each of them has to say it alone.
    for (const at of entries) {
      sorted[at].push({ ...item, sentences: found.filter((place) => place.at === at).map(({ n }) => n) });
    }
  }
  return { sorted, refused };
}

/**
 * Two entries are about one thing when the register gives the address of the project, and never because their names are
 * alike: "xlsx" and "node-xlsx" are two packages.
 * @param {Document} a
 * @param {Document} b
 */
const isSameThing = (a, b) => a === b || isProjectOf(a.page, b.page) || isProjectOf(b.page, a.page);

/** @param {import('./shapes.js').Page} page @param {import('./shapes.js').Page} entry of a package */
const isProjectOf = (page, entry) => page.kind === 'repository' && entry.kind === 'package'
  && (isSame(ownNameOf(page), ownNameOf(entry)) || isSame(ownNameOf(page), entry.home ?? ''));

/**
 * Whether a statement names another entry of the same call, of which the entry it rests on knows nothing.
 * @param {Record<string, any>} item
 * @param {Document[]} documents
 * @param {number} at of the entry whose sentences it names
 */
function isAboutAnother({ thing, claim }, documents, at) {
  const { page, text } = documents[at];
  const said = [thing, claim].filter((one) => typeof one === 'string').join('\n');
  return documents.some((other) => !isSameThing(documents[at], other)
    && [ownNameOf(other.page), bareName(ownNameOf(other.page))].some((name) =>
      hasCode(name, said) && !hasCode(name, `${text}\n${ownNameOf(page)}`)));
}
