// @ts-check
/**
 * Asking by name: registers of packages, and the site where the code lies.
 *
 * Such a source answers to the name of one thing and to nothing else, so there is one short question for each name.
 * Where the code of a package lies, its register says, and there it is found by "owner/name" and by nothing shorter.
 */
import { sha256 } from '../../core/util.js';
import { compact, note } from './candidates.js';
import { ACTIVE_MONTHS, isShownByDate, monthsBetween } from './conditions.js';
import { isOfKind } from './leads.js';
import {
  homeIn, homesOf, isNameOf, isOfRegister, isSame, isSamePackage, namesToAsk, ownNameOf, packagesAskedFor, placesIn,
  registersIn,
} from './names.js';
import { NOT_THIS_ROUND } from './sources.js';
import { allOf, ask, percentAt, slotsOf, toldKey } from './study.js';

/**
 * @typedef {import('./leads.js').Lead} Lead
 * @typedef {import('./sources.js').SourceTool} SourceTool
 * @typedef {import('./study.js').Study} Study
 */

/** An entry under the name that was asked for is read before anything that a search found. */
const NAME_SCORE = 1;
/** A project says less than its register about versions, and more than any page that a search finds. */
const PROJECT_SCORE = 0.9;
/** The names stay in the order in which the model gave them: the best known first. */
const STEP = 0.01;
/**
 * So many names that a register has are looked up at their project as well. The site for code wants a pause of seconds
 * between two questions, and the register has told the most by then.
 */
const MOST_PROJECTS = { small: 3, medium: 6, large: 8 };
/** A register answers at once, so more projects that a search found are looked up there. */
const MOST_FOUND = { small: 8, medium: 12, large: 16 };
const RESULTS = 8;

/**
 * Whether a source knows projects by their names. The one for the problem reports of projects knows what people went
 * through with them ("experience"), and there a name finds only complaints.
 * @param {SourceTool} source
 */
export const isForProjects = ({ role, asks, goodFor }) => role === 'research.search' && asks === 'few words'
  && goodFor.includes('software') && !goodFor.includes('experience');

/**
 * Looks up what the plan or the pages name, each name only once in a run.
 * @param {Study} study
 * @param {number} round
 * @returns {Promise<boolean>} whether any source gave an answer
 */
export async function askNames(study, round) {
  const inRegister = await askRegisters(study, round);
  const atProject = await askProjects(study, round);
  return inRegister || atProject;
}

/** What the question takes for granted is looked up without what the model remembers. @param {Study} study */
const leadsIn = ({ leads }, /** @type {number} */ round) => (round === 0 ? [] : leads);

/** @param {Study} study @param {number} round */
async function askRegisters(study, round) {
  const registers = registersIn(study.sources);
  const wanted = [
    ...namesToAsk(study).map((one) => ({ ...one, lead: -1 })),
    ...leadsIn(study, round).flatMap(({ name, place }, lead) => {
      const source = registers.find((register) => register.place === place)?.source;
      return source && !study.told.has(toldKey(source, name)) ? [{ source, place, question: name, lead }] : [];
    }),
  ];
  const answers = allOf(await Promise.allSettled(wanted.map(({ source, place, question: query }) =>
    ask(study, source, { query, limit: 1 }, {
      key: keyFor(source, query), keep: compact, doing: `Looking up ${query} on ${place}`,
      percent: percentAt(study, round, 0),
    }))));
  for (const [i, answer] of answers.entries()) {
    const { source, question, lead } = wanted[i];
    noteAnswer(study, source, question, answer.ok ? answer.value.results : [], { lead, score: NAME_SCORE });
    if (answer.ok && lead >= 0) study.looked.add(study.leads[lead].name);
  }
  return answers.some(({ ok }) => ok);
}

/**
 * One after the other, because the site wants its pause: side by side the last ones would not wait for their turn.
 * @param {Study} study
 * @param {number} round
 */
async function askProjects(study, round) {
  const source = study.sources.find(isForProjects);
  if (!source) return false;
  let answered = false;
  const isAsked = (/** @type {string} */ question) => study.told.has(toldKey(source, question));
  for (const { name, home, lead } of projectsToAsk(study, round, isAsked)) {
    const question = home || name;
    const answer = await ask(study, source, { query: question, limit: RESULTS }, {
      key: keyFor(source, question), keep: compact, doing: `Looking up ${question}: ${source.title}`,
      percent: percentAt(study, round, 0),
    });
    /** @type {any[]} */
    const results = answer.ok ? answer.value.results : [];
    // The search also finds what only mentions the name, and other projects that are called the same.
    const own = home ? results.filter(({ title }) => isSame(title, home))
      : results.filter((entry) => isNameOf(name, entry) && isInLanguage(study, entry) && isOfKind(study, entry))
        .slice(0, 1);
    noteAnswer(study, source, question, own, { lead, score: PROJECT_SCORE });
    if (answer.ok) {
      answered = true;
      if (lead >= 0) study.looked.add(name);
    } else if (NOT_THIS_ROUND.has(answer.why)) break;
  }
  return answered;
}

/**
 * The other way round: a search on the site for code found a project, and the question asks for what only a register
 * knows, such as the day of the last publication, or for packages: an example, a copy and a program with windows are on
 * that site as well, and only the register says what is a package. The entry under the name of a project counts when
 * it gives the address of one that was found. Something else that is called so is another thing, but it may be a
 * package of the kind that is asked for.
 * @param {Study} study
 * @param {number} round
 * @returns {Promise<void>}
 */
export async function askForFound(study, round) {
  const { sources, brief, candidates, desk } = study;
  const [place, ...others] = placesIn(brief.question);
  const register = registersIn(sources).find((one) => one.place === place);
  const isForPackages = packagesAskedFor(brief.question) !== '';
  const isNeeded = isForPackages || slotsOf(study).some(({ of, ask: fact }) => of && isOfRegister(fact));
  if (!register || others.length > 0 || brief.kind !== 'list' || !isNeeded) return;
  const { source } = register;
  const homes = new Set(homesOf(study).values());
  const found = [...candidates.values()].filter((entry) => entry.kind === 'repository' && entry.score > 0
    && !homes.has(ownNameOf(entry).toLowerCase()) && isInLanguage(study, entry) && isOfKind(study, entry))
    .sort((a, b) => b.score - a.score).slice(0, MOST_FOUND[desk.budget.size]);
  const names = [...new Set(found.map((entry) => ownNameOf(entry).split('/').pop()?.toLowerCase() ?? ''))]
    .filter((name) => !study.told.has(toldKey(source, name)));
  const answers = allOf(await Promise.allSettled(names.map((query) => ask(study, source, { query, limit: 1 }, {
    key: keyFor(source, query), keep: compact, doing: `Looking up ${query} on ${place}`,
    percent: percentAt(study, round, 0.2),
  }))));
  for (const [i, answer] of answers.entries()) {
    /** @type {any[]} */
    const results = answer.ok ? answer.value.results : [];
    const project = found.find((entry) => results.some(({ text }) => isSame(homeIn(text ?? ''), ownNameOf(entry))));
    const fitting = project ? results : isForPackages ? results.filter((entry) => isOfKind(study, entry)) : [];
    noteAnswer(study, source, names[i], fitting, { lead: -1, score: project?.score ?? 0 });
  }
}

const MAIN_LANGUAGE = /\bmain language of \S+ is ([^.]+)/i;

/**
 * Whether a project is written in the language of which the question speaks, as far as both say so. Found by its name
 * alone, one in another language is another one: "pdfkit" is one for Python, one for Ruby and one for JavaScript.
 * Where the register has told the address nobody needs to look, and a package may well be written in another language
 * than the one it is for.
 * @param {Study} study
 * @param {{ text?: string }} entry
 */
export function isInLanguage({ brief }, { text = '' }) {
  const spoken = placesIn(brief.question);
  const own = MAIN_LANGUAGE.exec(text)?.[1];
  return spoken.length !== 1 || own === undefined || placesIn(own).includes(spoken[0]);
}

/**
 * Names whose project is looked up: first those that the question names, then those that no register has, and then the
 * others, those first for which the register leaves something open. A register that has a package and does not say
 * where its code lies leaves only a guess, and that is not made.
 * @param {Study} study
 * @param {number} round
 * @param {(question: string) => boolean} isAsked
 * @returns {Array<{ name: string, home: string, lead: number }>} `home`: "owner/name", '' when no register told it
 */
function projectsToAsk(study, round, isAsked) {
  const homes = homesOf(study);
  const all = [
    ...study.packages.flatMap(({ name }) => (homes.get(name) ? [{ name, lead: -1 }] : [])),
    ...leadsIn(study, round).map(({ name }, lead) => ({ name, lead })),
  ].map(({ name, lead }) => ({ name, lead, home: homes.get(name) ?? '' }))
    .filter(({ name, home }) => !isAsked(home || name) && (home !== '' || !homes.has(name)));
  const known = all.filter(({ name, lead }) => lead >= 0 && homes.has(name));
  const first = known.filter(({ name }) => isOldVersion(study, name));
  const others = [...first, ...known.filter((one) => !first.includes(one))];
  return [...all.filter((one) => !known.includes(one)), ...others.slice(0, MOST_PROJECTS[study.desk.budget.size])];
}

/**
 * A project can go on for a long time without a new version. Asked for what is still maintained, only the project
 * itself can tell that.
 * @param {Study} study
 * @param {string} name
 */
function isOldVersion({ brief, candidates }, name) {
  const isDemanded = brief.parts.flatMap(({ slots }) => slots).some(({ condition = '' }) => isShownByDate(condition));
  const entry = [...candidates.values()].find((one) => one.kind === 'package' && isSamePackage(ownNameOf(one), name));
  return isDemanded && Boolean(entry?.date) && monthsBetween(String(entry?.date), brief.today) > ACTIVE_MONTHS;
}

/** @param {SourceTool} source @param {string} question */
const keyFor = (source, question) => `deep:name:${sha256(toldKey(source, question)).slice(0, 12)}`;

/**
 * @param {Study} study
 * @param {SourceTool} source
 * @param {string} query
 * @param {any[]} results
 * @param {{ lead: number, score: number }} how `lead`: which of the names that the model remembered; -1: none of them
 */
function noteAnswer(study, source, query, results, { lead, score }) {
  study.searches.push({ query, slots: [] });
  // Also what went wrong is not asked a second time: the source has its reason.
  study.told.set(toldKey(source, query), results);
  note(study, source, { query, slots: slotsOf(study).map(({ id }) => id) }, results);
  for (const { url } of results) {
    const candidate = study.candidates.get(url);
    // Something else under the same name is not what was asked for. It waits behind everything that a search found.
    if (!candidate) continue;
    if (lead < 0) candidate.score += score;
    else if (isOfKind(study, candidate)) candidate.score += score - lead * STEP;
    else if (candidate.queries.length === 1) candidate.score = 0;
  }
}
