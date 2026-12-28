// @ts-check
/**
 * What the parts of the deep research bot pass to each other, and how large a run may become.
 *
 * The unit of work is the claim: one statement that rests on numbered sentences of one page. The model chooses the
 * sentences; the quote, the link and the date are put in by code. The report is a view of the checked claims.
 * Decisions: docs/design/research-bot/DECISIONS.md.
 */

/** @typedef {import('../../types.js').ResearchField} ResearchField */

/**
 * @typedef {'fact' | 'comparison' | 'list' | 'latest' | 'claim' | 'explanation'} QuestionKind `claim`: "is it true that…"
 * @typedef {'number' | 'date' | 'name' | 'yes or no' | 'list' | 'explanation'} SlotKind
 */

/**
 * One thing that has to be known to answer the question.
 * @typedef {object} Slot
 * @property {string} id "S2.1": second part, first slot
 * @property {string} ask what is looked for, as a question or a short phrase
 * @property {SlotKind} kind
 * @property {boolean} key without it the question is not answered
 * @property {'premise'} [about] set when the slot checks something that the question takes for granted
 * @property {number | null} maxAgeMonths a source older than this does not fill the slot; null: age does not matter
 */

/**
 * @typedef {object} Part
 * @property {string} id "S1"
 * @property {string} question
 * @property {ResearchField[]} fields which kinds of sources fit
 * @property {Slot[]} slots
 */

/**
 * The plan of a run. Part "S0" is always the question itself, as it was asked, without slots.
 * @typedef {object} Brief
 * @property {string} question as it was asked
 * @property {QuestionKind} kind
 * @property {string} today ISO date
 * @property {Part[]} parts
 */

/** @typedef {{ n: number, text: string, heading?: string }} Sentence numbered from 1 within its page */

/**
 * @typedef {'authority' | 'study' | 'data' | 'maker' | 'reference' | 'press' | 'community' | 'shop' | 'unknown'} SourceClass
 *   authority: law, office, court, standards body; study: paper with a DOI, preprint, review; data: numbers or facts from
 *   a register or an interface; maker: somebody about their own product or project; reference: encyclopaedia, textbook;
 *   press: news; community: forum, comment, question and answer; shop: sells what it writes about
 */

/**
 * A document that was read.
 * @typedef {object} Page
 * @property {string} id "P3"
 * @property {string} url
 * @property {string} title
 * @property {string} tool id of the source that found it
 * @property {string} kind paper, comment, repository …; '' when unknown
 * @property {SourceClass} class
 * @property {string | null} date ISO date (or year, or year and month) of publication; null: undated, never guessed
 * @property {string} dateFrom where the date was found; '' without one
 * @property {string} origin pages with the same origin are copies of one text
 * @property {string} warning e.g. "withdrawn"; '' without one
 * @property {string} sourceId the page in the research base
 */

/**
 * @typedef {object} Claim
 * @property {string} id "C12"
 * @property {string} slot id of the slot it fills
 * @property {string} text one statement in the words of the model, or the quote itself when the check was not passed
 * @property {string} [value] the number, date or name that is asked for
 * @property {string} [unit]
 * @property {string} [year] the time the value is about, which is not the date of the page
 * @property {string} [place]
 * @property {string} page id of the page
 * @property {number[]} sentences numbers of the sentences the claim rests on
 * @property {string} quote those sentences, word for word
 * @property {boolean} isQuote the text is the quote, because no wording of the model passed
 * @property {'not asked' | 'all' | 'part' | 'no'} support what a fresh look at claim and quote said
 */

/**
 * Claims that say the same about the same slot.
 * @typedef {object} ClaimGroup
 * @property {string} id "G4"
 * @property {string} slot
 * @property {string} lead id of the claim that stands for the group
 * @property {string[]} claims ids, the lead included
 * @property {number} origins number of independent texts behind them, as far as can be told
 * @property {SourceClass[]} classes
 * @property {string | null} newest date of the newest page behind them
 */

/**
 * Groups of one slot that do not agree.
 * @typedef {object} Conflict
 * @property {string} slot
 * @property {string[]} groups
 * @property {'other time' | 'other unit' | 'other place' | 'replaced' | 'open'} likely what code can tell from the fields;
 *   `open` is put to the model
 * @property {string} sentence what the report says about it; '' until it is known
 */

/**
 * @typedef {object} SlotState
 * @property {string} slot
 * @property {'filled' | 'thin' | 'empty'} state thin: something was found, but too little or too old to rely on
 * @property {string} why in words that can stand in the report
 * @property {string[]} groups
 */

/**
 * How many model calls a run may make, and how it divides them. `keep` are the calls for checking and writing that no
 * earlier stage may use up. The numbers are a start from published studies, to be corrected by our own measurements.
 * @typedef {object} Size
 * @property {number} calls
 * @property {number} rounds
 * @property {number} parts most parts of a question
 * @property {number} queries most queries in one round
 * @property {number} tools most sources asked per query
 * @property {number[]} pages documents read in each round
 * @property {number} keep
 */

/** @type {Readonly<Record<'small' | 'medium' | 'large', Readonly<Size>>>} */
export const SIZES = Object.freeze({
  small: Object.freeze({ calls: 15, rounds: 2, parts: 3, queries: 4, tools: 4, pages: [4, 3], keep: 6 }),
  medium: Object.freeze({ calls: 40, rounds: 2, parts: 4, queries: 8, tools: 6, pages: [10, 6], keep: 17 }),
  large: Object.freeze({ calls: 100, rounds: 3, parts: 5, queries: 14, tools: 8, pages: [18, 14, 6], keep: 40 }),
});

/** @type {readonly ResearchField[]} */
export const FIELDS = Object.freeze([
  'general', 'science', 'medicine', 'software', 'experience', 'numbers', 'law', 'books', 'news', 'archive',
]);
