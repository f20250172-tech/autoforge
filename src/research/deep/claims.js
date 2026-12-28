// @ts-check
/**
 * Claims: what one page says about one open point, always together with the words of the page.
 *
 * The model names the sentences and code copies the quote, because weak models invent quotes and links but point at the
 * right sentence most of the time. Nothing a page says is ever an order here: it is only text that gets quoted.
 */
import { compareClaims, differentPlace, differentTime, differentUnit, sameContext, words } from './agreement.js';
import { independentOrigins } from './copies.js';
import { factsIn, namesIn, readableDate, sameQuantity } from './facts.js';
import { siteOf } from './source-class.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Conflict} Conflict
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Sentence} Sentence
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {(claim: { text: string, value?: string, unit?: string, year?: string }, quote: string)
 *   => { ok: boolean, problems: string[] }} Guard whether the quote says all that the claim says
 */

const MAX_CLAIMS = 12;
const MAX_SENTENCES = 3;
const MAX_QUOTE = 600;
const MAX_TEXT = 300;
const GAP = ' [...] ';

/**
 * Turns what a model returned for one page into claims.
 *
 * A claim that says more than its sentences is not lost: the quote takes its place, when it can answer the point.
 * @param {object} input
 * @param {unknown} input.items as the model returned them: `{ slot, sentences, claim, value?, unit?, year?, place? }`
 * @param {Page} input.page
 * @param {Sentence[]} input.sentences of the page
 * @param {Brief} input.brief
 * @param {number} input.nextId number of the first new claim
 * @param {Guard} input.guard
 * @returns {{ claims: Claim[], refused: Array<{ why: string, item: unknown }>,
 *   replaced: Array<{ id: string, said: string, problems: string[] }> }} `why` can be shown to a reader; `replaced`:
 *   what the model had written where now the quote stands
 */
export function bindClaims({ items, page, sentences, brief, nextId, guard }) {
  /** @type {ReturnType<typeof bindClaims>} */
  const result = { claims: [], refused: [], replaced: [] };
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const refuse = (/** @type {string} */ why) => void result.refused.push({ why, item });
    const fields = readItem(item);
    const point = fields && findSlot(brief, fields.slot);
    if (!fields || !point) { refuse('it fits none of the points we looked for'); continue; }
    const quoted = quoteOf(sentences, fields.sentences, fields.value);
    if (!quoted) { refuse('the sentences it rests on do not exist'); continue; }
    const mark = [point.slot.id, fields.claim, fields.claim ? '' : quoted.quote].join('\n').toLowerCase();
    if (seen.has(mark)) { refuse('the page had said it already'); continue; }
    if (result.claims.length >= MAX_CLAIMS) { refuse('the page had said enough already'); continue; }
    const year = stands(fields.year, quoted.quote) ? fields.year : '';
    const place = fields.place && has(words(quoted.quote), words(fields.place)) ? fields.place : '';
    const { claim: text, value, unit } = fields;
    const when = year && { year };
    const wordable = /\p{L}/u.test(text) && text.length <= MAX_TEXT;
    const check = wordable
      ? guard({ text, ...(value && { value }), ...(value && unit && { unit }), ...when }, quoted.quote)
      : { ok: false, problems: [] };
    if (!check.ok && !answers(point, quoted.quote)) {
      refuse('the page does not say it');
      continue;
    }
    seen.add(mark);
    const id = `C${nextId + result.claims.length}`;
    const keepsValue = value !== '' && (check.ok || stands(`${value} ${unit}`, quoted.quote));
    if (!check.ok) result.replaced.push({ id, said: text, problems: check.problems });
    result.claims.push({
      id, slot: point.slot.id, text: check.ok ? text : quoted.quote,
      ...(keepsValue && { value, ...(unit && { unit }) }), ...when, ...(place && { place }),
      page: page.id, ...quoted, isQuote: !check.ok, support: 'not asked',
    });
  }
  return result;
}

/** @param {unknown} item */
function readItem(item) {
  if (item === null || typeof item !== 'object') return null;
  const fields = /** @type {Record<string, unknown>} */ (item);
  const text = (/** @type {string} */ name) => {
    const value = fields[name];
    return typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim() : '';
  };
  const list = Array.isArray(fields.sentences) ? fields.sentences : [fields.sentences];
  return {
    slot: text('slot').toUpperCase(),
    sentences: list.map((n) => Number(String(n).replace(/[^\d-]/g, '') || Number.NaN)),
    // The model likes to add the numbers of the sentences to its text.
    claim: text('claim').replace(/\s*\[\d+(?:,\s*\d+)*\]/g, '').trim(),
    value: text('value'), unit: text('unit'), year: text('year'), place: text('place'),
  };
}

/** @param {Brief} brief @param {string} id */
function findSlot(brief, id) {
  for (const part of brief.parts) {
    const slot = part.slots.find((candidate) => candidate.id.toUpperCase() === id);
    if (slot) return { slot, part };
  }
  return null;
}

/**
 * @param {Sentence[]} sentences
 * @param {number[]} wanted
 * @param {string} value the piece around it is taken when a single sentence is too long
 * @returns {{ sentences: number[], quote: string } | null} null when no wanted sentence exists
 */
function quoteOf(sentences, wanted, value) {
  const found = [...new Set(wanted)].flatMap((n) => sentences.find((sentence) => sentence.n === n) ?? [])
    .slice(0, MAX_SENTENCES).sort((a, b) => a.n - b.n);
  if (found.length === 0) return null;
  const join = () => found.reduce((quote, { n, text }, i) =>
    (i === 0 ? text : `${quote}${n === found[i - 1].n + 1 ? ' ' : GAP}${text}`), '');
  while (found.length > 1 && join().length > MAX_QUOTE) found.pop();
  return { sentences: found.map(({ n }) => n), quote: pieceOf(join(), value) };
}

/** @param {string} text @param {string} value */
function pieceOf(text, value) {
  if (text.length <= MAX_QUOTE) return text;
  const at = Math.max(0, text.indexOf(value), value ? text.indexOf(value.split(' ')[0]) : 0);
  const from = Math.max(0, Math.min(at - MAX_QUOTE / 2, text.length - MAX_QUOTE));
  let piece = text.slice(from, from + MAX_QUOTE);
  if (from > 0) piece = `[...] ${piece.replace(/^\S*\s+/, '')}`;
  return from + MAX_QUOTE < text.length ? `${piece.replace(/\s+\S*$/, '')} [...]` : piece;
}

/** Whether a number, a date or a name really stands in the quote. @param {string} value @param {string} quote */
function stands(value, quote) {
  const [said, known] = [factsIn(value).quantities, factsIn(quote).quantities];
  if (said.length > 0) return said.every((quantity) => known.some((other) => sameQuantity(quantity, other)));
  return has(words(quote), words(value));
}

/** @param {string[]} all @param {string[]} wanted */
const has = (all, wanted) => wanted.length > 0 && wanted.every((word) => all.includes(word));

/**
 * Whether the bare words of a page can answer a point.
 * @param {{ slot: Slot, part: import('./shapes.js').Part }} point
 * @param {string} quote
 */
function answers({ slot, part }, quote) {
  const { dates, quantities } = factsIn(quote);
  if (slot.kind === 'number') return quantities.length > 0;
  if (slot.kind === 'date') {
    return dates.length > 0 || quantities.some(({ written, plain }) => plain && /^[12]\d{3}$/.test(written));
  }
  if (slot.kind === 'name') return namesIn(quote).length > 0;
  const asked = words(`${slot.ask} ${part.question}`);
  return words(quote).some((word) => asked.includes(word));
}

/* ───────────── the same, or not ───────────── */

/** Who is quoted first when several say the same. @type {readonly import('./shapes.js').SourceClass[]} */
const BEST_FIRST = ['authority', 'study', 'data', 'maker', 'reference', 'press', 'unknown', 'community', 'shop'];
/** Here a new page takes back an old one. Two studies, or two comments, stand side by side. */
const REPLACING = new Set(['authority', 'data', 'maker', 'reference', 'press']);

/**
 * Puts claims together that say the same about the same slot. A claim has to agree with every member of a group.
 * Withdrawn papers stay visible, but are no evidence.
 * @param {Claim[]} claims
 * @param {Page[]} pages
 * @param {Brief} brief
 * @returns {ClaimGroup[]}
 */
export function mergeClaims(claims, pages, brief) {
  /** @type {Claim[][]} */
  const groups = [];
  for (const claim of claims) {
    if (claim.support === 'no') continue;
    const kind = kindOf(brief, claim.slot);
    const group = groups.find((members) => members.every((other) =>
      other.slot === claim.slot && sameContext(other, claim) && compareClaims(other, claim, kind) === 'same'));
    if (group) group.push(claim);
    else groups.push([claim]);
  }
  const pageOf = new Map(pages.map((page) => [page.id, page]));
  return groups.map((members, i) => {
    const sound = members.flatMap(({ page }) => pageOf.get(page) ?? [])
      .filter(({ warning }) => warning !== 'withdrawn');
    return {
      id: `G${i + 1}`, slot: members[0].slot, lead: leadOf(members, pageOf).id, claims: members.map(({ id }) => id),
      origins: independentOrigins(sound), classes: [...new Set(sound.map((page) => page.class))],
      newest: sound.flatMap(({ date }) => date ?? []).sort().at(-1) ?? null,
    };
  });
}

/** @param {Brief} brief @param {string} id */
const kindOf = (brief, id) => findSlot(brief, id.toUpperCase())?.slot.kind ?? 'explanation';

/** @param {Claim[]} members @param {Map<string, Page>} pageOf */
function leadOf(members, pageOf) {
  const rank = (/** @type {Claim} */ { page, support, isQuote }) => {
    const { warning, class: kind } = pageOf.get(page) ?? { warning: '', class: 'unknown' };
    return [warning === 'withdrawn', support !== 'all', isQuote, BEST_FIRST.indexOf(kind)].map(Number);
  };
  return members.toSorted((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    const at = x.findIndex((value, i) => value !== y[i]);
    return at === -1 ? 0 : x[at] - y[at];
  })[0];
}

/**
 * Where groups of one slot do not agree. What the fields explain gets its sentence here; the rest is `open`.
 * @param {ClaimGroup[]} groups
 * @param {Page[]} pages
 * @param {Claim[]} claims
 * @param {Brief} brief
 * @returns {Conflict[]} at most one of each sort for a slot, the open one first
 */
export function conflictsOf(groups, pages, claims, brief) {
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const pageOf = new Map(pages.map((page) => [page.id, page]));
  /** @type {Voice[]} */
  const voices = groups.filter(({ classes }) => classes.length > 0).map((group) => ({
    group, lead: /** @type {Claim} */ (claimOf.get(group.lead)),
    newest: group.claims.flatMap((id) => pageOf.get(claimOf.get(id)?.page ?? '') ?? [])
      .find(({ date, warning }) => date !== null && date === group.newest && warning !== 'withdrawn') ?? null,
  }));
  return [...new Set(voices.map(({ group }) => group.slot))].flatMap((slot) => {
    const kind = kindOf(brief, slot);
    if (kind === 'list') return []; // several answers are what was asked for
    const ofSlot = voices.filter(({ group }) => group.slot === slot);
    /** @type {Map<Conflict['likely'], Set<Voice>>} */
    const found = new Map([['open', new Set()]]);
    for (const [i, a] of ofSlot.entries()) {
      for (const b of ofSlot.slice(i + 1)) {
        if (compareClaims(a.lead, b.lead, kind) !== 'different') continue;
        const likely = reasonOf(a, b);
        found.set(likely, (found.get(likely) ?? new Set()).add(a).add(b));
      }
    }
    return [...found].filter(([, set]) => set.size > 0).map(([likely, set]) => {
      const involved = ofSlot.filter((voice) => set.has(voice));
      return { slot, groups: involved.map(({ group }) => group.id), likely, sentence: explain(likely, involved, kind) };
    });
  });
}

/** @typedef {{ group: ClaimGroup, lead: Claim, newest: Page | null }} Voice `newest`: the page with the newest date */

/** @param {Voice} a @param {Voice} b @returns {Conflict['likely']} */
function reasonOf(a, b) {
  if (differentUnit(a.lead, b.lead)) return 'other unit';
  if (differentTime(a.lead, b.lead)) return 'other time';
  if (differentPlace(a.lead, b.lead)) return 'other place';
  return a.newest && b.newest && replaces(a.newest, b.newest) ? 'replaced' : 'open';
}

/**
 * Whether one of two pages takes back the other: the same sort of source, or the same site, and plainly newer.
 * @param {Page} a
 * @param {Page} b
 */
function replaces(a, b) {
  const site = (/** @type {Page} */ { url }) => (URL.canParse(url) ? siteOf(new URL(url).hostname) : url);
  const alike = REPLACING.has(a.class) && REPLACING.has(b.class) && (a.class === b.class || site(a) === site(b));
  return alike && isNewer(String(a.date), String(b.date)) !== isNewer(String(b.date), String(a.date));
}

/** As far as both dates are known: April 2024 is not newer than 2024. @param {string} a @param {string} b */
function isNewer(a, b) {
  const length = Math.min(a.length, b.length);
  return a.slice(0, length) > b.slice(0, length);
}

/** @param {Conflict['likely']} likely @param {Voice[]} voices @param {import('./shapes.js').SlotKind} kind */
function explain(likely, voices, kind) {
  const what = kind === 'number' ? 'numbers' : 'answers';
  const list = (/** @type {Voice[]} */ some, /** @type {(voice: Voice) => string} */ note) =>
    some.map((voice) => `${readableValue(voice.lead)}${note(voice)}`).join(', ');
  if (likely === 'other unit') return `The sources count in different units: ${list(voices, () => '')}.`;
  if (likely === 'other time') {
    const inOrder = voices.toSorted((a, b) => String(a.lead.year).localeCompare(String(b.lead.year)));
    const years = list(inOrder, ({ lead }) => ` (${lead.year ?? 'year not named'})`);
    return `The ${what} are from different times: ${years}.`;
  }
  if (likely === 'other place') {
    const places = list(voices, ({ lead }) => ` (${lead.place ?? 'place not named'})`);
    return `The ${what} are about different places: ${places}.`;
  }
  if (likely === 'open') return '';
  const day = (/** @type {Voice} */ { newest }) => readableDate(String(newest?.date));
  const [first, ...older] = voices.toSorted((a, b) =>
    (isNewer(String(a.newest?.date), String(b.newest?.date)) ? -1 : 1));
  const others = older.length === 1 ? 'An older one of the same kind says' : 'Older ones of the same kind say';
  return `The newest source (${day(first)}) says ${readableValue(first.lead)}. ${others} ${
    list(older, (voice) => ` (${day(voice)})`)}.`;
}

/** @param {Pick<Claim, 'value' | 'unit' | 'text'>} claim */
export function readableValue({ value, unit, text }) {
  if (!value) return `“${text}”`;
  return unit === '%' ? `${value}%` : [value, unit].filter(Boolean).join(' ');
}
