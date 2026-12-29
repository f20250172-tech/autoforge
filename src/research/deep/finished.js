// @ts-check
/**
 * The last look at the finished sentences.
 *
 * Code finds a wrong number or name in a sentence that a model joined from claims. It does not find "because", a price
 * that went to the wrong shop, or "everywhere". So every sentence that is not word for word what its claims say goes
 * once more to a model, together with these claims. What it does not confirm is not said: then the claims stand there.
 */
import { comparable } from '../quotes.js';
import { callsLeft } from './budget.js';
import { CAUSE, first } from './guard-words.js';
import { languageOf } from './language.js';
import { askModel, listIn } from './model.js';
import { finishedPrompt } from './prompts-writing.js';
import { stemsOf } from './queries.js';

/**
 * @typedef {import('./shapes.js').CheckedSentence} CheckedSentence
 * @typedef {import('./study.js').Study} Study
 *
 * @typedef {CheckedSentence & { signs: string[], apart?: string[] }} Draft `signs`: what the guard could not decide, as
 *   questions; `apart`: see `checkSentences`
 * @typedef {{ text: string, line: string }} Statement a claim as the writer had it; `line`: with its condition
 * @typedef {{ drafts: Draft[], statements: Map<string, Statement> }} Text
 * @typedef {{ draft: Draft, own: Statement[], asked: number }} Case
 */

/** In one call. A free model that gets more answers for some of them only. */
const PAIRS = 20;
/** Once more when the answer made no sense. */
const MOST_ASKED = 2;
/** What may stand between statements that are said one after the other. */
const BETWEEN = /^(?:[\s,;.:]|(?:and|und)(?!\p{L}))*$/u;

/**
 * @param {Study} study
 * @param {Text[]} texts the short answer first: when calls run out, it is the one that was looked at
 * @returns {Promise<CheckedSentence[][]>} the same sentences; `ok` only for those that somebody or something confirmed
 */
export async function confirmFinished(study, texts) {
  const { desk } = study;
  /** @type {Map<Draft, CheckedSentence>} */
  const done = new Map();
  /** @type {Case[]} */
  let open = [];
  for (const { drafts, statements } of texts) {
    for (const draft of drafts.filter(({ ok }) => ok)) {
      const repeated = saidWordForWord(draft, statements);
      if (repeated.length > 0) done.set(draft, { ...draft, claims: repeated });
      else open.push({ draft, own: draft.claims.flatMap((id) => statements.get(id) ?? []), asked: 0 });
    }
  }
  for (let n = 1; open.length > 0 && callsLeft(desk.budget, 'finish') > 0; n++) {
    // With one call left all of them go into it.
    const some = open.splice(0, Math.max(PAIRS, Math.ceil(open.length / callsLeft(desk.budget, 'finish'))));
    const verdicts = await judge(study, some, { key: `deep:write:check:${n}`, left: open.length });
    for (const [i, one] of some.entries()) {
      one.asked++;
      const verdict = verdicts?.[i] ?? null;
      if (verdict) done.set(one.draft, one.draft);
      else if (verdict === null && one.asked < MOST_ASKED) open.push(one);
    }
  }
  return texts.map(({ drafts }) => drafts.map((draft) => done.get(draft) ?? { ...draft, ok: false }));
}

/**
 * The claims that a sentence only repeats, one behind the other.
 * @param {CheckedSentence} sentence
 * @param {Map<string, Statement>} statements
 * @returns {string[]} empty when the sentence says anything in words of its own
 */
function saidWordForWord({ text, claims }, statements) {
  let rest = comparable(text);
  /** @type {string[]} */
  const found = [];
  const known = claims.map((id) => ({ id, words: comparable(statements.get(id)?.text ?? '').replace(/[.\s]+$/, '') }))
    .filter(({ words }) => words !== '').toSorted((a, b) => b.words.length - a.words.length);
  for (const { id, words } of known) {
    const at = rest.indexOf(words);
    if (at === -1) continue;
    found.push(id);
    rest = `${rest.slice(0, at)} ${rest.slice(at + words.length)}`;
  }
  return found.length > 0 && BETWEEN.test(rest) ? claims.filter((id) => found.includes(id)) : [];
}

/**
 * @param {Study} study
 * @param {Case[]} cases
 * @param {{ key: string, left: number }} options
 * @returns {Promise<Array<boolean | null> | null>} null for a sentence without a usable verdict
 */
function judge({ desk, brief }, cases, { key, left }) {
  return askModel(desk, {
    key, stage: 'finish', role: 'review', purpose: 'research.deep.check', percent: 97, tries: 1,
    doing: `Comparing ${cases.length} finished sentences with the statements behind them${
      left > 0 ? `, ${left} to go` : ''}`,
    prompt: () => finishedPrompt(cases.map(({ draft: { text, signs }, own }) =>
      ({ context: brief.question, quote: own.map(({ line }) => line).join('\n'), claim: text, signs }))),
    use: (value) => {
      const pairs = listIn(value, 'pairs');
      if (!pairs) return null;
      const verdicts = cases.map((one, i) =>
        verdictFrom(pairs.find(({ pair }) => Number(pair) === i + 1), one, brief.question));
      return verdicts.some((one) => one !== null) ? verdicts : null;
    },
  });
}

/**
 * A yes counts only with its reasons. A model that says yes to everything lets "the cheapest in town" pass, so it has
 * to take the sentence apart, and every word that the writer added has to stand in a piece for which it found the words
 * of a statement. For each statement that was joined there is at least one piece, because the whole sentence as its own
 * reason shows nothing.
 * A no needs no reasons: then the statements stand there in their own words, and that is never wrong.
 * @param {Record<string, unknown> | undefined} answer
 * @param {Case} one
 * @param {string} question
 * @returns {boolean | null} null when it contradicts itself or gives no reasons
 */
function verdictFrom(answer, { draft: { text }, own }, question) {
  if (typeof answer?.covered !== 'boolean') return null;
  const facts = listIn(answer, 'facts') ?? [];
  const isAllSame = facts.every(({ same }) => same === true);
  if (!answer.covered) return facts.length > 0 && isAllSame ? null : false;
  // "The same", and nothing beside it: then it did not look.
  const isShown = (/** @type {unknown} */ quote) =>
    /\p{L}|\d/u.test(String(quote ?? '').replace(/^\W*nothing\W*$/i, ''));
  if (facts.length === 0 || !isAllSame || !facts.every(({ quote }) => isShown(quote))) return null;
  const known = own.map(({ line }) => line).join('\n');
  const shown = facts.filter(({ quote }) => isMostlyIn(String(quote), known));
  if (shown.length < own.length) return null;
  const lang = languageOf(text);
  const isCarried = (/** @type {Record<string, unknown>} */ { claim, quote }) => own.some(({ line }) =>
    isMostlyIn(String(quote), line) && isAbout(String(claim ?? ''), String(quote), line, { question, lang }));
  if (!shown.every(isCarried)) return null;
  // In another language every word is a new one.
  if (lang !== languageOf(known)) return true;
  const said = new Set(stemsOf(`${known}\n${question}`));
  const explained = new Set(shown.flatMap(({ claim }) => stemsOf(String(claim ?? ''))));
  const added = stemsOf(text.replace(JOINING, ' ')).filter((stem) => !said.has(stem));
  return added.filter((stem) => !explained.has(stem)).length * MOST_UNEXPLAINED <= added.length ? true : null;
}

/** A model shortens what it takes apart, so one added word in three may be missing there. */
const MOST_UNEXPLAINED = 3;

/** With these a writer puts statements side by side, and they say nothing. */
const JOINING = /(?<!\p{L})(?:while|whereas|but|both|also|während|sowie|auch|jedoch|dagegen)(?!\p{L})/giu;

/**
 * Whether a statement can carry a piece of the sentence. "12 euros" for a ticket of 18, a "because" that nobody said,
 * or a piece without a single word of the statement is not the same, whoever says so. A piece with words of its own
 * needs more than the words of the question: "children swim free at the Northbath" shares nothing with the price of a
 * ticket but the name of the pool.
 * @param {string} piece
 * @param {string} quote what the model names for it
 * @param {string} line the statement
 * @param {{ question: string, lang: string | null }} options `lang`: of the sentence, because a
 *   piece is often too short to tell
 */
function isAbout(piece, quote, line, { question, lang }) {
  const known = numbersIn(line);
  if (!numbersIn(`${piece} ${quote}`).every((number) => known.includes(number))) return false;
  if (first(CAUSE, piece) !== '' && first(CAUSE, line) === '') return false;
  if ((languageOf(line) ?? lang) !== lang) return true;
  const [said, stated, asked] = [piece, line, question].map(stemsOf);
  const answer = stated.filter((stem) => !asked.includes(stem));
  const isOwn = said.some((stem) => !stated.includes(stem) && !asked.includes(stem));
  const telling = isOwn && answer.length > 0 ? answer : stated;
  return said.some((stem) => telling.includes(stem));
}

/** "2026-12-05" and "5 December 2026" have the same day and year. @param {string} text */
const numbersIn = (text) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((number) => {
  const plain = number.replace(/[.,](?=\d{3}(?!\d))/g, '').replace(',', '.');
  return Number.isFinite(Number(plain)) ? String(Number(plain)) : plain;
});

/** Whether a piece that the model calls a quotation comes from there. @param {string} piece @param {string} text */
function isMostlyIn(piece, text) {
  const [words, known] = [stemsOf(piece), new Set(stemsOf(text))];
  return words.length > 0 && words.filter((word) => known.has(word)).length * 2 >= words.length;
}
