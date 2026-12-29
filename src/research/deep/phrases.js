// @ts-check
/**
 * Every set phrase of a report, for each language in which a report can be written.
 *
 * To add a language: copy phrases-de.js, translate it, and name it in `LANGUAGES`. TypeScript says what is missing.
 * Only what the program itself says stands here. The sentences of the answer come from a language model, and the
 * quotations from the pages.
 */
import { DE } from './phrases-de.js';

/** @typedef {import('./shapes.js').SourceClass} SourceClass */

const EN = {
  lang: 'en',
  and: 'and',
  /** @type {Record<string, string>} */
  languages: {
    en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', nl: 'Dutch', pt: 'Portuguese',
  },
  months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November',
    'December'],
  /** Behind the number of a day. */
  dayEnd: '',

  headings: {
    answer: 'Answer', sure: 'How sure is this?', disagree: 'Where sources disagree', missing: 'What we did not find',
    evidence: 'The evidence', made: 'How this was made', sources: 'What the sources say',
  },

  /** How a statement begins that is not in the words of the report. `isExact`: the words of the page follow. */
  says: {
    against: 'But another source says: ',
    /** Behind that one, so that it does not read like a stutter. */
    another: 'Another one says: ',
    samePage: 'The same page also says: ',
    /** Where more than one page stands before it. */
    thatPage: (/** @type {string} */ site) => `The page on ${site} also says: `,
    withdrawn: 'A paper that was withdrawn said: ',
    foreign: (/** @type {string} */ site, /** @type {string} */ language, /** @type {boolean} */ isExact) =>
      `${site} says in ${language}${isExact ? '' : ', not word for word'}: `,
    foreignInList: (/** @type {string} */ language) => `in ${language}: `,
    foreignAgainst: (/** @type {string} */ site, /** @type {string} */ language, /** @type {boolean} */ isExact) =>
      `But ${site} says in ${language}${isExact ? '' : ', not word for word'}: `,
    foreignWithdrawn: (/** @type {string} */ _, /** @type {string} */ language, /** @type {boolean} */ isExact) =>
      `A paper that was withdrawn said in ${language}${isExact ? '' : ', not word for word'}: `,
  },

  answer: {
    none: 'We did not find an answer. No page that we could read says something about it that can be checked.',
    bare: 'This is what the sources say, without a summary of our own:',
    note: 'Please note:',
    empty: (/** @type {string} */ points) => `We found nothing about ${points}.`,
    /** For "which is the better choice": `isSaid`: a source gives a judgement of its own, and the answer names it. */
    judgement: (/** @type {boolean} */ isSaid) => (isSaid
      ? 'This report makes no choice of its own: whether that holds for you depends on what matters to you.'
      : 'The sources we found do not decide which is the better choice. They give the facts above, and which of these '
        + 'count depends on what matters to you.'),
    /** Pages that the search found, and that did not open or that no model could read. */
    noneRead: (/** @type {number} */ n) => `We could not read what we found: ${n === 1
      ? 'the only page that the search gave us was not readable'
      : `none of the ${n} pages that the search gave us could be read`}. So this does not mean `
      + 'that there is no answer to the question. Start the research again later.',
    unread: (/** @type {number} */ n) => (n === 1
      ? 'One page that the search gave us could not be read, and it may say more.'
      : `${n} pages that the search gave us could not be read, and they may say more.`),
    /** Before the statements, when a question for yes or no got neither. `points`: '' when the whole question did. */
    open: (/** @type {string} */ points) => (points === ''
      ? 'The question itself stayed open: none of the sources we read says yes or no. This is what they say about it:'
      : `This stayed open, because none of the sources we read says yes or no: ${points}.`),
    /** Before what a register or a project says itself, when nobody confirms what a "why" asks about. */
    nothingSays: 'The question takes something for granted, and we found nothing that says so. The register or the '
      + 'project itself shows this:',
    /** The same, when the entry itself speaks of an end. */
    onlyState: 'We found no source that answers the question itself. The register or the project itself says this '
      + 'about it:',
    onlyEntry: 'We found no source that answers the question. The register or the project itself shows this:',
    /** Before the same behind an answer that others gave. */
    beside: 'Compare this with what the register or the project itself shows:',
    /** Points that the plan had and that nobody looked for. */
    cut: (/** @type {string} */ points) =>
      `We did not look for ${points}, because that was too much for one research. Ask for it in a question of its own.`,
    thin: (/** @type {string} */ points) => `What we found about ${points} is not certain.`,
    disputed: (/** @type {string} */ points) => `The sources do not agree about ${points}.`,
    /** Of a list. `gaps`: "licence (Zola, Hugo)". */
    gaps: (/** @type {string[]} */ gaps) => `Not found: ${gaps.join('; ')}.`,
    /** `sources`: what was to be searched and gave no answer at all. */
    notSearched: (/** @type {string} */ sources) => `We could not search: there was no answer from ${sources}. So this `
      + 'does not mean that there is no answer to the question. Check the internet connection and the settings for web '
      + 'search, then start the research again.',
    partly: (/** @type {string} */ sources) => `We could not search everywhere: there was no answer from ${sources}, `
      + 'so there may be more to find. It can help to start the research again later.',
  },

  /** A source in a sentence. */
  aSource: /** @type {Record<SourceClass, string>} */ ({
    authority: 'an official source', study: 'a study', data: 'a public register or data set',
    maker: 'the maker or operator', reference: 'a reference work', press: 'a news report',
    community: 'a comment or a forum post', shop: 'a shop', unknown: 'a website that we know nothing more about',
  }),
  numbers: ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'],
  /** How sure a point is. `together`: the sources speak about the same point, but not of one voice. */
  sure: {
    /** Of a list. `many`: how many of the things are named by two sources or more. */
    things: (/** @type {number} */ n, /** @type {number} */ many) => `${n} found. ${n === 1
      ? `${many === 1 ? 'More than one independent source names' : 'Only one independent source names'} it.`
      : many === n ? 'As far as we can tell, two or more independent sources name each of them.'
        : many === 0 ? 'Each of them is named by only one independent source.'
          : `${many} of them ${many === 1 ? 'is' : 'are'} named by two or more independent sources, each of the `
            + 'others by only one.'}`,
    foundFor: (/** @type {number} */ known, /** @type {number} */ all) => `Found for ${known} of ${all}.`,
    each: (/** @type {number} */ n, /** @type {number} */ many) => (many === n
      ? 'Two or more independent sources say the same each time.'
      : many === 0 ? 'Only one independent source says it each time.'
        : `Two or more independent sources say the same for ${many} of them, only one for the others.`),
    /** As `each`, where nobody but the makers says it. */
    eachMaker: 'Each time only the makers say this about their own thing, and nobody else confirms it.',
    /** Where one source is enough, because it is the one that decides. */
    itself: /** @type {Record<string, string>} */ ({
      register: 'This comes from the register itself, so one source is enough.',
      project: 'This comes from the project itself, so one source is enough.',
      projectregister: 'This comes from the registers and the projects themselves, so one source each is enough.',
    }),
    /** Behind `each`: things with two prices or two dates. */
    differ: (/** @type {number} */ n) => `For ${n} of them we found more than one answer.`,
    /** Of a point that asks for several things at once: those that nothing was found about. */
    parts: (/** @type {string} */ points) => `Nothing was found about ${points}.`,
    disagree: 'But the sources do not agree, see below.',
    onePage: 'But one page gives more than one answer, see below.',
    newest: (/** @type {string} */ date) => `Newest source: ${date}.`,
    nothing: 'Nothing was found.',
    /** Behind a yes that holds only under a condition. */
    limited: 'It holds only with the limits that are named there.',
    /** Of a point that asks for yes or no. */
    noYesNo: 'Still open: none of the sources we read says yes or no.',
    /** `year`: of the page, which is years ago. */
    asOf: (/** @type {string} */ year) =>
      `Not certain: this comes from a page of the year ${year}, and it may have changed since then.`,
    /** Only those speak for it whose own thing it is. */
    maker: 'The maker or operator itself says this. No independent source was found that confirms it.',
    well: (/** @type {string} */ n, /** @type {string} */ best, /** @type {boolean} */ together) => (together
      ? `As far as we can tell, ${n} independent sources write about this, among them ${best}. A single statement may `
        + 'still rest on only one of them.'
      : `Well supported: as far as we can tell, ${n} independent sources say the same, among them ${best}.`),
    once: (/** @type {string[]} */ best) =>
      `Supported by ${best.join(' and ')}. No second independent source was found.`,
    several: (/** @type {string} */ n, /** @type {boolean} */ together) =>
      `As far as we can tell, ${n} independent sources ${together ? 'write about this' : 'say the same'}. None of them `
      + `is an official source, a study or the maker.${together
        ? ' A single statement may still rest on only one of them.' : ''}`,
    one: (/** @type {string} */ source) => `Not certain: only one source says it, ${source}.`,
    copies: (/** @type {string} */ n, /** @type {string} */ source) =>
      `Not certain: ${n} pages say it, but they go back to one source, ${source}.`,
    withdrawn: 'Not certain: the source that says it was withdrawn.',
    undated: 'Not certain: this needs a recent source, and what was found has no date.',
    old: (/** @type {string} */ date) =>
      `Not certain: this needs a recent source, and the newest one found is from ${date}.`,
  },

  disagree: {
    sides: (/** @type {string[]} */ sides) => `Some say ${sides.join(', others ')}.`,
    unknown: 'We could not find out why.',
    onePage: (/** @type {string} */ list) =>
      `One and the same page gives more than one answer: ${list}. They may be about different cases.`,
    /** What a language model takes for the reason. */
    maybe: {
      'other time': 'They seem to be about different times.',
      'other thing': 'They seem to count or mean different things.',
      'other method': 'They seem to have been measured or counted in different ways.',
    },
    /** What does not agree. */
    numbers: 'numbers', answers: 'answers',
    noYear: 'year not named', noPlace: 'place not named',
    units: (/** @type {string} */ list) => `The sources count in different units: ${list}.`,
    times: (/** @type {string} */ what, /** @type {string} */ list) =>
      `The ${what} are from different times: ${list}.`,
    places: (/** @type {string} */ what, /** @type {string} */ list) =>
      `The ${what} are about different places: ${list}.`,
    replaced: (/** @type {string} */ day, /** @type {string} */ value, /** @type {string[]} */ older) =>
      `The newest source (${day}) says ${value}. ${older.length === 1 ? 'An older one of the same kind says'
        : 'Older ones of the same kind say'} ${older.join(', ')}.`,
  },

  /** What a register or a project says itself about its own thing, in a sentence of the program. */
  entry: {
    title: 'What the register and the project say themselves',
    version: (/** @type {string} */ name) => `newest version of ${name}`,
    change: (/** @type {string} */ name) => `last change of ${name}`,
    state: (/** @type {string} */ name) => `what is said about ${name} there`,
    published: (/** @type {string} */ register, /** @type {string} */ name, /** @type {string} */ version,
      /** @type {string} */ day) =>
      `The register${register && ` ${register}`} shows version ${version} of ${name}, published on ${day}.`,
    changed: (/** @type {string} */ name, /** @type {string} */ day) =>
      `The code of ${name} was last changed on ${day}.`,
  },

  missing: {
    never: 'We did not get as far as searching for it.',
    cut: 'The plan had more points than one research can look for. Ask for this one in a question of its own.',
    searched: (/** @type {string[]} */ queries, /** @type {number} */ more) =>
      `We searched for ${queries.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
    notSearched: 'We could not search for it, because no source answered.',
    partly: (/** @type {string} */ sources) => `There was no answer from ${sources}.`,
    /** Pages that were found and could not be read. */
    unread: (/** @type {number} */ n) => `${n === 1 ? 'One page' : `${n} pages`} from these searches could not be `
      + 'read, so an answer may stand where we could not look.',
  },

  evidence: {
    columns: ['No.', 'What it says', 'Word for word', 'Source', 'Kind and date'],
    asQuoted: '(as quoted)', inPart: '(the quotation covers this only in part)', noDate: 'no date',
    sameText: (/** @type {string} */ sites) => `Same text: ${sites}`,
    /** What a reader calls the classes of sources. */
    classes: /** @type {Record<SourceClass, string>} */ ({
      authority: 'official source', study: 'study', data: 'register or data set', maker: 'maker or operator',
      reference: 'reference work', press: 'news', community: 'comment or forum', shop: 'shop',
      unknown: 'unknown kind of site',
    }),
  },

  list: {
    /** When no source names a thing that was asked for. `thing`: what was looked for. */
    unnamed: (/** @type {string} */ thing) => `We found no source that names what was asked for: ${thing}. `
      + 'What follows is about things that we only looked at. It is not the list.',
    heading: (/** @type {number} */ n) => `The list: ${n} ${n === 1 ? 'entry' : 'entries'}`,
    name: 'Name', says: 'What the sources say', origins: 'Independent sources', gap: 'not found', yes: 'yes', no: 'no',
    more: 'The list holds what we found. There may be more.',
    found: (/** @type {number} */ n, /** @type {string} */ names) => `We found ${n}: ${names}.`,
    /** Things that were found and are not on the list. `names`: with their marks. */
    noneFits: (/** @type {string} */ names) =>
      `What we found does not fit the question, as far as we can tell: ${names}.`,
    unfit: (/** @type {number} */ n, /** @type {string} */ names) => `${n === 1 ? 'One more does' : `${n} more do`}`
      + ` not fit, as far as we can tell, and ${n === 1 ? 'is' : 'are'} not counted: ${names}.`,
    notCounted: (/** @type {number} */ n) =>
      `Not counted, because ${n === 1 ? 'it does' : 'they do'} not fit the question, as far as we can tell:`,
    /** `condition`: what the question demands, in its words. */
    old: (/** @type {string} */ condition, /** @type {string} */ date) =>
      `not “${condition}”, as far as we can tell: the last change we know of is from ${date}.`,
    ended: (/** @type {string} */ condition, /** @type {string} */ state) => `not “${condition}”: ${state}.`,
    /** What the own page of a thing says about its state. */
    states: {
      archived: 'its own page says that the code is archived, so nobody changes it any more',
      inactive: 'its makers call it inactive', withdrawn: 'its newest version was withdrawn',
      deprecated: 'its makers advise against using it any more (“deprecated”)',
    },
    /** The same in one word, behind the name. */
    endedShort: { archived: 'archived', inactive: 'inactive', withdrawn: 'withdrawn', deprecated: 'deprecated' },
    stillListed: (/** @type {string} */ names) => `On the list, but given up by its own makers: ${names}.`,
    limit: (/** @type {string} */ condition, /** @type {number} */ months) =>
      `We count as “${condition}” what changed in the last ${months} months.`,
    untold: (/** @type {string} */ condition, /** @type {string} */ names) =>
      `We could not find out whether these are “${condition}”: ${names}.`,
  },

  /** Behind a statement from an old page. `isPart`: only some of its sources are. */
  asOf: (/** @type {string} */ year, /** @type {boolean} */ isPart) => ` (${isPart ? 'partly ' : ''}as of ${year})`,

  /** The sources that are part of the program, as `sources.js` calls them. @type {Record<string, string>} */
  tools: { 'Your research base': 'your own collection' },
  /**
   * Why a source gave no answer, as `sources.js` says it. The time at which a pause ends is long past when somebody
   * reads this. @type {Array<[RegExp, (...parts: string[]) => string]>}
   */
  problems: [
    [/^could not be used: No search engine is set up\./, () => 'could not be used, because no search engine is set up'],
    [/^rests until .*, after \d+ failures in a row$/, () => 'not asked, because it had failed several times before'],
    [/^(?:rests until .*, after too many requests|got too many requests and rests until .*)$/,
      () => 'not asked any more, because it had got too many requests'],
    [/^rests until .*, because it may be asked only (\d+) times a day$/,
      (n) => `not asked any more, because it may be asked only ${n} times a day`],
    [/^could not be asked, because our question did not have the form that it needs$/,
      () => 'could not be asked, because our question did not have the form that it needs'],
  ],

  /** The last part, which tells how the run went. */
  made: {
    date: 'Date', searches: 'Searches', sources: 'Sources asked', problems: 'Sources with problems', pages: 'Pages',
    dropped: 'Statements left out', calls: 'Questions to the language model', who: 'Who wrote what', none: 'none',
    rounds: (/** @type {number} */ n, /** @type {number} */ rounds) =>
      `${n} in ${rounds} ${rounds === 1 ? 'round' : 'rounds'}`,
    results: (/** @type {number} */ n) => `${n} ${n === 1 ? 'result' : 'results'}`,
    skipped: (/** @type {number} */ n) =>
      `${n} ${n === 1 ? 'search was' : 'searches were'} left out there, because it allows only a few in a time`,
    built: (/** @type {string} */ names) => `The tools for these were built by AutoForge: ${names}`,
    read: (/** @type {number} */ n) => `${n} read`,
    copies: (/** @type {number} */ n) => `${n} ${n === 1 ? 'copy' : 'copies'} of the same text left out`,
    failed: (/** @type {number} */ n, /** @type {string} */ reasons) => `${n} could not be read: ${reasons}`,
    because: (/** @type {string[]} */ reasons) => `because ${reasons.join(' or because ')}`,
    used: (/** @type {number} */ n, /** @type {number} */ most) => `${n} of at most ${most}`,
    stages: { plan: 'for planning', read: 'for reading', check: 'for checking', write: 'for writing' },
    by: (/** @type {string} */ models) => `by ${models}`,
    whoSays: 'A language model chose the sentences in the pages and worded the statements. The program copied the '
      + 'quotations, links and dates from the pages itself, and compared numbers, dates and names with them. To be '
      + 'sure, read the quotation next to a statement.',
    /** Names that the model knew before anything was read, and what the search for them brought. */
    suggested: 'Names that the language model suggested',
    states: /** @type {Record<string, string>} */ ({
      used: 'its page was read', 'not fitting': 'its page says nothing that fits the question',
      'not read': 'found, but not read any more', 'nothing found': 'nothing was found',
      'not asked': 'no source could be asked',
    }),
  },

  /** Above everything, when the run itself had a problem. */
  notes: {
    webOff: 'Web access is turned off in the settings, so only your own research base was searched.',
    noModel: 'The language model gave no usable answer for any page, so this says nothing about the question itself. '
      + 'Start the research again, or choose another model in the settings.',
  },

  /**
   * Whole texts that other parts of the bot store in English: why a page could not be read, why a statement was left
   * out, what is wrong with a paper. What is missing here is shown as it was stored.
   * @type {Record<string, string>}
   */
  stored: {},
};

/** @typedef {typeof EN} Phrases */

/** @type {Record<string, Phrases>} */
export const LANGUAGES = { en: EN, de: DE };

/**
 * The languages in which the frame of a report is written: its headings, lists and tables. The terminal and the
 * measuring find the parts of a report by its headings (src/cli/report-text.js, src/research/measure/run-output.js), so
 * a language comes in here when these two know it. The phrases within the text follow the question in any case.
 */
const FRAMES = new Set(['en', 'de']);

/** @param {string | null} lang @returns {Phrases} English for a language without phrases of its own */
export const phrasesOf = (lang) => LANGUAGES[lang ?? ''] ?? EN;

/** @param {string | null} lang of the question @returns {Phrases} for headings, lists and tables */
export const frameOf = (lang) => phrasesOf(lang !== null && FRAMES.has(lang) ? lang : 'en');

/**
 * A heading in every language, for the programs that find the parts of a report by them.
 * @param {keyof Phrases['headings']} key
 */
export const headingsOf = (key) => Object.values(LANGUAGES).map(({ headings }) => headings[key]);

/** @param {Phrases} phrases @param {string} title of a source */
export const toolName = ({ tools }, title) => (Object.hasOwn(tools, title) ? tools[title] : title);

/** @param {Phrases} phrases @param {string} problem of a source, as it was stored */
export function problemText(phrases, problem) {
  for (const [pattern, say] of phrases.problems) {
    const found = pattern.exec(problem);
    if (found) return say(...found.slice(1));
  }
  return storedText(phrases, problem);
}

/** @param {Phrases} phrases @param {string} text that another part of the bot stored in English */
export const storedText = ({ stored }, text) => (Object.hasOwn(stored, text) ? stored[text] : text);
