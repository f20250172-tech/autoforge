// @ts-check
/**
 * The plan of a run: what kind of question it is, what it takes for granted, and what has to be found.
 *
 * A model proposes the plan. Code limits it, repairs it and gives everything its number. When the model gives nothing
 * usable, the question itself is the plan, so that no run ends here.
 */
import { words } from './agreement.js';
import { languageOf } from './language.js';
import { leadsOf } from './leads.js';
import { askModel, lineOf, linesOf, listIn } from './model.js';
import { packagesOf } from './names.js';
import { packagesNamedIn, pointWords, titleWords } from './plan-words.js';
import {
  asksFor, demandsOf, factFor, formOfPiece, mostUseful, pointOfThings, singlePoints, withKind,
} from './points.js';
import { withPremises } from './premise.js';
import { planPrompt } from './prompts-plan.js';
import { questionQuery } from './queries.js';
import { FIELDS, SIZES } from './shapes.js';

/**
 * @typedef {import('../../types.js').ResearchField} ResearchField
 * @typedef {import('./model.js').Desk} Desk
 * @typedef {import('./leads.js').Lead} Lead
 * @typedef {import('./names.js').Package} Package
 * @typedef {import('./names.js').Register} Register
 * @typedef {import('./queries.js').Query} Query
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Part} Part
 * @typedef {import('./shapes.js').QuestionKind} QuestionKind
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {import('./shapes.js').SlotKind} SlotKind
 *
 * @typedef {{ brief: Brief, queries: Query[], premises: string[], packages: Package[], leads: Lead[] }} Plan
 *   `premises`: what the question takes for granted and what is worth a look; `packages`: of software, for the
 *   registers that know names; `leads`: names that the model remembers, which are looked up and prove nothing
 */

/**
 * In the whole plan: two things with six facts each, or four with three. Each page is read for all of them, and a weak
 * model loses the thread of a longer list.
 */
const MOST_POINTS = { small: 12, medium: 16, large: 20 };
/** So many facts are looked for about each thing of a list. A wider table cannot be read. */
const MAX_FACTS = 4;
const MAX_LABEL = 40;
/** What tells "the second program" from "the first program", and nothing else. */
const WHICH_ONE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:first|second|third|fourth|fifth|another|other|next|`
  + String.raw`erste[rsn]?|zweite[rsn]?|dritte[rsn]?|weitere[rsn]?|[a-e]|\d{1,2})(?![\p{L}\p{N}])`, 'giu');
const MAX_LINE = 200;
const MAX_PREMISES = 2;
/** Whoever asks for the newest of something is not helped with a page from years ago. */
const FRESH_MONTHS = 12;
const ASKS_FOR_NEWEST = new RegExp([
  String.raw`(?<!\p{L})(?:latest|newest|most recent|currently|right now|today|zurzeit|momentan|heute)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:aktuell|neueste|derzeit|jüngste)`,
  String.raw`(?<!\p{L})current(?:\s+[\w-]+){0,3}\s+(?:version|release|price|number|rate|state|president|record|head)`,
].join('|'), 'iu');

/** @type {Record<string, QuestionKind>} */
const KINDS = {
  fact: 'fact', comparison: 'comparison', list: 'list', 'claim check': 'claim', explanation: 'explanation',
  advice: 'explanation', latest: 'latest', claim: 'claim',
};
/** @type {Record<string, SlotKind>} */
const FORMS = {
  number: 'number', date: 'date', name: 'name', 'yes or no': 'yes or no', text: 'explanation',
};

/** So a part is called that looks whether something is true. */
const CHECKS = /(?<!\p{L})(?:verif|check|confirm|whether|prüf|überprüf|ob(?!\p{L}))/iu;
/** The form of an answer by the first words of the question. @type {Array<[RegExp, SlotKind, QuestionKind]>} */
const FIRST_WORDS = [
  [/^how (?:many|much|long|high|tall|old|far|fast|big|large|deep|heavy)\b/i, 'number', 'fact'],
  [/^wie ?(?:viele?|lang|hoch|alt|weit|groß|tief)(?!\p{L})/iu, 'number', 'fact'],
  [/^(?:when|in (?:which|what) year|since when|wann|seit wann|in welchem jahr)\b/i, 'date', 'fact'],
  [/^(?:who|whom|whose|wer|wen|wem|wessen)\b/i, 'name', 'fact'],
  [/^(?:is|are|was|were|do|does|did|can|has|have)\b/i, 'yes or no', 'claim'],
  [/^(?:ist|sind|war|waren|hat|haben|kann|gibt es|stimmt)\b/i, 'yes or no', 'claim'],
];

/* ───────────── asking for it ───────────── */

/**
 * @param {Desk} desk
 * @param {{ question: string, today: string, key: string, registers?: Register[], hasProjects?: boolean,
 *   first?: { brief: Brief, known: string[] } }} input `registers`: that can be asked for a package; `hasProjects`: a
 *   site for code can be asked for a project; `first`: the part that looked up what the question takes for granted, and
 *   what was found; it stays as it is
 * @returns {Promise<Plan | null>} null when the model gave no usable plan
 */
export function planBrief(desk, { question, today, key, registers = [], hasProjects = false, first }) {
  const { parts } = SIZES[desk.budget.size];
  const kept = first?.brief.parts.slice(1) ?? [];
  const room = Math.max(1, parts - kept.length);
  return askModel(desk, {
    key, stage: 'plan', role: 'plan', purpose: 'research.deep.plan', percent: first ? 14 : 2,
    doing: first ? 'Planning the rest of the search' : 'Planning what has to be found',
    prompt: () => planPrompt({ question, today, parts: room, known: first?.known ?? [], registers, hasProjects }),
    use: (value) => {
      const plan = readPlan(value, { question, today, room, kept, most: MOST_POINTS[desk.budget.size] });
      if (!plan) return null;
      const named = [...listIn(value, 'packages') ?? [], ...packagesNamedIn(question)];
      const packages = packagesOf({ packages: named }, { registers,
        known: [question, ...first?.known ?? []].join('\n') });
      return { ...plan, packages, leads: leadsOf(value, { brief: plan.brief, packages, registers }) };
    },
  });
}

/* ───────────── what came back ───────────── */

/**
 * @param {unknown} value
 * @param {{ question: string, today: string, room: number, kept: Part[], most: number }} context `room`: for parts;
 *   `most`: points in all
 * @returns {Plan | null}
 */
function readPlan(value, { question, today, room, kept, most }) {
  const answer = /** @type {Record<string, unknown>} */ (value !== null && typeof value === 'object' ? value : {});
  const proposed = apart((Array.isArray(value) ? value : Array.isArray(answer.parts) ? answer.parts : [])
    .map((part) => readPart(part, question)).filter((part) => part !== null));
  if (proposed.length === 0) return null;
  const named = linesOf(answer.fields);
  const fields = named.filter((field) => FIELDS.includes(/** @type {ResearchField} */ (field)));
  const premises = kept.length > 0 ? [] : linesOf(answer.takenForGranted)
    .filter((premise) => isChecked(premise, proposed[0])).slice(0, MAX_PREMISES)
    .map((premise) => pointWords(premise.slice(0, MAX_LINE), question)).filter(Boolean);
  const kind = kindOf(KINDS[lineOf(answer.kind).toLowerCase()] ?? guessed(question).kind, question);
  const demands = demandsOf(linesOf(answer.demands), question).map((demand) => factFor(demand, question));
  const { parts, leftOut } = within(kind === 'list' ? asTable(question, proposed, premises.length > 0, demands)
    : proposed, room, most - kept.reduce((sum, { slots }) => sum + slots.length, 0), kind === 'comparison');
  const plan = numberParts({
    question, today, kind, kept, premises, fields: /** @type {ResearchField[]} */ (fields), parts,
  });
  const isAboutProduct = !fields.includes('medicine') && named.some((field) => /^(?:software|products?)$/.test(field));
  return { ...plan, brief: { ...plan.brief, isAboutProduct, ...(leftOut.length > 0 && { leftOut }) } };
}

/**
 * "Licence" in the part about Mossy and "licence" in the part about Kelp are two points, and nobody could tell them
 * apart in the report. The same point in two parts of the same name is one.
 * @param {Proposed[]} parts
 * @returns {Proposed[]}
 */
function apart(parts) {
  const isElsewhere = (/** @type {Wanted} */ { ask }, /** @type {Proposed} */ own, others = parts) => others
    .some((part) => part !== own && part.wanted.some((other) => isAlike(ask, other.ask)));
  return parts.map((part, i) => ({
    ...part, wanted: part.wanted
      .filter((one) => !isElsewhere(one, part,
        parts.slice(0, i).filter((other) => isAlike(other.question, part.question))))
      .map((one) => (isElsewhere(one, part) && !isAlike(one.ask, part.question)
        ? { ...one, ask: `${one.ask} (${part.question})`.slice(0, MAX_LINE) } : one)),
  })).filter(({ wanted }) => wanted.length > 0);
}

/**
 * As much of a plan as one run can look for. A part too many gives its points to the last one, and what then has no
 * place is kept by name: a comparison that lost two of its points without a word looks complete.
 * @param {Proposed[]} parts
 * @param {number} room for parts
 * @param {number} most points in all
 * @param {boolean} isComparison
 * @returns {{ parts: Proposed[], leftOut: string[] }}
 */
function within(parts, room, most, isComparison) {
  const kept = parts.slice(0, room);
  const last = kept[kept.length - 1];
  const more = parts.slice(room);
  if (more.length > 0) {
    kept[kept.length - 1] = {
      ...last, checks: last.checks, question: '', wanted: [last, ...more].flatMap(({ wanted }) => wanted),
      queries: [last, ...more].flatMap(({ queries }) => queries),
    };
  }
  /** @type {string[]} */
  const leftOut = parts.flatMap(({ cut = [] }) => cut);
  const asks = kept.flatMap(({ wanted }) => wanted.map(({ ask }) => ask));
  const useful = isComparison ? mostUseful(asks, most) : new Set(asks);
  let free = most;
  const own = kept.map((part, i) => {
    // Every part that follows gets at least one point.
    const fits = Math.max(1, free - (kept.length - 1 - i));
    const chosen = part.wanted.filter(({ ask }) => useful.has(ask));
    const wanted = (chosen.length > 0 ? chosen : part.wanted).slice(0, fits);
    leftOut.push(...part.wanted.filter((one) => !wanted.includes(one)).map(({ ask }) => ask));
    free -= wanted.length;
    return { ...part, wanted, question: part.question || titleFrom(wanted) };
  });
  return { parts: own, leftOut };
}

/** A part whose own title cannot be used is called by its points. @param {Wanted[]} wanted @returns {string} */
const titleFrom = (wanted) => wanted.slice(0, 2).map(({ ask }) => ask).join(', ').slice(0, MAX_LINE);

/**
 * @typedef {{ ask: string, kind: SlotKind, label?: string, isFact?: boolean, condition?: string }} Wanted `isFact`:
 *   about each thing of a list; `condition`: what the question demands of it
 * @typedef {{ question: string, wanted: Wanted[], queries: string[], checks: boolean, cut?: string[] }} Proposed
 *   `checks`: this part asks whether something is true; `cut`: facts about the things of a list that found no place
 */

/** @param {unknown} part @param {string} question @returns {Proposed | null} */
function readPart(part, question) {
  if (typeof part === 'string') return readPart({ part }, question);
  if (part === null || typeof part !== 'object') return null;
  const fields = /** @type {Record<string, unknown>} */ (part);
  const slots = Array.isArray(fields.slots) ? fields.slots : [];
  /** @type {Wanted[]} */
  const wanted = [];
  for (const slot of slots) {
    const planned = (lineOf(slot?.want) || lineOf(slot?.slot ?? slot).replaceAll('_', ' ')).slice(0, MAX_LINE);
    const all = pointWords(planned, question);
    const kind = FORMS[lineOf(slot?.form).toLowerCase()] ?? 'explanation';
    const single = singlePoints(all, question);
    for (const { ask, label: own } of single) {
      if (!/\p{L}/u.test(ask) || wanted.some((other) => isAlike(ask, other.ask))) continue;
      const label = labelOf(own || (single.length === 1 && languageOf(question) === 'en' ? lineOf(slot?.slot) : ''));
      wanted.push({ ask, kind: single.length > 1 ? formOfPiece(ask, kind) : kind, ...(label && { label }) });
    }
  }
  const title = lineOf(fields.part).slice(0, MAX_LINE);
  const asks = wanted.map(({ ask }) => ask);
  if (!/\p{L}/u.test([title, ...asks].join(' '))) return null;
  const queries = linesOf(fields.queries).slice(0, 3);
  // A plan for another question has the right form and none of its words.
  if (!isAbout(question, [title, ...asks, ...queries].join(' '))) return null;
  const heading = titleWords(title, question);
  return {
    question: heading || titleFrom(wanted) || question, queries,
    checks: wanted.some(({ kind }) => kind === 'yes or no') || CHECKS.test(title),
    wanted: wanted.length > 0 ? wanted : [{ ask: heading || question, kind: 'explanation' }],
  };
}

/** "last_change" is "Last change" at the head of a column. Models give these names in English, whatever the question.
 * @param {string} key */
function labelOf(key) {
  const label = key.replaceAll('_', ' ').trim();
  return /\p{L}/u.test(label) && label.length <= MAX_LABEL ? label[0].toUpperCase() + label.slice(1) : '';
}

/**
 * Whether a text shares a word with the question, as far as both are in one language.
 * @param {string} question
 * @param {string} text
 */
function isAbout(question, text) {
  // A few words have no language that can be told; plans are mostly written in English.
  if ((languageOf(question) ?? 'en') !== (languageOf(text) ?? 'en')) return true;
  const stems = new Set(words(question).map(stem));
  return words(text).some((word) => stems.has(stem(word)));
}

/** @param {string} word */
const stem = (word) => word.slice(0, 5);

/**
 * The same words in another order. One other word is another point: "speed of A" and "speed of B".
 * @param {string} text
 * @param {string} other
 */
function isAlike(text, other) {
  const [own, before] = [new Set(words(text).map(stem)), new Set(words(other).map(stem))];
  return own.size === before.size && [...own].every((word) => before.has(word));
}

/**
 * Models name something that "is taken for granted" for every question, such as "goldfish exist". It counts when the
 * first part of the same plan looks it up.
 * @param {string} premise
 * @param {Proposed} first
 */
function isChecked(premise, first) {
  if (!first.checks) return false;
  const part = new Set(words([first.question, ...first.wanted.map(({ ask }) => ask)].join(' ')).map(stem));
  const said = words(premise).map(stem);
  return said.filter((word) => part.has(word)).length * 2 > said.length;
}

/**
 * "All countries that…" is one table, whatever the parts of the plan are: one point names the things, and every other
 * one is a fact that is looked for about each of them.
 * @param {string} question
 * @param {Proposed[]} parts
 * @param {boolean} hasPremise the first part may only check what the question takes for granted
 * @param {Wanted[]} demands facts that show whether a thing fits the question
 * @returns {Proposed[]}
 */
function asTable(question, parts, hasPremise, demands) {
  const isCheck = hasPremise && parts.length > 1 && parts[0].checks;
  const rest = isCheck ? parts.slice(1) : parts;
  const all = rest.flatMap(({ wanted }) => wanted);
  const at = pointOfThings(all, question);
  /** @type {Wanted} */
  const things = typeof at === 'number' ? all[at] : at;
  // "The second program" is one more thing and no fact about the first.
  const plain = (/** @type {string} */ ask) => ask.replace(WHICH_ONE, ' ');
  const planned = all.filter((one, i) => one !== things && !isAlike(plain(one.ask), plain(things.ask))
    && all.findIndex((other) => isAlike(other.ask, one.ask)) === i);
  // Without what the question demands, a list has things on it that nobody can use. So this is never left out.
  const isDemand = (/** @type {Wanted} */ { ask }) => demands.some(({ condition = '' }) => asksFor(ask, condition));
  const shown = demands.map((demand) => ({
    ...demand, label: planned.find(({ ask }) => asksFor(ask, demand.condition ?? ''))?.label ?? demand.label,
  }));
  const others = planned.filter((fact) => !isDemand(fact));
  const room = Math.max(0, MAX_FACTS - shown.length);
  const facts = [...others.slice(0, room), ...shown];
  const named = withKind(things.ask, question, demands.map(({ condition = '' }) => condition));
  return [...(isCheck ? [parts[0]] : []), {
    question: rest[0].question, checks: rest[0].checks, queries: rest.flatMap(({ queries }) => queries),
    wanted: [{ ...things, ask: named, kind: 'list' }, ...facts.map((fact) => ({ ...fact, isFact: true }))],
    cut: others.slice(room).map(({ ask }) => ask),
  }];
}

/* ───────────── putting it together ───────────── */

/**
 * @param {object} input
 * @param {string} input.question
 * @param {string} input.today
 * @param {QuestionKind} input.kind
 * @param {ResearchField[]} input.fields
 * @param {string[]} input.premises
 * @param {Part[]} input.kept parts of an earlier plan, with their numbers
 * @param {Proposed[]} input.parts
 * @returns {Plan}
 */
function numberParts({ question, today, kind, fields, premises, kept, parts }) {
  const maxAgeMonths = kind === 'latest' ? FRESH_MONTHS : null;
  /** @type {Query[]} */
  const queries = [];
  const own = parts.map(({ question: ask, wanted, queries: planned }, at) => {
    const id = `S${kept.length + at + 1}`;
    const known = kept.flatMap(({ slots: earlier }) => earlier);
    const fresh = wanted.filter((slot) => !known.some((other) => isAlike(slot.ask, other.ask)));
    const numbered = (at === 0 ? withPremises(fresh, premises) : fresh)
      .map((slot, i) => ({ id: `${id}.${i + 1}`, ...slot, key: true, maxAgeMonths }));
    const list = numbered.find(({ kind: form }) => form === 'list')?.id;
    const slots = numbered.map(({ isFact, ...slot }) => ({ ...slot, ...(isFact && list && { of: list }) }));
    queries.push(...planned.map((query) => ({ query, slots: slots.map((slot) => slot.id) })));
    return { id, question: ask, fields: partFields(fields), slots };
  }).filter(({ slots }) => slots.length > 0);
  const whole = { id: 'S0', question, fields: partFields(fields), slots: [] };
  const brief = { question, kind, today, parts: [whole, ...kept, ...own] };
  return { premises, queries, packages: [], leads: [], brief };
}

/** @param {ResearchField[]} fields @returns {ResearchField[]} */
const partFields = (fields) => [...new Set([...fields, /** @type {const} */ ('general')])];

/**
 * The question as its own plan.
 * @param {{ question: string, today: string }} input
 * @returns {Plan}
 */
export function planByCode({ question, today }) {
  const ask = question.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE);
  const { slot, kind } = guessed(question);
  return numberParts({
    question, today, kind: kindOf(kind, question), fields: [], premises: [], kept: [],
    parts: [{ question: ask, wanted: [{ ask, kind: slot }], queries: [questionQuery(question)], checks: false }],
  });
}

/** @param {string} question @returns {{ slot: SlotKind, kind: QuestionKind }} */
function guessed(question) {
  const found = FIRST_WORDS.find(([pattern]) => pattern.test(question.trim()));
  return found ? { slot: found[1], kind: found[2] } : { slot: 'explanation', kind: 'explanation' };
}

/** @param {QuestionKind} kind @param {string} question @returns {QuestionKind} */
const kindOf = (kind, question) => (kind === 'fact' && ASKS_FOR_NEWEST.test(question) ? 'latest' : kind);
