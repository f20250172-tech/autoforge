// @ts-check
/**
 * A point of the plan that asks for several things at once: "version, licence and number of downloads".
 *
 * One statement about the licence made the whole point look answered, and nobody was told that the downloads are
 * missing. So the things that can be told apart by their words are looked for one by one. A thing that has no line in
 * the table below is not judged: "not found" must not be said of something that stands there in other words.
 */
import { factsIn } from './facts.js';

/** @typedef {import('./shapes.js').Claim} Claim */

/**
 * What is asked for, and by which words a statement shows that it speaks of it. `date`: only with a date or a year.
 * @type {ReadonlyArray<{ asked: RegExp, shown: RegExp, date?: boolean }>}
 */
const THINGS = Object.freeze([
  { asked: /licen[cs]e|lizenz/i, shown: /licen[cs]|lizenz|\b(?:MIT|A?GPL|Apache|BSD|ISC|MPL)\b|public domain/i },
  { asked: /download/i, shown: /download|heruntergeladen/i },
  { asked: /\bstars?\b|\bsterne?\b/i, shown: /\bstars?\b|\bstarred\b|\bsterne?\b/i },
  { asked: /\bfollowers?\b/i, shown: /\bfollow/i },
  { asked: /\bforks?\b/i, shown: /\bfork/i },
  { asked: /\bcontributors?\b/i, shown: /\bcontribut/i },
  {
    asked: /\bage\b|\balter\b|\bfirst (?:version|release|publi)|\berste[nrs]? (?:version|veröffentlichung)|founded/i,
    shown: /\bfirst|since|start|creat|found(?:ed|ing)|beg[au]n|launch|born|built|years? old|seit|erste|gegründet/i,
    date: true,
  },
  {
    asked: /(?:current|newest|latest|neueste|aktuelle)\S* version|^version$/i,
    shown: /version|release|\bv?\d+\.\d+/i,
  },
  {
    asked: /\blast (?:change|update|commit)|\bletzte\S* (?:änderung|aktualisierung)/i,
    shown: /\blast|latest|newest|updated|changed|zuletzt|letzte|neueste/i, date: true,
  },
  {
    asked: /\bprices?\b|\bcosts?\b|\bfees?\b|\bpreise?\b|\bkosten\b|gebühr/i,
    shown: /pric|cost|\bfees?\b|\bfree\b|[€$£]|\beuros?\b|dollar|pound|preis|koste|gebühr/i,
  },
  { asked: /height|höhe/i, shown: /high|height|tall|hoch|hohe|höhe/i },
  { asked: /length|länge/i, shown: /long|length|lang|länge/i },
  { asked: /width|breite/i, shown: /wide|width|breit/i },
  { asked: /depth|tiefe/i, shown: /deep|depth|tief/i },
  { asked: /weight|gewicht/i, shown: /weigh|heavy|gewicht|wieg|schwer|\bkg\b|\b(?:kilo)?grams?\b/i },
  { asked: /\bspeed|geschwindigkeit/i, shown: /speed|fast|quick|per second|\/s\b|km\/h|mph|schnell|geschwind/i },
  { asked: /population|inhabitants|einwohner/i, shown: /population|inhabitants|people|residents|einwohner|menschen/i },
  { asked: /side effects?|nebenwirkung/i, shown: /side effect|adverse|nebenwirkung|unerwünscht/i },
  { asked: /\bnoise|lautstärke/i, shown: /noise|loud|quiet|\bdb\b|decibel|laut|leise|dezibel/i },
  { asked: /opening (?:hours|times)|öffnungszeiten/i, shown: /\bopen|\bclos|geöffnet|öffnet|schließt|geschlossen/i },
]);

const BETWEEN = /\s*[,;]\s*(?:(?:and|or|und|oder|sowie)\s+)?|\s+(?:and|und|sowie|as well as|plus)\s+/i;
/** "The last change or the newest version" asks for one thing, and either of them is the answer. */
const EITHER = /\s(?:or|oder)\s/i;
/** What a point is looked for, "(shows whether it is still maintained)", is no second thing. */
const ASIDE = /\([^)]*\)/g;
/** The words above are English and German. In another language nothing would be found. */
const READ = new Set(['en', 'de']);

/**
 * The things in one point about which no statement says anything.
 * @param {string} ask
 * @param {Claim[]} claims that were found for the point
 * @returns {string[]} in the words of the plan; empty when it asks for one thing only
 */
export function missingParts(ask, claims) {
  if (claims.length === 0 || claims.some(({ lang }) => lang && !READ.has(lang.slice(0, 2)))) return [];
  const pieces = ask.replace(ASIDE, ' ').split(BETWEEN).map((words) => words.trim()).filter(Boolean).map((words) =>
    ({ words, things: THINGS.filter(({ asked }) => asked.test(words)), isEither: EITHER.test(words) }));
  if (pieces.flatMap(({ things, isEither }) => (isEither ? things.slice(0, 1) : things)).length < 2) return [];
  const said = claims.map(({ text, value = '', unit = '' }) => `${text} ${value} ${unit}`)
    .map((text) => ({ text, hasDate: factsIn(text).dates.length > 0 }));
  const isMissing = (/** @type {(typeof THINGS)[number]} */ { shown, date }) =>
    !said.some(({ text, hasDate }) => shown.test(text) && (!date || hasDate));
  return pieces.flatMap(({ words, things, isEither }) => {
    const missing = things.filter(isMissing);
    if (missing.length === 0 || (isEither && missing.length < things.length)) return [];
    // "Download/star count": when one of the two is known, only the other one is named.
    return missing.length === things.length ? [words] : missing.map(({ asked }) => asked.exec(words)?.[0] ?? words);
  });
}
