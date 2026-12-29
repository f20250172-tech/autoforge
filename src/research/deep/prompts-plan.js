// @ts-check
/**
 * What the bot says to a language model when it plans a research and chooses the next searches. How the wordings were
 * measured is told in prompts.js.
 */
import { readableDate } from './facts.js';
import { languageOf } from './language.js';
import { TEXT, TEXTS, inLine, listOf, record } from './prompts.js';

/**
 * @typedef {import('../../types.js').JsonSchema} JsonSchema
 * @typedef {import('./prompts.js').Prompt} Prompt
 */

/* ───────────── the plan ───────────── */

export const KINDS = ['fact', 'comparison', 'list', 'claim check', 'explanation', 'advice'];
export const FORMS = ['number', 'date', 'name', 'yes or no', 'text'];
/** "products" is no kind of source. It tells that a site with the name of the thing is that of its maker. */
const FIELDS_ASKED = ['science', 'medicine', 'software', 'products', 'experience', 'numbers', 'law', 'books', 'news'];
/** Two things with six facts each. With less, a comparison lost the last facts of the second thing. */
const MOST_SLOTS = 12;

/** @type {JsonSchema} */
const PLAN = record(['kind', 'takenForGranted', 'demands', 'parts'], {
  kind: { type: 'string', enum: KINDS },
  takenForGranted: { ...TEXTS, maxItems: 3 },
  demands: { ...TEXTS, maxItems: 2 },
  fields: { type: 'array', maxItems: 3, items: { type: 'string', enum: FIELDS_ASKED } },
  parts: {
    type: 'array', minItems: 1, maxItems: 5,
    items: record(['part', 'slots', 'queries'], {
      part: TEXT,
      slots: {
        type: 'array', minItems: 1, maxItems: MOST_SLOTS,
        items: record(['slot', 'want', 'form', 'enough'], {
          slot: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' }, want: TEXT, form: { type: 'string', enum: FORMS },
          enough: { type: 'string', enum: ['one primary source', 'two independent sources'] },
        }),
      },
      queries: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', maxLength: 80 } },
    }),
  },
});

/**
 * The plan with names, for the sources that only know names. The place of a suggested one is free text: many are in no
 * register, and some models refuse a choice with an empty answer.
 * @param {string[]} places registers that can be asked
 * @returns {JsonSchema}
 */
const planWithNames = (places) => record([...(PLAN.required ?? []), ...(places.length > 0 ? ['packages'] : []),
  'suggested'], {
  ...PLAN.properties,
  ...(places.length > 0 && { packages: {
    type: 'array', maxItems: 6,
    items: record(['name', 'version', 'place'], { name: TEXT, version: TEXT, place: { type: 'string', enum: places } }),
  } }),
  suggested: { type: 'array', maxItems: 8, items: record(['name', 'place'], { name: TEXT, place: TEXT }) },
});

/**
 * @param {{ question: string, today: string, parts: number, known: string[],
 *   registers?: Array<{ place: string, holds: string }>, hasProjects?: boolean }} input `known`: what was looked up
 *   before this plan about what the question takes for granted; `registers`: that can be asked for a package by its
 *   name; `hasProjects`: so can a site for code. Without both of them the plan has no names of its own
 * @returns {Prompt}
 */
export function planPrompt({ question, today, parts, known, registers = [], hasProjects = false }) {
  const language = { de: ' in German', en: ' in English' }[languageOf(question) ?? ''] ?? ' in the language of the question';
  const before = known.length === 0 ? '' : `
What the question takes for granted was looked up first. This was found:
${known.map((line) => `- ${inLine(line)}`).join('\n')}
Plan only the rest. When this shows that the question takes something wrong for granted, ask for what is true instead.
`;
  const places = registers.map(({ place, holds }) => (holds ? `${place} (${holds})` : place)).join(' or ');
  const packages = places && `
8. packages: every software package or product that the question names and that is listed at ${places}. name: exactly as it is called there. version: only if the question names one, otherwise "". place: where it is listed. Empty if the question names no such package or product. Do not add any that the question does not name.`;
  const withNames = Boolean(places) || hasProjects;
  const suggested = withNames && `
${places ? 9 : 8}. suggested: only if the question asks which things of a kind there are, or for the best one of a kind, and these are programs, packages or projects: all that you know and that fit, at most 8, the best known first. They are only looked up and prove nothing. name: exactly as it is published, one name each. place: ${places ? `where it is listed (${registers.map(({ place }) => place).join(', ')}), or "" if you do not know` : '""'}. Empty for every other question.`;
  return {
    system: 'You plan a research. You do not answer the question and you do not guess the answer. Other programs search '
      + 'and read; they follow your plan.',
    user: `Today is ${readableDate(today)}.
Question: ${question}
${before}
Make the plan:
1. kind: "fact" (one or a few facts), "comparison" (the same points for several things), "list" (find all of something), "claim check" (is it true that ...), "explanation" (why or how), "advice" (what should somebody do).
2. takenForGranted: what the question takes as given and what could be wrong, in the language of the question. "Why was X closed?" and "Since when is X closed?" take as given: "X was closed". Empty if there is nothing.
3. parts: 1 to ${parts} parts that together answer the question, and nothing beyond it. If something is taken for granted, the first part checks it. For a claim check, one part looks for evidence for it and one for evidence against it. For a comparison, every thing gets the same slots, and no slot of any of them is left out.
4. slots: what has to be found, one single thing per slot, at most ${MOST_SLOTS} in a part, with a short name of its own. want and part: a few words${language}, as the question calls the thing. Never put a number, a year, a reason or anything else into them that you know or guess and the question does not say. "Version, licence and price of X" are three slots: version of X, licence of X, price of X. For a "list", the first slot asks for the names of the things, and each other slot for one fact about each of them. enough: "one primary source" for what an official page, a registry or a law states; "two independent sources" for everything that is measured, disputed or reported.
5. queries: 1 to 3 per part, as one types them into a search engine: 2 to 7 key words, with the full name of the thing, no question, no quotation marks, no operators. The queries of one part use different words. Do not put a guessed answer into a query. If the question is not in English, write one query in its language and one in English.
6. fields: what the question is about, at most 3: "products" for a thing with a name that a company sells. Empty if none fits.
7. demands: for a question that asks which things there are: what the question demands of each of them, in its own words, such as "free" or "still maintained". Only what a thing can fail, not what kind of thing it is. Empty if it demands nothing.${packages || ''}${suggested || ''}`,
    name: 'the plan',
    schema: withNames ? planWithNames(registers.map(({ place }) => place)) : PLAN,
    example: {
      kind: 'comparison', takenForGranted: ['Both towers are finished.'], demands: [], fields: ['numbers'],
      ...(places && { packages: [] }), ...(withNames && { suggested: [] }),
      parts: [{
        part: 'Height of the two towers',
        slots: [
          { slot: 'height_a', want: 'height of tower A in metres', form: 'number', enough: 'one primary source' },
          { slot: 'height_b', want: 'height of tower B in metres', form: 'number', enough: 'one primary source' },
        ],
        queries: ['tower A height metres', 'tower B height metres'],
      }],
    },
  };
}

/* ───────────── the next searches ───────────── */

/**
 * @param {object} input
 * @param {string} input.question
 * @param {string} input.today
 * @param {string[]} input.table "S1.1 | what is wanted | thin | what was found"
 * @param {string[]} input.tried "query -> what it brought"
 * @param {string} input.example id of a slot
 * @returns {Prompt}
 */
export const searchPrompt = ({ question, today, table, tried, example }) => ({
  system: 'You choose the next searches of a research. You do not answer the question.',
  user: `Today is ${readableDate(today)}.
Question: ${question}

What was found so far:
${table.map(inLine).join('\n')}

Searches tried and what they brought:
${tried.map(inLine).join('\n')}

Give new searches for the slots that are "empty" or "thin", at most 2 for each, and none for slots that are "filled". A search that brought nothing for its slot is not repeated in other order: use other words for the same thing, the name of the office, register or journal that would publish it, another language of the country, or a wider term. 2 to 7 key words, no question, no operators. One search is about one thing: when a fact is missing for two of them, give two searches with one name each. Do not put a guessed answer into a query. new: in a few words, what is different from the searches tried.`,
  name: 'the next searches',
  schema: listOf('queries', record(['slot', 'query', 'new'], {
    slot: TEXT, query: { type: 'string', maxLength: 80 }, new: TEXT,
  }), { maxItems: 12 }),
  example: {
    queries: [{
      slot: example, query: 'tower B structural height architect data sheet',
      new: 'architect data sheet instead of the name alone',
    }],
  },
});
