// @ts-check
/**
 * What a text is about: the topics (tags) it names, whether it describes software that takes input from people, and
 * the words worth comparing. Word lists and patterns only, so that the same text always gives the same answer.
 */
import { LESSON_TAGS } from './format.js';

/**
 * Words and phrases that give a topic away. A plural is found too, and a space also stands for a hyphen.
 * @type {Record<string, string[]>}
 */
const KEYWORDS = {
  'customer-data': [
    'customer', 'client data', 'order', 'booking', 'reservation', 'appointment', 'lead', 'crm', 'contact detail',
    'personal data', 'user profile', 'patient', 'guest list', 'invoice', 'payment', 'shop', 'store front', 'checkout',
  ],
  forms: [
    'form', 'contact us', 'questionnaire', 'survey', 'booking', 'checkout', 'input field', 'sign up', 'subscribe',
    'opt in',
  ],
  chat: ['chat', 'chatbot', 'chat bot', 'live chat', 'support widget', 'conversation', 'support inbox'],
  notifications: [
    'notification', 'notify', 'notifies', 'alert', 'reminder', 'remind', 'push message', 'warning', 'warn',
    'status update', 'order update', 'delivery update', 'updates about', 'updates via',
  ],
  messaging: [
    'sms', 'text message', 'messaging', 'messenger', 'telegram', 'whatsapp', 'send message', 'send a message',
    'direct message', 'slack', 'discord', 'microsoft teams', 'subscribe', 'subscriber', 'unsubscribe', 'opt in',
    'opt out',
  ],
  whatsapp: ['whatsapp', 'whats app'],
  email: ['email', 'smtp', 'newsletter', 'mailbox', 'mailing list'],
  'phone-numbers': ['phone number', 'telephone', 'mobile number', 'phone', 'sms', 'whatsapp', 'caller'],
  auth: [
    'auth', 'authentication', 'authorization', 'authorisation', 'sign in', 'signing in', 'log in', 'logging in',
    'login', 'password', 'passcode', 'oauth', 'two factor', '2fa', 'user account', 'access control',
    'customer portal', 'client portal', 'member portal', 'member area',
  ],
  sessions: ['session', 'cookie', 'stay signed in', 'remember me', 'login', 'log in', 'sign in'],
  'rate-limits': [
    'rate limit', 'rate limiting', 'rate limiter', 'throttle', 'throttling', 'brute force', 'spam', 'abuse',
    'quota',
  ],
  privacy: [
    'privacy', 'gdpr', 'personal data', 'personal information', 'consent', 'anonymise', 'anonymize',
    'data protection', 'subscribe', 'subscriber', 'unsubscribe', 'opt in', 'opt out',
  ],
  deletion: [
    'deletion', 'erase', 'erasure', 'delete my data', 'delete account', 'delete my account', 'delete customer',
    'delete', 'retention', 'right to be forgotten',
  ],
  exports: ['export', 'csv', 'spreadsheet', 'excel', 'xlsx', 'data download', 'download', 'pdf', 'portal'],
  admin: ['admin', 'administrator', 'admin panel', 'back office', 'backoffice', 'staff area', 'moderator'],
  webhooks: [
    'webhook', 'web hook', 'callback url', 'payment service', 'payment provider', 'payment gateway', 'stripe', 'paypal',
  ],
  http: [
    'http', 'https', 'rest api', 'api endpoint', 'endpoint', 'web server', 'http server', 'reverse proxy', 'cors',
  ],
  files: ['file', 'folder', 'directory', 'directories', 'filesystem', 'file system'],
  secrets: ['secret', 'api key', 'access token', 'credential', 'private key', 'encryption key'],
  uploads: ['upload', 'uploading', 'uploaded', 'attachment', 'attach a file', 'file picker'],
  search: ['search', 'searching', 'searchable', 'full text', 'autocomplete'],
  ui: [
    'ui', 'user interface', 'dashboard', 'dark mode', 'responsive', 'accessibility', 'accessible', 'screen reader',
    'button', 'dialog', 'frontend', 'front end', 'css', 'stylesheet',
  ],
  testing: ['test', 'testing', 'unit test', 'test suite', 'test coverage', 'fixture'],
  verification: ['verification', 'verify', 'verifies', 'acceptance criteria', 'acceptance criterion', 'quality gate'],
  'model-output': [
    'ai', 'llm', 'language model', 'gpt', 'prompt', 'ai generated', 'model output', 'ai assistant', 'chatbot',
    'summarise', 'summarize',
  ],
  'model-routing': [
    'model routing', 'model router', 'fallback model', 'llm provider', 'model provider', 'token budget',
  ],
  scheduling: [
    'schedule', 'scheduled', 'scheduler', 'scheduling', 'cron', 'every day', 'every morning', 'every evening',
    'every night', 'every week', 'every hour', 'daily', 'hourly', 'weekly', 'nightly', 'recurring',
  ],
  capabilities: [
    'capability', 'plugin', 'plug in', 'tool call', 'tool calling', 'mcp', 'agent can call', 'agent can use',
    'agent calls', 'tool for agents', 'tool for an agent', 'tool for ai agents',
  ],
  workflows: ['workflow', 'automation', 'automate', 'automates', 'pipeline', 'approval step'],
  'web-content': [
    'scrape', 'scraping', 'scraper', 'crawl', 'crawler', 'crawling', 'web content', 'html parser', 'rss',
    'fetch page', 'markdown',
  ],
  dependencies: [
    'dependency', 'npm package', 'npm install', 'lockfile', 'lock file', 'package manager', 'third party package',
  ],
  deployment: [
    'deploy', 'deployed', 'deployment', 'docker', 'dockerfile', 'container', 'hosting', 'production server',
    'systemd', 'kubernetes',
  ],
  cli: ['cli', 'command line', 'terminal', 'command line tool', 'console tool', 'shell command'],
};

/** Everyday phrases that contain a keyword but mean something else; removed before the keywords are looked up. */
const FALSE_FRIENDS = phrasePattern([
  'in order to', 'in order that', 'in order', 'order by', 'ordered by', 'sort order', 'alphabetical order',
  'chronological order', 'reverse order', 'order of', 'out of order', 'in the form of', 'form of', 'lead to', 'to lead',
  'test of time', 'in search of', 'search engine optimization', 'search engine optimisation', 'search engine friendly',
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
};

/** Things a sentence can say about a topic that a list of words cannot. @type {Record<string, RegExp[]>} */
const SENTENCES = {
  // "posts a daily report to a chat channel"
  messaging: [/(?<![\p{L}\p{N}])(?:post|send)(?:s|ing)?(?![\p{L}\p{N}])[^.!?\n]{0,60}(?<![\p{L}\p{N}])channels?(?![\p{L}\p{N}])/iu],
  // "get WhatsApp updates", but not "the tool updates the list"
  notifications: [
    /(?<![\p{L}\p{N}])(?:get|receive|send|want)(?:s|ting|ing)?(?:\s+[\p{L}\p{N}-]+){0,3}\s+updates(?![\p{L}\p{N}])/iu,
  ],
};

const SIGN_UP = phrasePattern(['sign up', 'signing up', 'signs up', 'register', 'registration']);
/** What people sign up for without getting an account. */
const NOT_AN_ACCOUNT = phrasePattern([
  'newsletter', 'mailing list', 'waiting list', 'waitlist', 'wait list', 'subscribe', 'subscriber', 'unsubscribe',
  'workshop', 'webinar', 'event', 'course', 'class', 'shift', 'volunteer', 'cash register',
]);
const ACCOUNT = phrasePattern(['account', 'member', 'membership', 'profile']);

const TAG_PATTERNS = LESSON_TAGS.map((tag) => ({ tag, pattern: phrasePattern(KEYWORDS[tag] ?? []) }));

/** Topics that a website has only when people type something into it. */
const INPUT_TOPICS = ['customer-data', 'forms', 'chat', 'auth', 'admin', 'uploads', 'search'];
/** Verbs of pages that people type into, when no topic says so. */
const INPUT_WORDS = phrasePattern([
  'add', 'adding', 'enter', 'entering', 'type in', 'submit', 'submitting', 'input', 'edit', 'editing', 'fill in',
  'fill out', 'comment', 'vote', 'voting', 'rate', 'rating', 'review', 'note', 'save', 'manage', 'managing', 'track',
  'tracker', 'tracking', 'log', 'record', 'register', 'registration', 'create', 'book', 'rename', 'write', 'choose',
  'pick', 'organise', 'organize', 'todo', 'to do list', 'guestbook', 'wiki', 'forum', 'blog',
]);

/** Words that say nothing about what a piece of software does, in the singular. */
const COMMON_WORDS = new Set(
  `about above accept according across act actual add address after again against agent all allow almost already also
    always among and another answer any anything app application are around ask automatically away back bad based
    because become been before behind being below best better between big both bring build built but call can cannot
    case cause change check choose clear click client code come common complete contain content copy correct could
    create current customer data day default did different does doing done dont down during each easy either else enough
    even ever every everything exact example existing expect extra fail false far feature few field file find first fix
    follow for found four from full further general get give given goe going good great had happen hard has have having
    held help her here him his hold how however include inside instead into isnt item its itself just keep kept
    kind know large last later least leave left less let like line list little log long look lot made main make making
    many matter may mean might mode more most move much must name need never new next nice non none nor not note
    nothing now number off offer often old one only open other our out over own owner page part pas people per person
    place plain please point possible present problem project provide put question quick rather read real really
    reason receive record request require result return right rule run safe same say second see seem self separate
    server service set several shall she short should show simple since single site small software some somebody someone
    something start state still stop store such support sure system take taken tell than that the their them then there
    these they thing think this those three through time together too tool total true try turn two type under
    until upon use used useful user using value version very via visible visit want was way web website well were
    what when where whether which while who whole whose why will with within without word work working would write
    written wrong yes yet you your`
    .split(/\s+/),
);

/** "E-mail" is one word however it is spelled. @param {unknown} text @returns {string} */
function normalise(text) {
  return String(text ?? '').replace(/(?<![\p{L}\p{N}])e[\s-]mail/giu, 'email');
}

/**
 * The topics that a request, a specification or the description of a file is about.
 * @param {string} text English
 * @returns {string[]} in the order of LESSON_TAGS
 */
export function inferTags(text) {
  const cleaned = normalise(text).replace(FALSE_FRIENDS, ' . ');
  /** @param {string} tag @param {RegExp} pattern */
  const isAbout = (tag, pattern) => {
    const exception = EXCEPTIONS[tag];
    if (has(exception ? cleaned.replace(exception, ' . ') : cleaned, pattern)) return true;
    if (tag === 'web-content') return has(cleaned, WEB_SEARCH);
    if (tag === 'auth') return has(cleaned, SIGN_UP) && (has(cleaned, ACCOUNT) || !has(cleaned, NOT_AN_ACCOUNT));
    return (SENTENCES[tag] ?? []).some((sentence) => has(cleaned, sentence));
  };
  return TAG_PATTERNS.filter(({ tag, pattern }) => isAbout(tag, pattern)).map(({ tag }) => tag);
}

/**
 * Whether people type something into this software, as far as its description tells.
 * @param {string} text
 * @param {Iterable<string>} topics of the text, and those known from elsewhere
 * @returns {boolean}
 */
export function takesInput(text, topics) {
  const known = new Set(topics);
  return INPUT_TOPICS.some((topic) => known.has(topic)) || has(normalise(text), INPUT_WORDS);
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
 * @returns {RegExp}
 */
function phrasePattern(phrases) {
  const alternatives = phrases.map((phrase) => {
    const flexible = phrase.replaceAll(' ', '[\\s_-]*');
    return phrase.endsWith('y') ? `${flexible.slice(0, -1)}(?:y|ys|ies)` : `${flexible}(?:s|es)?`;
  });
  // The longest phrase first, so that "in order to" is removed as a whole.
  alternatives.sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}
