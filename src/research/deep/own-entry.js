// @ts-check
/**
 * What a register or a project says itself about the thing that the question names, when nobody answered the question.
 *
 * "Why was the package X abandoned?" may ask about something that never happened. When no source says so, "we did not
 * find an answer" leaves the person with the wrong belief, although the run had the entry of X in its hands, with a new
 * version of last week. So the entry is shown beside it. That costs no call: the program copies the day and the version
 * from the one sentence that has them.
 *
 * The same when somebody answered: "Is X still developed?" gets a "no" from comments that are years old, and the reader
 * has to see the version of last week next to it.
 */
import { ownStateIn } from './conditions.js';
import { hasCode, readableDate } from './facts.js';
import { languageOf } from './language.js';
import { bareName, isSame, ownNameOf, placesIn } from './names.js';
import { phrasesOf } from './phrases.js';
import { contextOf, quoteOf } from './sentences.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./coverage.js').State} State
 * @typedef {import('./study.js').Document} Document
 * @typedef {import('./study.js').Study} Study
 */

/** The points that the program adds itself. Those of a plan are called "S1.2". */
const OWN_POINT = 'X';

/** Whether this point was added here. @param {{ slot: string }} state */
export const isOwnEntry = ({ slot }) => slot.startsWith(OWN_POINT);

/**
 * "Why", "when" and "since when" ask for the circumstances of something and take for granted that it happened.
 */
const TAKES_FOR_GRANTED = new RegExp(String.raw`^\W*(?:why|when|since when|how come|`
  + String.raw`what (?:happened|led|caused|killed)|`
  + String.raw`how long (?:has|have|ago)|who (?:killed|stopped|closed|ended|took over)|`
  + String.raw`warum|wieso|weshalb|wann|seit wann|wie lange|wie kam|was (?:ist|geschah|führte))(?!\p{L})`, 'iu');

/** "Is", "does", "wird": the question wants a yes or a no. */
const WANTS_YES_OR_NO = new RegExp(String.raw`^\W*(?:(?:and|but|und|aber)\s)?(?:is|are|was|were|does|do|did|has|have|`
  + String.raw`had|will|can|could|should|ist|sind|war|wird|werden|wurde|wurden|hat|haben|gibt|kann|können|soll|sollte|`
  + String.raw`läuft|funktioniert|lebt)(?!\p{L})`, 'iu');

/**
 * What the question takes for granted, when nothing that was read says so.
 * @param {Pick<Brief, 'question' | 'parts'>} brief
 * @param {State[]} coverage
 * @returns {boolean}
 */
export function isPremiseOpen({ question, parts }, coverage) {
  const isPremise = new Set(parts.flatMap(({ slots }) => slots).filter(({ about }) => about === 'premise')
    .map(({ id }) => id));
  const isUnanswered = (/** @type {State} */ { state, undecided }) => state === 'empty' || undecided === true;
  const planned = coverage.filter((state) => state.key && !isOwnEntry(state));
  const premises = planned.filter(({ slot }) => isPremise.has(slot));
  if (premises.length > 0) return premises.every(isUnanswered);
  return TAKES_FOR_GRANTED.test(question) && planned.length > 0 && planned.every(isUnanswered);
}

/**
 * Whether nobody answered the question, so that an entry stands there instead of an answer.
 * @param {Pick<Brief, 'question' | 'parts'>} brief
 * @param {State[]} coverage
 */
export function isUnansweredBut(brief, coverage) {
  const planned = coverage.filter((state) => state.key && !isOwnEntry(state));
  return (planned.length > 0 && planned.every(({ state, undecided }) => state === 'empty' || undecided === true))
    || isPremiseOpen(brief, coverage);
}

/**
 * Whether the answer to a yes or no, or to a why, rests on what others say about the thing and not on its own entry.
 * Only the way in which the question begins is known, so only the point that it begins with counts: of "When was X
 * published, and do its jobs survive a crash?" the register answered the first, and has nothing to say to the second.
 * @param {Study} study
 * @param {Document[]} entries
 */
function isAnsweredByOthers({ brief: { question, kind, parts }, claims }, entries) {
  // "Is A or B faster?" wants one of two names.
  if (kind === 'comparison') return false;
  if (!WANTS_YES_OR_NO.test(question) && !TAKES_FOR_GRANTED.test(question)) return false;
  const own = new Set(entries.map(({ page }) => page.id));
  const [first = []] = parts.flatMap(({ slots }) => slots).filter(({ key }) => key)
    .map(({ id }) => claims.filter(({ slot, support }) => slot === id && support !== 'no'))
    .filter((said) => said.length > 0);
  return first.length > 0 && !first.some(({ page }) => own.has(page));
}

/**
 * Adds what the entries say to the statements of the run, when the question or what it takes for granted stayed open,
 * and when only others answered it.
 * @param {Study} study its brief and its claims are changed
 * @param {State[]} coverage
 * @returns {boolean} whether something was added
 */
export function showOwnEntries(study, coverage) {
  if (study.brief.kind === 'list') return false;
  const entries = entriesOf(study);
  if (!isUnansweredBut(study.brief, coverage) && !isAnsweredByOthers(study, entries)) return false;
  const lang = languageOf(study.brief.question);
  const { entry } = phrasesOf(lang);
  /** @type {Brief['parts'][number]['slots']} */
  const slots = [];
  for (const document of entries) {
    const said = sayingOf(document, lang);
    if (!said) continue;
    const { page, text, units } = document;
    const id = `${OWN_POINT}1.${slots.length + 1}`;
    slots.push({ id, ask: entry[said.ask](ownNameOf(page)), kind: 'explanation', key: false, maxAgeMonths: null });
    study.claims.push({
      id: `C${1 + Math.max(0, ...study.claims.map((claim) => Number(claim.id.slice(1))))}`, slot: id, text: said.text,
      page: page.id, sentences: said.numbers, quote: quoteOf(text, units, said.numbers).quote,
      context: contextOf(units, said.numbers, page.title), signs: [], lang: languageOf(text), isQuote: said.isQuote,
      support: 'all',
    });
  }
  if (slots.length === 0) return false;
  const part = { id: OWN_POINT, question: entry.title, fields: study.brief.parts[0].fields, slots };
  study.brief = { ...study.brief, parts: [...study.brief.parts, part] };
  return true;
}

/**
 * The entries of what the question names: a package, its repository, or a project with its owner.
 * @param {Study} study
 */
function entriesOf({ brief: { question }, documents, packages }) {
  const packaged = documents.filter(({ page }) => page.kind === 'package'
    && (packages.some(({ name }) => isSame(name, ownNameOf(page))) || hasCode(ownNameOf(page), question)));
  const homes = new Set(packaged.map(({ page }) => page.home));
  const projects = documents.filter(({ page }) => page.kind === 'repository' && (homes.has(repositoryIn(page.url))
    || homes.has(ownNameOf(page).toLowerCase()) || hasCode(ownNameOf(page), question)));
  return [...packaged.slice(0, 2), ...projects.slice(0, 1)];
}

/** @param {string} url @returns {string} "owner/name" */
const repositoryIn = (url) => (URL.canParse(url)
  ? new URL(url).pathname.split('/').filter(Boolean).slice(0, 2).join('/').toLowerCase() : '');

/**
 * One sentence of the program and the sentence of the entry that it is copied from. What the makers say about the state
 * of their thing comes first: after that nobody needs the day of the last version.
 * @param {Document} document
 * @param {string | null} lang of the report
 * @returns {{ ask: 'state' | 'version' | 'change', text: string, numbers: number[], isQuote: boolean } | null}
 */
function sayingOf({ page, units }, lang) {
  const { entry, lang: own } = phrasesOf(lang);
  const state = ownStateIn({ page, units });
  if (state && state.sentences.length > 0) {
    const text = units.filter(({ n }) => state.sentences.includes(n)).map((unit) => unit.text).join(' ');
    return { ask: 'state', text, numbers: state.sentences, isQuote: true };
  }
  const name = ownNameOf(page);
  const withDay = units.flatMap(({ n, text }) => {
    const [day] = /\b\d{4}-\d\d-\d\d\b/.exec(text) ?? [];
    return day && (hasCode(name, text) || hasCode(bareName(name), text)) ? [{ n, text, day }] : [];
  });
  if (page.kind === 'package') {
    const version = /\s(v?\d[\w.+-]*)$/.exec(page.title)?.[1] ?? '';
    const found = withDay.find(({ text }) => version !== '' && text.includes(version) && /publish|releas/i.test(text));
    return found ? {
      ask: 'version', numbers: [found.n], isQuote: false,
      text: entry.published(placesIn(found.text)[0] ?? '', name, version, readableDate(found.day, own)),
    } : null;
  }
  const found = withDay.find(({ text }) => /chang|commit|push|updat/i.test(text));
  return found ? {
    ask: 'change', numbers: [found.n], isQuote: false, text: entry.changed(name, readableDate(found.day, own)),
  } : null;
}
