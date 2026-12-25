// @ts-check
/**
 * What a text is about: the topics (tags) it names, whether it describes pages that are only looked at, and the words
 * worth comparing. Word lists and patterns only, so that the same text always gives the same answer.
 */
import { LESSON_TAGS } from './format.js';
import { AMBIGUOUS, COMMON_WORDS, KEYWORDS } from './vocabulary.js';

const WORD = '[\\p{L}\\p{N}\'’-]+';
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
/** @param {string} source with ␣ for white space @returns {RegExp} */
const sentencePattern = (source) => new RegExp(START + source.replaceAll('␣', '\\s+') + END, 'giu');

/** Everyday phrases that contain a keyword but mean something else; removed before the keywords are looked up. */
const FALSE_FRIENDS = phrasePattern([
  'in order to', 'in order that', 'in order', 'order by', 'ordered by', 'sort order', 'alphabetical order',
  'chronological order', 'reverse order', 'order of', 'out of order', 'in the form of', 'form of', 'lead to', 'to lead',
  'test of time', 'in search of', 'search engine optimization', 'search engine optimisation', 'search engine friendly',
  // A device and a way to call somebody, not a number that is typed.
  'on a phone', 'on phones', 'on my phone', 'on the phone', 'on a mobile phone', 'by phone', 'phone and desktop',
]);

/** Searching the web is about web pages; the topic `search` is about a search function inside the software. */
const WEB_SEARCH = phrasePattern([
  'web search', 'internet search', 'online search', 'search the web', 'searches the web', 'searching the web',
  'search the internet', 'searches the internet', 'searching the internet', 'search online', 'searches online',
  'search engine',
]);

/** Phrases that do not count for one topic, though they contain a word of it. @type {Record<string, RegExp>} */
const EXCEPTIONS = {
  search: WEB_SEARCH,
  // The service that sends the events, not the payments of customers.
  'customer-data': phrasePattern(['payment service', 'payment provider', 'payment gateway']),
  // Typed into a form it is a contact detail; `SENTENCES` finds the software that sends something there.
  email: phrasePattern(['email address']),
  // Reading a table is no export.
  exports: sentencePattern(`(?:from|imports?|reads?|parses?|importing|reading|parsing)(?:␣${WORD}){0,2}␣(?:csv|xlsx|excel|spreadsheets?|pdf)`),
  // Who calls the software, not what it does.
  'model-output': phrasePattern([
    'ai agent can call', 'ai agent can use', 'ai agent calls', 'tool for ai agents', 'tool for an ai agent',
  ]),
};

/** Somebody takes a place or a date: "owners reserve a stay", but not "a nature reserve" or "a cook book". Who does it
 * and what they do are two signs, as in "a booking page for customers". */
const WHO = '(?:customers?|clients?|people|guests?|visitors?|users?|members?|owners?|parents?|patients?|players?'
  + '|families|neighbou?rs)';
const TAKES_A_PLACE = {
  who: sentencePattern(`${WHO}(?=␣(?:can␣)?(?:book|reserve)s?${END})`),
  what: sentencePattern(`(?<=${START}(?:to|can|${WHO})␣)(?:book|reserve)s?`),
};
const POSTS_TO_CHANNEL = sentencePattern('(?:post|send)(?:s|ing)?[^.!?\\n]{0,60}␣channels?');
/** The software writes to somebody by itself: "gets a receipt by e-mail", "e-mails me the differences". */
const MESSAGE_IS_SENT = [
  sentencePattern(`(?:send|get|receive|sending|getting|receiving)s?(?:␣${WORD}){0,6}␣(?:emails?(?!␣address)|sms|text␣messages?)`),
  sentencePattern('emails?␣(?:it|me|us|them|him|her|everyone|everybody)'),
];
/** Devices that report by themselves: whoever knows the address could do the same. */
const DEVICE_SENDS = sentencePattern(
  `(?:sensors?|devices?|machines?|meters?|stations?|trackers?)[^.!?:;\\n]{0,60}␣(?:send|post|push|upload|transmit)s?`
  + `(?:␣${WORD}){0,2}␣(?:readings?|measurements?|values?|data|temperatures?|events?|status)`,
);

/** Things a sentence can say about a topic that a list of words cannot. @type {Record<string, RegExp[]>} */
const SENTENCES = {
  // "clients log in", but not "an HTTP client"; "visitors who sign up", "people register with their name"
  'customer-data': [
    sentencePattern('(?<!(?:http|api|web)␣)clients'),
    sentencePattern('(?:visitors?|people|users?|anyone|everybody)[^.!?\\n]{0,40}␣(?:signs?[\\s-]?up|registers?|appl(?:y|ies))'),
    TAKES_A_PLACE.who,
  ],
  forms: [TAKES_A_PLACE.what],
  webhooks: [DEVICE_SENDS],
  // Reading what others publish, not the pages of the owner: "from three competitor websites"
  'web-content': [
    sentencePattern(`(?:fetch|collect|gather|read|get|pull|extract|copy|import|load|download)(?:e?s|ing|ed)?`
      + `(?:␣${WORD}){0,6}␣from␣(?!(?:the|our|my|this|your)␣)(?:${WORD}␣){0,4}web[\\s-]?(?:site|page)s?`),
    sentencePattern(`(?:watch|monitor)(?:e?s|ing)?␣(?!(?:the|our|my|this|your)␣)(?:${WORD}␣){0,3}web[\\s-]?(?:site|page)s?`),
  ],
  // "posts a daily report to a chat channel"
  messaging: [POSTS_TO_CHANNEL],
  notifications: [
    POSTS_TO_CHANNEL,
    ...MESSAGE_IS_SENT,
    // "get WhatsApp updates", but not "the tool updates the list"
    sentencePattern(`(?:get|receive|send|want)(?:s|ting|ing)?(?:␣${WORD}){0,3}␣updates`),
    // "we tell them when their table is free"
    sentencePattern(`(?:tells?|informs?)␣${WORD}(?:␣${WORD})?␣(?:when|as␣soon␣as)`),
  ],
  email: [sentencePattern(`(?:send|forward|confirm|mail|write|notif(?:y|ie))(?:s|ing)?[^.!?\\n]{0,40}␣email␣address(?:es)?`)],
  'rate-limits': [
    // "at most 8 places": what a person sets a limit to can be used up by one stranger
    sentencePattern('(?:at␣most|no␣more␣than|a␣maximum␣of|limited␣to|up␣to)␣[\\p{L}\\p{N}]+␣(?!characters|letters|words|minutes|seconds|hours|days)[\\p{L}]+'),
  ],
  admin: [
    sentencePattern('(?:owner|staff)␣(?:signs?␣in|logs?␣in|sees?|look␣up|manages?|approves?|decides?|can)'),
    sentencePattern('password[\\s-]protected␣(?:page|area)'),
  ],
  deletion: [
    // What is deleted has to be somebody's data or a file: an owner who can remove a sign-up is no such request.
    sentencePattern(`(?:delet|eras|remov)(?:e|es|ed|ing)(?:␣${WORD}){0,3}␣(?:data|accounts?|profiles?|records|history|files?|folders?|photos|duplicates)`),
    sentencePattern(`(?:data|accounts?|profiles?|records|files|photos)(?:␣${WORD}){0,3}␣(?:deleted|erased|removed)`),
    // "finds duplicate files and deletes them"
    sentencePattern('(?:data|accounts?|profiles?|records|files|folders|photos)[^.!?\\n]{0,60}'
      + '␣(?:delet|eras|remov)(?:es?|ing)␣(?:them|these|those)'),
    sentencePattern(`(?:deletion|erasure)␣of␣(?:${WORD}␣){0,2}(?:data|accounts?|records|files)`),
  ],
};

const SIGN_UP = phrasePattern(['sign up', 'signing up', 'signs up', 'signed up', 'register', 'registration']);
/** What people sign up for without getting an account. */
const NOT_AN_ACCOUNT = phrasePattern([
  'newsletter', 'mailing list', 'waiting list', 'waitlist', 'wait list', 'subscribe', 'subscriber', 'unsubscribe',
  'workshop', 'webinar', 'event', 'course', 'class', 'shift', 'volunteer', 'cash register',
]);
const ACCOUNT = phrasePattern(['account', 'membership', 'profile']);

const TAG_PATTERNS = LESSON_TAGS.map((tag) => {
  const unclear = AMBIGUOUS[tag];
  return {
    tag,
    pattern: phrasePattern(KEYWORDS[tag] ?? []),
    unclear: unclear ? phrasePattern(unclear.words) : null,
    signs: phrasePattern(unclear?.signs ?? []),
  };
});

/** "no forms", "without a login or e-mail": what the software shall not have is not what it is about. */
const NEGATED = (() => {
  const nouns = phraseSource([...new Set([
    ...Object.values(KEYWORDS).flat(), 'data', 'data is stored', 'database', 'account', 'input', 'file',
    'cookie', 'download', 'order', 'sign up form', 'contact form',
  ])]);
  const item = `(?:(?:a|an|any|the)\\s+)?(?:${nouns})`;
  return new RegExp(`${START}(?:no|without|neither|does\\s+not\\s+need|needs\\s+no)\\s+${item}`
    + `(?:(?:\\s*,\\s*${item})*\\s*,?\\s*(?:or|nor|and\\s+no|and\\s+without)\\s+${item})?${END}`, 'giu');
})();

/** Topics that a website has only when people type something into it, or when it shows what others wrote elsewhere. */
const INPUT_TOPICS = ['forms', 'chat', 'auth', 'admin', 'uploads', 'search', 'web-content', 'webhooks'];
/** What people do on pages that they type into. A word too many costs a build two places, one too few its protection. */
const INPUT_WORDS = phrasePattern([
  'add', 'adding', 'enter', 'entering', 'type', 'typing', 'type in', 'submit', 'submitting', 'input', 'edit', 'editing',
  'fill in', 'fill out', 'comment', 'vote', 'voting', 'rate', 'rating', 'review', 'note', 'save', 'manage', 'managing',
  'track', 'tracker', 'tracking', 'log', 'record', 'register', 'registration', 'create', 'book', 'rename', 'write',
  'choose', 'pick', 'organise', 'organize', 'todo', 'to do list', 'guestbook', 'wiki', 'forum', 'blog', 'leave', 'post',
  'report', 'paste', 'send', 'sign', 'answer', 'ask', 'apply', 'applies', 'upload', 'poll', 'petition',
  'calculator', 'reserve', 'order', 'buy', 'reply', 'message', 'share', 'invite', 'request', 'let', 'allow',
]);
/** People who do something: "a page where neighbours offer help". What they do is not known, so it may be typing. */
const PEOPLE_ACT = phrasePattern(['where', 'can', 'who', 'interactive']);
/** Software with pages, when nobody has said yet what kind it is; a program that reads pages of others is none. */
const WEBSITE = phrasePattern(['website', 'web site', 'web page', 'webpage', 'web app', 'web application', 'web shop', 'online shop', 'page', 'site', 'portal']);
/** Questions that somebody who builds software would ask. "What must a landlord do about a repair?" is none. */
const SOFTWARE = phrasePattern([
  'website', 'web site', 'web page', 'webpage', 'web app', 'web shop', 'online shop', 'app', 'software', 'program',
  'source code', 'api', 'http', 'database', 'chatbot', 'web form', 'contact form', 'sign up form', 'server', 'webhook',
  'login', 'dashboard', 'command line', 'cookie', 'javascript', 'node', 'html', 'llm', 'language model',
]);
/** The two ways to say that a page is only looked at. */
const NOTHING_TYPED = phrasePattern(['static', 'read only', 'no form', 'without form', 'no input', 'without input', 'without any input', 'display only']);
const ONLY_SHOWS = phrasePattern(['shows', 'showing', 'displays', 'displaying', 'presents', 'presenting', 'lists', 'with facts', 'page about', 'website about', 'site about']);

/** "E-mail" is one word however it is spelled. @param {unknown} text @returns {string} */
function normalise(text) {
  return String(text ?? '').replace(/(?<![\p{L}\p{N}])e[\s-]mail/giu, 'email');
}

/**
 * The topics that a text is about, with the words that say so. Two topics that one word gives away ("SMS" is about
 * messages and about phone numbers) are one sign, not two.
 * @param {string} text English
 * @param {{ technical?: boolean }} [options] `technical`: the text describes a part of a program, where "session" and
 *   "test" have their technical meaning
 * @returns {Map<string, Set<string>>} topic → words, in the order of LESSON_TAGS
 */
export function findTopics(text, { technical = false } = {}) {
  const cleaned = normalise(text).replace(FALSE_FRIENDS, ' . ').replace(NEGATED, ' . ');
  const sentences = cleaned.split(/[.!?;]+(?=\s|$)|\n+/);
  /** @type {Map<string, Set<string>>} */
  const topics = new Map();
  for (const { tag, pattern, unclear, signs } of TAG_PATTERNS) {
    /** @type {Set<string>} */
    const words = new Set();
    /** @param {string} part @param {RegExp} what */
    const collect = (part, what) => {
      for (const [word] of part.matchAll(what)) words.add(word.toLowerCase().replace(/[\s_-]+/g, '').replace(/s$/, ''));
    };
    const exception = EXCEPTIONS[tag];
    const without = (/** @type {string} */ part) => (exception ? part.replace(exception, ' . ') : part);
    collect(without(cleaned), pattern);
    if (unclear) {
      for (const sentence of sentences.map(without)) {
        if (!has(sentence, unclear)) continue;
        if (technical || hasSecondSign(sentence, unclear, signs)) collect(sentence, unclear);
      }
    }
    for (const sentence of SENTENCES[tag] ?? []) collect(cleaned, sentence);
    if (tag === 'web-content') collect(cleaned, WEB_SEARCH);
    if (tag === 'auth' && has(cleaned, SIGN_UP) && (has(cleaned, ACCOUNT) || !has(cleaned, NOT_AN_ACCOUNT))) {
      collect(cleaned, SIGN_UP);
    }
    if (words.size > 0) topics.set(tag, words);
  }
  return topics;
}

/**
 * A sign of the topic beside the unclear word, or two different unclear words of it ("the files in a folder").
 * @param {string} sentence @param {RegExp} unclear @param {RegExp} signs
 */
function hasSecondSign(sentence, unclear, signs) {
  if (has(sentence.replace(unclear, ' . '), signs)) return true;
  const [first, ...others] = [...sentence.matchAll(unclear)].map(([word]) => word.toLowerCase());
  // "test" and "tests" are the same word.
  return others.some((word) => !word.startsWith(first) && !first.startsWith(word));
}

/**
 * The topics that a request, a specification or the description of a file is about.
 * @param {string} text English
 * @param {{ technical?: boolean }} [options] see `findTopics`
 * @returns {string[]} in the order of LESSON_TAGS
 */
export function inferTags(text, options) {
  return [...findTopics(text, options).keys()];
}

/**
 * Whether the text clearly describes pages that people only look at: it says so ("static", "no forms") or says what
 * the page shows, and names nothing that people do there. In doubt it does not.
 * @param {string} text
 * @returns {boolean}
 */
export function isOnlyLookedAt(text) {
  const plain = normalise(text);
  const positive = plain.replace(FALSE_FRIENDS, ' . ').replace(NEGATED, ' . ');
  const topics = findTopics(text);
  if (INPUT_TOPICS.some((topic) => topics.has(topic)) || has(positive, INPUT_WORDS)) return false;
  return has(plain, NOTHING_TYPED) || (has(plain, ONLY_SHOWS) && !has(positive, PEOPLE_ACT));
}

/** Whether the text describes a website itself, for requests whose kind of software is not decided yet.
 * @param {string} text @returns {boolean} */
export function describesWebsite(text) {
  return has(normalise(text), WEBSITE) && !findTopics(text).has('web-content');
}

/** Whether a question is about building software, so that a lesson can help to answer it.
 * @param {string} text @returns {boolean} */
export function concernsSoftware(text) {
  return has(normalise(text), SOFTWARE);
}

/** @param {string} text @returns {Set<string>} in the singular, in the order of the text */
export function meaningfulWords(text) {
  /** @type {Set<string>} */
  const words = new Set();
  for (const [word] of normalise(text).toLowerCase().replace(/['’]/g, '').matchAll(/[\p{L}\p{N}]+/gu)) {
    const base = singular(word);
    if (base.length < 3 || /^\p{N}+$/u.test(base)) continue;
    if (!COMMON_WORDS.has(base) && !COMMON_WORDS.has(word)) words.add(base);
  }
  return words;
}

/** @param {string} text @param {RegExp} pattern `search` ignores the position a global pattern remembers */
function has(text, pattern) {
  return text.search(pattern) !== -1;
}

/** @param {string} word @returns {string} */
function singular(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(?:ss|sh|ch|x|z)es$/.test(word)) return word.slice(0, -2);
  return word.length > 3 && /[^su]s$/.test(word) ? word.slice(0, -1) : word;
}

/**
 * Whole words only: "order" is not in "border", and "chat" is not in "chateau".
 * @param {string[]} phrases lower-case
 * @returns {RegExp} global
 */
function phrasePattern(phrases) {
  // Without a phrase nothing may match; an empty group would match everywhere.
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases.length > 0 ? phraseSource(phrases) : '(?!)'})(?![\\p{L}\\p{N}])`, 'giu');
}

/** @param {string[]} phrases @returns {string} */
function phraseSource(phrases) {
  const alternatives = phrases.map((phrase) => {
    const flexible = phrase.replaceAll(' ', '[\\s_-]*');
    return phrase.endsWith('y') ? `${flexible.slice(0, -1)}(?:y|ys|ies)` : `${flexible}(?:s|es)?`;
  });
  // The longest phrase first, so that "in order to" is removed as a whole.
  return alternatives.sort((a, b) => b.length - a.length).join('|');
}
