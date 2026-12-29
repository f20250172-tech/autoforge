// @ts-check
/**
 * From checked claims to the text of the report: the short answer first, then sections with what it does not say.
 *
 * The model joins claims into sentences, and code compares every sentence with the claims it names. A refused sentence
 * may be written once more. When everything is written, a fresh call looks at the finished sentences (finished.js). For
 * a sentence that did not stand all this its claims stand there in their own words. So the text is sometimes a little
 * stiff, and never says more than was found.
 */
import { callsLeft } from './budget.js';
import { asksForChoice } from './judgement.js';
import { claimAsSentence, isForeign, readerOf } from './claim-words.js';
import { conditionsOf } from './compared.js';
import { hasCode } from './facts.js';
import { confirmFinished } from './finished.js';
import { guard, signsOf } from './guard.js';
import { languageOf } from './language.js';
import { MOST_MARKS } from './marks.js';
import { bareName } from './names.js';
import { askModel, lineOf, linesOf, listIn } from './model.js';
import { isOwnEntry, isUnansweredBut } from './own-entry.js';
import { frameOf, phrasesOf } from './phrases.js';
import { answerPrompt, sectionPrompt } from './prompts-writing.js';
import { firstOfEach, isRepeat, putBack, withAllClaims } from './put-back.js';
import { shownQuote } from './rows.js';
import { pagesOf } from './study.js';
import { listOf, sortRows } from './things.js';
import { checkSentences, replaceRefused, straysOf } from './writing-check.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Conflict} Conflict
 * @typedef {import('./coverage.js').State} State
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 * @typedef {import('./study.js').Study} Study
 * @typedef {import('./prompts-writing.js').Refused} Refused
 * @typedef {import('./prompts.js').Prompt} Prompt
 * @typedef {import('./finished.js').Draft} Draft
 *
 * @typedef {{ groups: ClaimGroup[], conflicts: Conflict[], coverage: State[] }} Findings
 * @typedef {{ title: string, sentences: WrittenSentence[] }} Section
 * @typedef {{ name: string, claims: string[],
 *   ended?: { state: keyof import('./phrases.js').Phrases['list']['endedShort'] } | null }} Named
 * @typedef {{ leads: Claim[], drafts: Draft[] | null, most: number }} Written what the model made of these claims, null
 *   without a usable answer; `most`: so many of the claims stand there by themselves then
 */

/** More than this in one text is a list. What is left out stands in the evidence. */
const MOST_CLAIMS = 12;
const MOST_IN_ANSWER = 16;
/** In a sentence. The table has all of them. */
const MOST_NAMES = 12;
/** In one sentence. Behind three of them nobody finds the right one any more. */
const MOST_JOINED = 2;
/** A longer answer without a model is no short answer. */
const MOST_BY_CODE = 6;
const MOST_WITHDRAWN = 2;
/** With fewer statements than this beside the answer, nobody has to write a text of them. */
const ENOUGH_FOR_SECTIONS = 3;
/** These are compared with the quotes and the question as well, before the guard looks at the rest. */
const COMPARED_BEFORE = new Set(['number', 'unit', 'date', 'name', 'not']);
/** The guard looks for one thing in one quotation. A sentence that joins several things is another matter. */
const MIXED = 'do the statements say this of the same thing?';

/**
 * @param {Study} study
 * @param {Findings} findings
 * @returns {Promise<{ answer: WrittenSentence[], sections: Section[] }>}
 */
export async function writeReport(study, findings) {
  const all = findings.groups.filter(({ classes }) => classes.length > 0);
  // What an entry says about its own thing is a sentence of the program already.
  const entries = leadsOf(study, all.filter(isOwnEntry));
  const isOpen = isUnansweredBut(study.brief, findings.coverage);
  const planned = all.filter((group) => !isOwnEntry(group));
  // The same sentence of the same entry, put in words by the model, would stand there twice.
  const others = planned.filter((group) => !leadsOf(study, [group]).some(({ page, sentences }) =>
    entries.some((entry) => entry.page === page && sentences.every((n) => entry.sentences.includes(n)))));
  const groups = others.length > 0 ? others : planned;
  const list = listInWords(study, groups);
  const answer = await writeAnswer(study, { ...findings, groups }, list);
  // Nobody wants to read the same twice, so the sections only have what the answer does not say.
  // A sentence that is refused, and a statement that does not belong to its sentence, stand there in their own words.
  const isTold = new Set(answer.drafts ? [...answer.drafts.flatMap(({ claims }) => claims), ...straysOf(answer.drafts)]
    : answer.leads.slice(0, answer.most).map(({ id }) => id));
  const told = leadsOf(study, groups.filter(({ lead }) => isTold.has(lead)));
  const rest = groups.filter((group) => !isTold.has(group.lead)
    && !leadsOf(study, [group]).some((claim) => isRepeat(claim, told)));
  // A list becomes a table, and that is made by code.
  const parts = study.brief.kind === 'list' || rest.length === 0 ? [] : planSections(study, rest);
  /** @type {Array<{ title: string, written: Written }>} */
  const sections = [];
  let before = '';
  for (const [i, { title, groups: own }] of parts.entries()) {
    const written = await writeSection(study, own, {
      key: `deep:write:${i + 1}`, title, before, percent: 90 + (6 * i) / parts.length,
      // One or two statements need nobody who joins them.
      isCallLeft: () => rest.length >= ENOUGH_FOR_SECTIONS && callsLeft(study.desk.budget, 'write') > 0,
    });
    if (written.leads.length === 0) continue;
    sections.push({ title, written });
    before = (written.drafts ?? []).findLast(({ ok }) => ok)?.text ?? written.leads.at(-1)?.text ?? before;
  }
  const texts = [answer, ...sections.map(({ written }) => written)];
  const confirmed = await confirmFinished(study, texts.map(({ leads, drafts }) => ({
    drafts: drafts ?? [],
    statements: new Map(said(leads, groups).map(({ id, text }, i) =>
      [id, { text: wordsOf(leads[i], groups), line: text }])),
  })));
  const reader = readerFor(study);
  const [first, ...rested] = texts.map(({ leads, drafts, most }, i) => {
    const sentences = drafts ? replaceRefused(confirmed[i], leads, reader)
      : leads.slice(0, most).map((claim) => claimAsSentence(claim, reader));
    return withAllClaims(putBack(sentences, {
      leads, groups, conflicts: findings.conflicts, claims: study.claims, pages: pagesOf(study), reader,
    }), groups);
  });
  const own = entries.map((claim) => claimAsSentence(claim, reader));
  const withdrawn = fromWithdrawn(study, findings.groups);
  return {
    sections: sections.map(({ title }, i) => ({ title, sentences: rested[i] }))
      .filter(({ sentences }) => sentences.length > 0),
    // Where nobody answered, the entry is what there is. Else it stands behind the answer, to compare the two.
    answer: isOpen ? [...own, ...list, ...first, ...withdrawn] : [...list, ...first, ...withdrawn, ...own],
  };
}

/** @param {Study} study */
const readerFor = (study) => readerOf(study.brief.question, pagesOf(study));

/**
 * What nothing but a withdrawn paper says. It is no evidence, but whoever has heard of it has to know.
 * @param {Study} study
 * @param {ClaimGroup[]} groups
 * @returns {WrittenSentence[]}
 */
function fromWithdrawn(study, groups) {
  const only = groups.filter(({ classes }) => classes.length === 0);
  const reader = readerFor(study);
  return withAllClaims(leadsOf(study, only).slice(0, MOST_WITHDRAWN)
    .map((claim) => claimAsSentence(claim, reader, 'Withdrawn')), only);
}

/**
 * One section for each part of the question, or one for all when calls are few.
 * @param {Study} study
 * @param {ClaimGroup[]} groups
 */
function planSections({ brief, desk }, groups) {
  const parts = brief.parts.map(({ question, slots }) =>
    ({ title: question, groups: groups.filter(({ slot }) => slots.some(({ id }) => id === slot)) }))
    .filter(({ groups: own }) => own.length > 0);
  // The plan can come back in another language than the question.
  const lang = languageOf(brief.question);
  const isForeignTitle = parts.some(({ title }) => (languageOf(title) ?? lang) !== lang);
  return parts.length === 1 || isForeignTitle || callsLeft(desk.budget, 'write') <= parts.length
    ? [{ title: frameOf(languageOf(brief.question)).headings.sources, groups }] : parts;
}

/* ───────────── a section ───────────── */

/**
 * @param {Study} study
 * @param {ClaimGroup[]} groups of this section
 * @param {{ key: string, title: string, before: string, percent: number, isCallLeft: () => boolean }} options
 * @returns {Promise<Written>}
 */
async function writeSection(study, groups, { key, title, before, percent, isCallLeft }) {
  const { question } = study.brief;
  const leads = leadsOf(study, bestFirst(groups).slice(0, MOST_CLAIMS));
  const drafts = leads.length === 0 ? null : await writeAndCheck(study, leads, {
    key, percent, doing: `Writing the section “${title}”`, isCallLeft,
    prompt: (refused) => sectionPrompt({
      question, language: languageFor(question), heading: title, before, claims: said(leads, groups), refused,
    }),
  });
  return { leads, drafts, most: MOST_CLAIMS };
}

/**
 * Asks for sentences, compares them with their claims, and asks once more when some are refused.
 * @param {Study} study
 * @param {Claim[]} claims
 * @param {{ key: string, percent: number, doing: string, isCallLeft: () => boolean,
 *   prompt: (refused: Refused[]) => Prompt }} options
 * @returns {Promise<Draft[] | null>} null when the model gave nothing usable
 */
async function writeAndCheck(study, claims, { key, percent, doing, isCallLeft, prompt }) {
  /** @type {Draft[] | null} */
  let best = null;
  for (const name of [key, `${key}:second`]) {
    if (!isCallLeft()) break;
    /** @type {Refused[]} */
    const refused = (best ?? []).filter(({ ok }) => !ok).map(({ text, problems }) => ({ sentence: text, problems }));
    const sentences = await askModel(study.desk, {
      key: name, stage: 'write', role: 'plan', purpose: 'research.deep.write', percent, tries: 1, doing,
      prompt: () => prompt(refused), use: writtenIn,
    });
    const checked = sentences && examine(study, sentences, claims);
    if (checked && (!best || faults(checked) < faults(best))) best = checked;
    if (best && faults(best) === 0) break;
  }
  return best;
}

/** @param {Draft[]} sentences */
const faults = (sentences) => sentences.filter(({ ok }) => !ok).length;

/** @param {unknown} value @returns {WrittenSentence[] | null} */
function writtenIn(value) {
  const written = (listIn(value, 'sentences') ?? [])
    .map((item) => ({ text: lineOf(item.sentence ?? item.text), claims: linesOf(item.claims) }))
    .filter(({ text }) => text !== '');
  return written.length > 0 ? written : null;
}

/**
 * @param {Study} study
 * @param {WrittenSentence[]} sentences
 * @param {Claim[]} claims
 * @returns {Draft[]}
 */
function examine({ brief, documents }, sentences, claims) {
  const pages = documents.map(({ page }) => page);
  const { question } = brief;
  return checkSentences(sentences, claims, { question, pages }).map((sentence) => {
    const draft = { ...sentence, signs: sentence.signs ?? [] };
    if (!sentence.ok) return draft;
    const own = claims.filter(({ id }) => sentence.claims.includes(id));
    // The same said of several things is one statement: "Mossy, Kelp and Fern are free".
    const count = new Set(own.map(({ value, unit = '', text }) => (value ? `${value} ${unit}` : text))).size;
    if (count > MOST_JOINED || own.length > MOST_MARKS) {
      return { ...draft, ok: false, problems: [`${own.length} statements in one sentence are too many for a reader. `
        + `Say at most ${MOST_JOINED} in one sentence.`] };
    }
    const source = own.map(({ text }) => text).join('\n');
    const { problems } = guard(sentence.text, source, { context: question, lang: own[0]?.lang });
    const isOpen = (/** @type {string} */ kind) =>
      COMPARED_BEFORE.has(kind) || (kind === 'subject' && own.length > 1);
    const wrong = problems.filter(({ hard, kind }) => hard && !isOpen(kind));
    // What only a reader can tell goes to the last look as a question.
    if (wrong.length === 0) {
      const signs = signsOf(problems.map((one) => ({ ...one, hard: false })));
      const mixed = problems.filter(({ kind }) => kind === 'subject')
        .map(({ words }) => `"${words.split(': ')[0]}": ${MIXED}`);
      const before = problems.some(({ kind }) => kind === 'not') ? [] : draft.signs;
      return { ...draft, signs: [...before, ...mixed, ...signs] };
    }
    const list = sentence.claims.join(', ');
    return { ...draft, ok: false,
      problems: wrong.map(({ words }) => `“${words}” does not stand in ${list} like this.`) };
  });
}

/* ───────────── the short answer ───────────── */

/**
 * @param {Study} study
 * @param {Findings} findings
 * @param {WrittenSentence[]} above what stands there already: the names of a list
 * @returns {Promise<Written>}
 */
async function writeAnswer(study, { groups, conflicts, coverage }, above) {
  const { brief, desk } = study;
  const slots = brief.parts.flatMap((part) => part.slots);
  const list = above.length > 0 ? listOf(brief) : null;
  // What belongs to the things of a list stands in its table. Only what was asked besides needs words.
  const inTable = new Set(list ? [list.things.id, ...list.facts.map(({ id }) => id)] : []);
  const chosen = oneOfEachFirst(bestFirst(groups.filter(({ slot }) => !inTable.has(slot)))).slice(0, MOST_IN_ANSWER);
  const leads = leadsOf(study, chosen);
  if (leads.length === 0) return { leads, drafts: null, most: 0 };
  // A single statement was judged in just these words, and nobody could make it more right.
  const [only] = leads;
  if (leads.length === 1 && !only.isQuote && !isForeign(only, languageOf(brief.question))) {
    return { leads, drafts: null, most: 1 };
  }
  const disputed = conflicts.filter(({ likely }) => likely === 'open').map((conflict) =>
    chosen.filter(({ id }) => conflict.groups.includes(id)).map(({ lead }) => lead.toLowerCase()))
    .filter((ids) => ids.length > 1).map((ids) => ids.join(' and '));
  const drafts = await writeAndCheck(study, leads, {
    key: 'deep:write:answer', percent: 95, doing: 'Writing the short answer',
    isCallLeft: () => callsLeft(desk.budget, 'write') > 0,
    prompt: (refused) => answerPrompt({
      question: brief.question, language: languageFor(brief.question), claims: said(leads, groups),
      disputed, refused, above: above.map(({ text }) => text).join(' '), isChoice: asksForChoice(brief.question),
      missing: coverage.filter(({ state, slot, undecided }) =>
        (state === 'empty' || undecided) && !inTable.has(slot))
        .flatMap(({ slot }) => slots.find(({ id }) => id === slot)?.ask ?? []),
    }),
  });
  // Without a usable sentence the best claim of each point is the answer.
  return { leads, drafts: drafts?.some(({ ok }) => ok) ? drafts : null, most: MOST_BY_CODE };
}

/**
 * How many things were found, and which. Nobody has to write that: a model made a sentence of fourteen numbers of it.
 * @param {Study} study
 * @param {ClaimGroup[]} groups
 * @returns {WrittenSentence[]} with one claim for each thing; empty when no list was asked for or nothing was found
 */
function listInWords(study, groups) {
  const { brief, claims } = study;
  const { list } = phrasesOf(languageOf(brief.question));
  const { rows, leftOut } = sortRows(brief, groups, claims, pagesOf(study));
  // "archived" stands behind the name: a list is read as a list of things that somebody can use.
  const nameOf = (/** @type {Named} */ { name, ended }) => (ended ? `${name} (${list.endedShort[ended.state]})` : name);
  const named = (/** @type {Named[]} */ things) => ({
    names: things.slice(0, MOST_NAMES).map(nameOf).join(', ') + (things.length > MOST_NAMES ? ', …' : ''),
    claims: things.slice(0, MOST_NAMES).flatMap(({ claims: [best] }) => best),
  });
  const [fit, unfit] = [named(rows), named(leftOut)];
  if (rows.length === 0) {
    return leftOut.length === 0 ? [] : [{ text: list.noneFits(unfit.names), claims: unfit.claims }];
  }
  return [
    { text: list.found(rows.length, fit.names), claims: fit.claims },
    ...(leftOut.length > 0 ? [{ text: list.unfit(leftOut.length, unfit.names), claims: unfit.claims }] : []),
  ];
}

/**
 * The groups with the most support first.
 * @param {ClaimGroup[]} groups
 */
const bestFirst = (groups) => groups.toSorted((a, b) => b.origins - a.origins);

/** One group of each point after the other, so that no point is missing. @param {ClaimGroup[]} groups */
function oneOfEachFirst(groups) {
  const turnOf = (/** @type {ClaimGroup} */ group) =>
    groups.filter(({ slot }) => slot === group.slot).indexOf(group);
  return groups.toSorted((a, b) => turnOf(a) - turnOf(b) || (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
}

/**
 * What the writer gets of each group. A statement that answers two points is given once. "The licence is MIT" gets the
 * name of its thing, which only the page around it tells.
 * @param {Study} study
 * @param {ClaimGroup[]} groups
 * @returns {Claim[]}
 */
const leadsOf = ({ claims }, groups) =>
  firstOfEach(groups.flatMap(({ lead, thing }) => {
    const claim = claims.find(({ id }) => id === lead);
    return claim ? [{ ...claim, text: withName(claim.text, thing) }] : [];
  }));

/** @param {string} text @param {string} [thing] */
const withName = (text, thing) =>
  (!thing || hasCode(thing, text) || hasCode(bareName(thing), text) ? text : `${thing}: ${text}`);

/** @param {Claim} claim from `leadsOf` @param {ClaimGroup[]} groups @returns {string} what the writer reads of it */
const wordsOf = (claim, groups) => (claim.isQuote
  ? withName(shownQuote(claim), groups.find(({ lead }) => lead === claim.id)?.thing) : claim.text);

/** @param {Claim[]} leads @param {ClaimGroup[]} groups @returns {import('./prompts-writing.js').Said[]} */
const said = (leads, groups) => leads.map((claim) => {
  const { id } = claim;
  const { origins = 1, classes: [first] = ['unknown'] } = groups.find(({ lead }) => lead === id) ?? {};
  const words = wordsOf(claim, groups);
  const [condition] = conditionsOf(claim).filter(({ words: named }) => !words.includes(named));
  return {
    id, text: condition ? `${words} (Condition named there: “${condition.line}”)` : words,
    from: origins > 1 ? `${origins} independent sources` : SOURCES[first],
  };
});

/** @type {Record<import('./shapes.js').SourceClass, string>} */
const SOURCES = {
  authority: 'one official source', study: 'one study', data: 'one register', maker: 'one maker or operator',
  reference: 'one reference work', press: 'one news report', community: 'one comment', shop: 'one shop',
  unknown: 'one website',
};

/** @param {string} question */
const languageFor = (question) => {
  const name = phrasesOf('en').languages[languageOf(question) ?? ''];
  return name ? ` in ${name}` : ' in the language of the question';
};
