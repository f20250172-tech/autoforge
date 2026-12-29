// @ts-check
/**
 * Whether a sentence that compares things says where the comparison holds.
 *
 * "Packa has the highest ratio" is true of the table it was read from, and that table compared the fast settings only.
 * The numbers are right, so no other check finds it. Two things can be seen by code:
 * - Beside the statements a condition is named: a setting, a mode, a temperature, an option in the name of a row. Then
 *   the sentence has to name it, or say that it holds for what was compared there.
 * - No statement says "the highest": the model found it by looking at the numbers it was given. That is true of these
 *   only, and the sentence has to say so.
 */
import { SUPERLATIVE, anyOf, first } from './guard-words.js';
import { shorten } from './safe-text.js';

/** @typedef {import('./shapes.js').Claim} Claim */

/** "The most", "most expensive", "am hellsten". "Most people" is a share and compares nothing. */
const THE_MOST = anyOf(`(?:the|its|their) (?:most|least)|(?:most|least) \\p{L}+(?:ive|ed|ing|al|ous|ent|ant|ful|ble|ic)
  am (?!meisten Tage)\\p{L}{2,}sten`);
/** Where a number follows, it is a limit: "more than 500", "older than 18". */
const NO_NUMBER = '(?! (?:about |etwa |rund |an? |one |ein(?:e[rnms]?)? )?[\\d$€£])';
const MORE_THAN = anyOf([
  '(?:more|less|fewer|better|worse)(?: \\p{L}+){0,3} than',
  '(?!other|rather|later|sooner|earlier|whether|either|no longer)\\p{L}{3,}er(?: \\p{L}+){0,2} than',
  '(?:mehr|weniger|besser|schlechter)(?: \\p{L}+){0,2} als',
  '(?!oder|aber|immer|wieder|unter|hinter|später|früher|ander|einer|dieser|sondern)\\p{L}{3,}er als',
  '(?!andere|mehrere|unsere)\\p{L}{3,}ere[nrsm]? \\p{L}+ als',
].map((words) => words + NO_NUMBER).join('|'));

/**
 * What a measuring was made with. The word alone says nothing ("the settings"), and "above sea level" is no condition.
 */
const CONDITION = anyOf(`(?!(?:the|its|their|your|all|these|those|and|or|of|any|other)[ -])\\p{L}+[ -]settings?
  (?!(?:the|its|their|your|all|these|those|and|or|of|any|other)[ -])\\p{L}+[ -](?:modes?|presets?)
  (?:setting|level|stage|preset|quality|mode|stufe|niveau|qualität|modus) ?-?\\d+
  (?!(?:die|der|den|seine|ihre|alle|und|oder|andere) )\\p{L}+ (?:vor)?einstellung(?:en)?
  \\p{L}+(?:einstellung(?:en)?|modus)
  (?:at|bei) -?\\d+ ?°(?: ?[CF])?|\\d+ (?:threads?|cores?|kernen?)|under (?:full )?load|unter (?:voll)?last`);
/** An option in the name of a row: "shrinko 1.1.0 -1", "packa --fast". */
const OPTION = /^[^|]*?\s(--?[\p{L}\p{N}][\p{L}\p{N}=._-]*)(?=[^|]*\|)/u;

/** With one of these a sentence says of what it holds. "Compared with last year" only compares. */
const LIMITED = anyOf(`(?:compared|tested|measured|listed|examined|named)(?! (?:with|to)(?!\\p{L}))|comparisons?|tests?
  benchmarks?|trials?|stud(?:y|ies)|tables?|lists?|among|of (?:these|those)|of the (?:two|three|four|five|six|\\d+)
  settings?|modes?|presets?|conditions?|(?:verglichen|gemessen)\\p{L}{0,2}(?! mit(?!\\p{L}))|getestet\\p{L}*
  untersucht\\p{L}*|genannten|aufgeführten|vergleich(?! (?:zu|mit)(?!\\p{L}))|\\p{L}*tests?|studien?|untersuchung
  tabelle|liste|unter (?:den|diesen)|von (?:den|diesen)|(?:der|dieser) (?:beiden|zwei|drei|vier|fünf|\\d+)
  \\p{L}*einstellung(?:en)?|bedingungen|\\p{L}*modus`);

/** Of a line that names a condition, for the model that writes and for the one that tries again. */
const LINE_LENGTH = 100;

/** The newest version was not measured, a maximum is often a limit, and "besteht" only looks like "beste". */
const NOT_COMPARED = /^(?:latest|newest|neueste|maximum|minimum|peak|optim|besteh|größtenteils|schlecht(?!este))/iu;

/** "One of the largest" and "the largest part" call nothing the largest. */
const ONE_OF = anyOf(`(?:one|some|many|two|three|\\d+) of (?:the|its|their|his|her) (?:\\p{L}+[ -]){0,2}\\p{L}+
  (?:eine[rsmn]?|einige|viele|zwei|drei) (?:der|seiner|ihrer) \\p{L}+|größte[rn]? teil\\p{L}*|largest part`);
/** Any superlative, also of a word that nobody thought of here. Now and then it finds another word, such as "Liste". */
const LIKE_THE_MOST = /\p{L}{2}(?:st|ßt)e[nrsm]?(?!\p{L})|\p{L}{3}est(?!\p{L})|(?<!\p{L})(?:mo|lea|be|wor)st|meist/iu;

/** @param {string} said @returns {string} the words that call something the highest or the like; '' without any */
function superlativeIn(said) {
  const text = said.replace(ONE_OF, ' ');
  return text.match(SUPERLATIVE)?.find((word) => !NOT_COMPARED.test(word)) ?? first(THE_MOST, text);
}

/** @param {string} text @returns {string} the words that compare; '' without any */
export const comparisonIn = (text) => superlativeIn(text) || first(MORE_THAN, text);

/**
 * The conditions that a page names beside a statement: in the row, the heading, the title, the sentence before.
 * @param {Pick<Claim, 'quote' | 'context'>} claim
 * @returns {Array<{ words: string, line: string }>} `line`: where the words stand
 */
export const conditionsOf = ({ quote, context }) =>
  [...quote.split(/\n| \[\.\.\.\] /), ...context.split('\n')].flatMap((line) => {
    const words = first(CONDITION, line) || (OPTION.exec(line)?.[1] ?? '');
    return words === '' ? [] : [{ words, line: shorten(line.trim(), LINE_LENGTH) }];
  });

/**
 * @param {string} text a sentence of the report
 * @param {Claim[]} own the claims it is made from
 * @returns {string} what is wrong with it, for the model that writes it again; '' when nothing is
 */
export function unlimited(text, own) {
  const compares = comparisonIn(text);
  if (compares === '' || first(LIMITED, text) !== '') return '';
  const conditions = own.flatMap(conditionsOf);
  if (conditions.length > 0) {
    const isNamed = conditions.some(({ words }) => text.toLowerCase().includes(words.toLowerCase()));
    return isNamed ? '' : `“${compares}” compares things that were measured under a condition: `
      + `“${conditions[0].line}”. Name the condition, or say that it holds for those compared there.`;
  }
  // Which of two numbers is higher can be seen. Which one is the highest depends on what else there is.
  const isFound = own.some((claim) => {
    const source = `${claim.text}\n${claim.quote}`;
    return LIKE_THE_MOST.test(source) || comparisonIn(source) !== '';
  });
  return isFound || superlativeIn(text) === '' ? ''
    : `No statement says “${compares}”. Say that it holds only for those that were compared there.`;
}
