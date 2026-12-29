// @ts-check
/**
 * The words of a plan, as they may stand in a report.
 *
 * A plan is written before anything was read, and its points and titles stand in the report without a source beside
 * them. "Height of the Orm Tower, which is 99 metres high" reads like a finding there, and it is a guess of the model.
 * So a point only says what is looked for: numbers, years, causes and side clauses that the question does not have are
 * taken out. Nothing is lost with them, because what is true about them is found on the pages.
 */
import { languageOf } from './language.js';
import { placesIn } from './names.js';
import { keyWords, tellingWords } from './queries.js';

/**
 * A clause that tells something about the thing instead of saying what is looked for: a reason or a time anywhere, a
 * relative clause behind a comma or with "is", "was", "has". "Year in which it was finished" is none: it asks.
 */
const CLAUSE = new RegExp(String.raw`(?<=\S)(?:[\s,;]+(?:because|since|after|before|although|though|even though|while|`
  + String.raw`given that|now that|due to|owing to|caused by|despite|following|thanks to|`
  + String.raw`(?:which|who|that) (?:is|are|was|were|has|have|had|will)|`
  + String.raw`weil|nachdem|bevor|obwohl|obgleich|während|wegen|aufgrund|auf grund|trotz|infolge|dank|seitdem)|`
  + String.raw`,\s*(?:which|who|whom|whose|when|where|as|welche[rsnm]?|der|die|das|dessen|deren|den|dem|wo|da|als|`
  + String.raw`wenn))(?!\p{L})`, 'iu');
/** "the Orm Tower, the tallest in Fennwick" */
const APPOSITION = /,\s+(?:the|a|an|der|die|das|ein|eine|einer)\s+(?![^,]*[\s,](?:and|or|und|oder)\s)[^,]*$/iu;
const IN_BRACKETS = /\s*[([][^)\]]*[)\]]|\s+[–—-]\s+.*$/u;
/** A word that names a reason. It stands in a report only when the question asks for one. */
const REASON = new RegExp(String.raw`(?<!\p{L})(?:why|reasons?|causes?|warum|weshalb|wieso|gründe[n]?|grund|`
  + String.raw`ursachen?)(?!\p{L})`, 'iu');
/** "Orm Tower is unsafe" is a statement; "height of the Orm Tower" is none. */
const STATES = new RegExp(String.raw`(?<!\p{L})(?:is|are|was|were|has|have|had|does|did|can|cannot|will|ist|sind|war|`
  + String.raw`waren|hat|haben|hatte|wurden?|kann|können|wird|werden)(?!\p{L})`, 'iu');
/** "5", "4.2", "1,280", "2019", but not the number in a name such as "COVID-19", "3D" or "node20". */
const NUMBER = new RegExp(String.raw`(?<![\p{L}\p{N}.,/@_-])[<>≥≤~]?\s?v?\d[\d.,]*(?<![.,])`
  + String.raw`(?:\s?(?:%|€|\$|£|°C?))?(?![\p{L}\p{N}]|[.,/_-]\p{L})`, 'gu');
const PREPOSITION = String.raw`(?:(?:as of|since|from|until|till|of|by|at|around|about|over|under|in the year|`
  + String.raw`in|on|for|to|`
  + String.raw`seit|vom|von|ab|bis|um|über|unter|mit|im jahr|im|am|zum)\s+(?:about |over |rund |etwa )?)?`;
const LOOSE_END = new RegExp(String.raw`(?:[\s,;:–—-]+|`
  + String.raw`\s(?:as of|since|from|until|of|by|at|in|on|for|to|with|and|or|the|a|an|`
  + String.raw`seit|von|vom|ab|bis|um|im|am|zum|mit|und|oder|der|die|das))+$`, 'iu');

/**
 * What a text adds to the question.
 * @param {string} text
 * @param {string} question
 */
function isNew(text, question) {
  const known = new Set(keyWords(question).map(stem));
  // Between two languages the words cannot be compared, and then a side clause is always one too many.
  return keyWords(text).some((word) => !known.has(stem(word)));
}

/** @param {string} word */
const stem = (word) => word.toLowerCase().slice(0, 5);

/**
 * A point of the plan without what only a source could say.
 * @param {string} text
 * @param {string} question
 * @returns {string} '' when nothing is left that says what is looked for
 */
export function pointWords(text, question) {
  let said = text.replace(/\s+/g, ' ').trim();
  for (const pattern of [IN_BRACKETS, CLAUSE, APPOSITION]) {
    const found = pattern.exec(said);
    if (!found || found.index === 0) continue;
    // A bracket ends, the others go on to the end of the text.
    const end = pattern === IN_BRACKETS && /[)\]]$/.test(found[0]) ? found.index + found[0].length : said.length;
    if (isNew(said.slice(found.index, end), question)) said = said.slice(0, found.index) + said.slice(end);
  }
  said = withoutNumbers(said, question).replace(LOOSE_END, '').replace(/\s+/g, ' ').trim();
  if (REASON.test(said) && !REASON.test(question)) return '';
  return keyWords(said).length > 0 ? said : '';
}

/**
 * @param {string} text
 * @param {string} question
 */
function withoutNumbers(text, question) {
  const own = new Set([...question.matchAll(/\d[\d.,]*(?<![.,])/g)].map(([number]) => number));
  const spare = [...text.matchAll(NUMBER)].map(([number]) => number.trim())
    .filter((number) => !own.has(/\d[\d.,]*/.exec(number)?.[0].replace(/[.,]+$/, '') ?? ''));
  return spare.reduce((said, number) => {
    const isYear = /^(?:1[5-9]|20)\d\d$/.test(number);
    // "of 99 metres": the unit goes with its number.
    const unit = isYear ? '' : String.raw`(?:\s+(?!of\b|and\b|und\b|or\b|oder\b)\p{Ll}+)?`;
    const whole = String.raw`(?<![\p{L}\p{N}])${PREPOSITION}${escaped(number)}${unit}(?![\p{L}\p{N}])`;
    return said.replace(new RegExp(whole, 'iu'), ' ');
  }, text);
}

/** @param {string} text */
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The title of a part. One that states something the question does not say is no title but a finding without a source.
 * @param {string} title
 * @param {string} question
 * @returns {string} '' when the title cannot be used
 */
export function titleWords(title, question) {
  const said = pointWords(title, question);
  const isSameLanguage = (languageOf(said) ?? languageOf(question)) === languageOf(question);
  return said !== '' && STATES.test(said) && (!isSameLanguage || isNew(said, question)) ? '' : said;
}

/** "the npm package saltmarsh", "das Python-Paket lindenholz". What comes behind has to look like a name. */
const NAMED = new RegExp(String.raw`(?<!\p{L})(?:packages?|library|module|paket|pakets|paketes|bibliothek|modul)`
  + String.raw`\s+(?:named |called |namens )?["'“„\x60]?(@?[a-z\d][\w.-]*(?:\/[\w.-]+)?)`, 'giu');
/** Behind "package" these are no names. */
const NO_NAME = /^(?:manager|registry|version|name|size|author|maintainer|verwaltung|größe)s?$/i;

/**
 * The packages that the question itself calls so. A weak model forgets to name them in its plan, and then nobody asks
 * the register, which is the one place that knows them. "The npm package A and the Python package B" names two
 * registers, and each belongs to the name behind it. Where that is not clear, the plan has to say it.
 * @param {string} question
 * @returns {Array<{ name: string, place: string }>}
 */
export function packagesNamedIn(question) {
  const everywhere = placesIn(question);
  let start = 0;
  return [...question.matchAll(NAMED)].flatMap((match) => {
    const before = placesIn(question.slice(start, match.index + match[0].length));
    start = match.index + match[0].length;
    const [place, ...others] = before.length > 0 ? before : everywhere;
    const name = match[1].replace(/[.,-]+$/, '');
    const isName = tellingWords(name).length > 0 && !NO_NAME.test(name);
    return isName && place && others.length === 0 ? [{ name, place }] : [];
  });
}
