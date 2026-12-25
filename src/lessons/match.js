// @ts-check
/**
 * Which lessons concern a build. Deterministic and without a model, so that a build can be repeated and a person can
 * see why a lesson was used.
 */
import { ValidationError } from '../core/errors.js';
import { LESSON_KINDS, LESSON_SEVERITIES, LESSON_TAGS } from './format.js';

/**
 * @typedef {import('./format.js').Lesson} Lesson
 * @typedef {{ lesson: Lesson, score: number, why: string[] }} LessonMatch
 * @typedef {{ text?: string, kind?: string, tags?: string[], limit?: number }} MatchOptions
 */

const TAG_POINTS = 10;
const TITLE_WORD_POINTS = 2;
const BODY_WORD_POINTS = 1;
/** Below TAG_POINTS: however long a text is, common words never outweigh a shared topic. */
const MAX_WORD_POINTS = 9;
/** Without a shared topic one common word is a coincidence: this many are needed, at least one of them in the title. */
const MIN_WORDS_WITHOUT_TAG = 3;
const DEFAULT_LIMIT = 8;
const MAX_WORDS_SHOWN = 6;

/**
 * Words and phrases that give a topic away. A plural is found too, and a space also stands for a hyphen.
 * @type {Record<string, string[]>}
 */
const KEYWORDS = {
  'customer-data': [
    'customer', 'client data', 'order', 'booking', 'reservation', 'appointment', 'lead', 'crm', 'contact detail',
    'personal data', 'user profile', 'patient', 'guest list', 'invoice', 'shop', 'store front', 'checkout',
  ],
  forms: ['form', 'contact us', 'questionnaire', 'survey', 'booking', 'checkout', 'input field', 'newsletter signup'],
  chat: ['chat', 'chatbot', 'chat bot', 'live chat', 'support widget', 'conversation', 'support inbox'],
  notifications: ['notification', 'notify', 'notifies', 'alert', 'reminder', 'remind', 'push message'],
  messaging: [
    'sms', 'text message', 'messaging', 'messenger', 'telegram', 'whatsapp', 'send message', 'send a message',
    'direct message',
  ],
  whatsapp: ['whatsapp', 'whats app'],
  email: ['email', 'e mail', 'smtp', 'newsletter', 'mailbox', 'mailing list'],
  'phone-numbers': ['phone number', 'telephone', 'mobile number', 'phone', 'sms', 'whatsapp', 'caller'],
  auth: [
    'auth', 'authentication', 'authorization', 'authorisation', 'sign in', 'signing in', 'log in', 'logging in',
    'login', 'sign up', 'password', 'passcode', 'oauth', 'two factor', '2fa', 'user account', 'access control',
  ],
  sessions: ['session', 'cookie', 'stay signed in', 'remember me', 'login', 'log in', 'sign in'],
  'rate-limits': [
    'rate limit', 'rate limiting', 'rate limiter', 'throttle', 'throttling', 'brute force', 'spam', 'abuse',
    'quota',
  ],
  privacy: [
    'privacy', 'gdpr', 'personal data', 'personal information', 'consent', 'anonymise', 'anonymize',
    'data protection',
  ],
  deletion: [
    'deletion', 'erase', 'erasure', 'delete my data', 'delete account', 'delete my account', 'delete customer',
    'delete', 'retention', 'right to be forgotten',
  ],
  exports: ['export', 'csv', 'spreadsheet', 'excel', 'xlsx', 'data download'],
  admin: ['admin', 'administrator', 'admin panel', 'back office', 'backoffice', 'staff area', 'moderator'],
  webhooks: ['webhook', 'web hook', 'callback url'],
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
    'schedule', 'scheduled', 'scheduler', 'scheduling', 'cron', 'every day', 'daily', 'hourly', 'weekly', 'nightly',
    'recurring',
  ],
  capabilities: ['capability', 'plugin', 'plug in', 'tool call', 'tool calling', 'mcp'],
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
  'test of time', 'in search of',
]);

const TAG_PATTERNS = LESSON_TAGS.map((tag) => ({ tag, pattern: phrasePattern(KEYWORDS[tag] ?? []) }));

/** Words that say nothing about what a piece of software does, in the singular. */
const COMMON_WORDS = new Set(
  `about above accept according across act actual add after again against all allow almost already also always
    among and another answer any anything app application are around ask automatically away back bad based because
    become been before behind being below best better between big both bring build built but call can cannot case
    cause change check choose clear click code come common complete contain content copy correct could create
    current data day default did different does doing done dont down during each easy either else enough even ever
    every everything exact example existing expect extra fail false far feature few field find first fix follow
    for found four from full further general get give given goe going good great had happen hard has have having
    held help her here him his hold how however include inside instead into isnt item its itself just keep kept
    kind know large last later least leave left less let like line list little long look lot made main make making
    many matter may mean might mode more most move much must name need never new next nice non none nor not note
    nothing now number off offer often old one only open other our out over own page part pas people per person
    place plain please point possible present problem project provide put question quick rather read real really
    reason receive record request require result return right rule run safe same say second see seem self separate
    server set several shall she short should show simple since single site small software some somebody someone
    something start state still stop store such support sure system take tell than that the their them then there
    these they thing think this those three through time together too tool total true try turn two type under
    until upon use used useful user using value version very via visible visit want was way web website well were
    what when where whether which while who whole whose why will with within without word work working would write
    written wrong yes yet you your`
    .split(/\s+/),
);

/**
 * The topics that a request, a specification or the description of a file is about.
 * @param {string} text English
 * @returns {string[]} in the order of LESSON_TAGS
 */
export function inferTags(text) {
  const cleaned = String(text ?? '').replace(FALSE_FRIENDS, ' . ');
  return TAG_PATTERNS.filter(({ pattern }) => cleaned.search(pattern) !== -1).map(({ tag }) => tag);
}

/**
 * @param {readonly Lesson[]} lessons
 * @param {MatchOptions} options `kind` is the kind of software that is built; without it (or with `any`) lessons of
 *   every kind are considered. `tags` are topics known from elsewhere, added to those found in `text`.
 * @returns {LessonMatch[]} best first
 */
export function matchLessons(lessons, { text = '', kind, tags = [], limit = DEFAULT_LIMIT }) {
  if (kind !== undefined && !LESSON_KINDS.includes(kind)) {
    // Every lesson for "web" would silently be left out of the build of an "app".
    throw new ValidationError(`Lessons know no software kind "${kind}". Use one of: ${LESSON_KINDS.join(', ')}.`);
  }
  const topics = new Set([...tags, ...inferTags(text)]);
  const words = meaningfulWords(text);

  /** @type {LessonMatch[]} */
  const matches = [];
  for (const lesson of lessons) {
    if (kind !== undefined && kind !== 'any' && !lesson.kinds.includes(kind) && !lesson.kinds.includes('any')) continue;
    const match = scoreLesson(lesson, topics, words);
    if (match) matches.push(match);
  }
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      LESSON_SEVERITIES.indexOf(a.lesson.severity) - LESSON_SEVERITIES.indexOf(b.lesson.severity) ||
      (a.lesson.id < b.lesson.id ? -1 : 1),
  );
  return matches.slice(0, Math.max(0, Math.trunc(limit) || 0));
}

/**
 * @param {Lesson} lesson
 * @param {Set<string>} topics
 * @param {Set<string>} words
 * @returns {LessonMatch | null} null when the lesson has nothing to do with the build
 */
function scoreLesson(lesson, topics, words) {
  const sharedTags = lesson.applies.filter((tag) => topics.has(tag));
  const titleWords = meaningfulWords(lesson.title);
  const bodyWords = meaningfulWords([lesson.mistake, ...lesson.rule].join(' '));
  const inTitle = [...titleWords].filter((word) => words.has(word));
  const inBody = [...bodyWords].filter((word) => words.has(word) && !titleWords.has(word));
  const sharedWords = [...inTitle, ...inBody];
  if (sharedTags.length === 0 && (inTitle.length === 0 || sharedWords.length < MIN_WORDS_WITHOUT_TAG)) return null;

  const wordPoints = inTitle.length * TITLE_WORD_POINTS + inBody.length * BODY_WORD_POINTS;
  const why = [];
  if (sharedTags.length > 0) why.push(`is about the same topics: ${sharedTags.join(', ')}`);
  if (sharedWords.length > 0) {
    const more = sharedWords.length - MAX_WORDS_SHOWN;
    why.push(
      `uses the same words: ${sharedWords.slice(0, MAX_WORDS_SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    );
  }
  return { lesson, score: sharedTags.length * TAG_POINTS + Math.min(MAX_WORD_POINTS, wordPoints), why };
}

/** @param {string} text @returns {Set<string>} in the singular, in the order of the text */
function meaningfulWords(text) {
  /** @type {Set<string>} */
  const words = new Set();
  for (const [word] of String(text ?? '').toLowerCase().replace(/['’]/g, '').matchAll(/[\p{L}\p{N}]+/gu)) {
    const base = singular(word);
    if (base.length < 3 || /^\p{N}+$/u.test(base)) continue;
    if (!COMMON_WORDS.has(base) && !COMMON_WORDS.has(word)) words.add(base);
  }
  return words;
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
