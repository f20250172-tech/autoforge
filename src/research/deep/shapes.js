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
 * @typedef {'fact' | 'comparison' | 'list' | 'latest' | 'claim' | 'explanation'} QuestionKind
 *   `claim`: "is it true that…"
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
 * @property {string} [of] a fact that is asked for each thing of a list: the id of the slot that names the things
 * @property {string} [label] a few words for the head of a column
 * @property {string} [condition] what the question demands of every thing of a list and this fact shows, in the words
 *   of the question: "actively maintained" (shown by the day of the last change), "free"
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
 * @property {string[]} [leftOut] points that the plan had and that nobody looks for, because there were too many
 * @property {boolean} [isAboutProduct] the question is about software or a product: see `productIn` in source-class.js
 */

/**
 * @typedef {'authority' | 'study' | 'data' | 'maker' | 'reference' | 'press' | 'community' | 'shop'
 *   | 'unknown'} SourceClass
 *   authority: law, office, court, standards body; study: paper with a DOI, preprint, review; data: numbers or facts
 *   from a register or an interface; maker: somebody about their own product or project; reference: encyclopaedia,
 *   textbook;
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
 * @property {string} [home] of a package: where its code lies, as its register says: "owner/name" in small letters
 * @property {string} [about] of a repository: the name of the package whose register calls it the home of its code,
 *   when the two have different names
 * @property {boolean} [live] an entry of a register, asked for in this run: it says how things are today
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
 * @property {string} [thing] in an answer to a list: the name of the thing it is about, as the page writes it
 * @property {string} page id of the page
 * @property {number[]} sentences numbers of the sentences the claim rests on
 * @property {string} quote those sentences, word for word; "[...]" where something was left out
 * @property {string} context what stood around them, one in each line: title with the site, heading, sentence before.
 *   It tells what "it" or "there" is and belongs to the checks and beside the quote, never into it
 * @property {string[]} signs questions of the guard for the call that checks the claim; empty when nothing was noticed
 * @property {string | null} lang language of the page, which decides whether "14,700" is a large number
 * @property {boolean} isQuote the text is the quote, because no wording of the model passed
 * @property {'not asked' | 'all' | 'part' | 'no'} support what a fresh look at claim and quote said
 * @property {string} [shown] the quote as a reader sees it, when that is another form: a row with the names of its
 *   columns
 * @property {boolean} [isShortRight] whether `value` is right when it stands alone, as in the cell of a table. Not set:
 *   nobody looked at it, and the program goes by the limits that the text has
 * @property {'now' | 'past' | 'planned' | 'not said'} [when] whether it holds today, as far as the quote and what stands
 *   around it say. Not set: nobody looked at it
 * @property {string} [asOf] the year of an old page, from its title, heading or address, when the text names no year
 * @property {{ said: 'yes' | 'no' | 'not said', limit: string }} [answered] what the checking call answered to the
 *   question of the slot, and the words of the source that limit it ("for React Native"). `said` decides whether a thing
 *   fits: "not said" is no "no". `isShortRight` decides only whether `value` may stand alone in a cell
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
 * @property {string | null} newest date of the newest page behind them; null when none has a date
 * @property {string} [thing] in an answer to a list: the name of the thing they are about; '' when that is not known
 */

/**
 * Groups of one slot that do not agree.
 * @typedef {object} Conflict
 * @property {string} slot
 * @property {string[]} groups
 * @property {'other time' | 'other unit' | 'other place' | 'one page' | 'replaced' | 'open'} likely what code can tell
 *   from the fields; `one page`: all of it stands on one page or in copies of one text, so that no source contradicts
 *   another; `open` is put to the model
 * @property {string} sentence what the report says about it; '' until it is known
 * @property {string} [thing] of a list, that the groups are about
 */

/**
 * @typedef {object} SlotState
 * @property {string} slot
 * @property {'filled' | 'thin' | 'empty'} state thin: something was found, but too little or too old to rely on
 * @property {string} why how sure this is and why, in words that can stand in the report
 * @property {string[]} groups
 * @property {boolean} key as in the slot
 * @property {number} claims how many claims were found for it
 * @property {number} origins independent texts that say the same, of those that are recent enough. For the things of a
 *   list, and for a fact about each of them, the smallest of these numbers: independence counts for one thing
 * @property {boolean} [settled] the one source is the place that decides it, such as the register of a package for its
 *   newest version, so that a second one would add nothing
 * @property {string[]} [without] names of the things of a list for which this fact was not found
 * @property {{ parts: string[], isSure: boolean }} [lacks] of a point that asks for several things at once: those that
 *   nothing was found about, and whether the rest is well supported
 * @property {boolean} [undecided] of a yes-or-no point: something was found, and nothing of it says yes or no
 */

/** @typedef {{ text: string, claims: string[] }} WrittenSentence as a model wrote it, with the ids of its claims */

/**
 * A sentence after the check. `problems` are written for the model that gets a second try.
 * @typedef {WrittenSentence & { ok: boolean, problems: string[] }} CheckedSentence
 */

/**
 * What a model call is for. `plan`: parts, queries, choice of pages, gaps; `read`: one page; `check`: support,
 * doubtful pairs, disagreements; `write`: sections, short answer, second try; `finish`: the last look at the finished
 * sentences. It has a call of its own, and that call is counted under `check`.
 * @typedef {'plan' | 'read' | 'check' | 'write' | 'finish'} Stage
 */

/** @typedef {{ size: 'small' | 'medium' | 'large', used: Record<Exclude<Stage, 'finish'>, number> }} Budget */

/**
 * How a run went, for the last part of the report.
 * @typedef {object} RunFacts
 * @property {Array<{ query: string, slots: string[] }>} searches `slots`: looked for; empty: the whole question
 * @property {number} rounds
 * @property {SourceUse[]} sources
 * @property {Array<{ url: string, why: string }>} failed pages that could not be read
 * @property {Record<string, string[]>} copies id of a page → addresses with the same text that were not read again
 * @property {string[]} dropped why a claim was left out, as it can follow "because"; once for each claim
 * @property {Budget} budget
 * @property {string[]} models
 * @property {Suggested[]} [suggested] names that the model knew and that were looked up; empty when it knew none
 */

/**
 * A name that the model remembered. It is a lead and never a fact.
 * @typedef {object} Suggested
 * @property {string} name
 * @property {'used' | 'not fitting' | 'not read' | 'nothing found' | 'not asked'} state `used`: a statement rests on
 *   its page; `not fitting`: what was found under this name says nothing of what was asked; `not read`: no call left
 *   for it; `not asked`: no source that knows such names could be asked
 */

/**
 * @typedef {object} SourceUse
 * @property {string} tool id
 * @property {string} title
 * @property {number} calls
 * @property {number} results
 * @property {string} problem e.g. "rests until 14:00 UTC, after too many requests"; '' without one
 * @property {boolean} built AutoForge wrote this tool itself
 * @property {number} [skipped] questions that were left out, because the source allows only few in a short time
 */

/**
 * A page whose text the run had in its hands, whether or not the report uses it.
 * @typedef {object} OpenedPage
 * @property {string} url that was opened; of a stored copy the address of the copy
 * @property {string} sourceId its text in the research base
 * @property {string} tool id of the source that found it, or that a person named it to
 * @property {number} readAt when, in milliseconds since 1970
 */

/**
 * @typedef {object} ReportInput
 * @property {Brief} brief
 * @property {WrittenSentence[]} answer checked sentences; empty when nothing could be written
 * @property {Array<{ title: string, sentences: WrittenSentence[] }>} sections as above; may be empty
 * @property {Claim[]} claims
 * @property {ClaimGroup[]} groups
 * @property {Page[]} pages
 * @property {Conflict[]} conflicts
 * @property {SlotState[]} coverage
 * @property {RunFacts} run
 */

/**
 * The report for programs. The numbers are those of the citations.
 * @typedef {object} Report
 * @property {Array<{ text: string, citations: number[] }>} claims
 * @property {Array<{ ask: string, state: SlotState['state'], why: string }>} points
 * @property {string[]} open what was not found
 * @property {SourceUse[]} sources
 * @property {number} modelCalls
 * @property {string[]} models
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
 * @property {number} write of these, the calls for writing, which checking may not use up either; one of them is for the
 *   last look at the finished sentences
 */

/** @type {Readonly<Record<'small' | 'medium' | 'large', Readonly<Size>>>} */
export const SIZES = Object.freeze({
  small: Object.freeze({ calls: 15, rounds: 2, parts: 3, queries: 4, tools: 4, pages: [4, 3], keep: 6, write: 2 }),
  medium: Object.freeze({ calls: 40, rounds: 2, parts: 4, queries: 8, tools: 6, pages: [10, 6], keep: 17, write: 8 }),
  large: Object.freeze({
    calls: 100, rounds: 3, parts: 5, queries: 14, tools: 8, pages: [18, 14, 6], keep: 40, write: 13,
  }),
});

/** @type {readonly ResearchField[]} */
export const FIELDS = Object.freeze([
  'general', 'science', 'medicine', 'software', 'experience', 'numbers', 'law', 'books', 'news', 'archive',
]);
