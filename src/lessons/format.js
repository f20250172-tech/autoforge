// @ts-check
/**
 * The file format of a lesson: a short curated note about a mistake that was made before, one Markdown file each.
 *
 * Reading is tolerant about how a file was typed (line ends, blank lines, wrapped lines, brackets) and strict about
 * what it says, because every accepted lesson ends up in the prompts of later builds.
 */
import path from 'node:path';
import { ValidationError } from '../core/errors.js';
import { isPlainObject } from '../core/util.js';
import { invisibleCharacters, showInvisible } from './characters.js';

/**
 * @typedef {'high' | 'medium' | 'low'} LessonSeverity
 * @typedef {{
 *   id: string, title: string, applies: string[], kinds: string[], severity: LessonSeverity, source: string,
 *   mistake: string, rule: string[], counterCase: string, check: string[],
 * }} Lesson
 * @typedef {{ path: string, message: string }} Problem
 */

/** What a lesson can be about. */
export const LESSON_TAGS = Object.freeze([
  'customer-data', 'orders', 'forms', 'chat', 'notifications', 'messaging', 'whatsapp', 'email', 'phone-numbers',
  'auth', 'sessions', 'rate-limits', 'privacy', 'deletion', 'exports', 'admin', 'webhooks', 'http', 'files', 'secrets',
  'uploads', 'search', 'ui', 'testing', 'verification', 'model-output', 'model-routing', 'scheduling', 'capabilities',
  'workflows', 'web-content', 'dependencies', 'deployment', 'cli',
]);

/** The kinds of software a lesson is for; `any` is for lessons about how software is built and checked. */
export const LESSON_KINDS = Object.freeze(['web', 'cli', 'capability', 'workflow', 'any']);

/** Most severe first. */
export const LESSON_SEVERITIES = Object.freeze(['high', 'medium', 'low']);

/** Lengths are in characters. `totalChars` counts the whole file as `renderLesson` writes it. */
export const LESSON_LIMITS = Object.freeze({
  idChars: 60,
  titleChars: 120,
  tags: 6,
  bullets: 6,
  bulletChars: 240,
  counterCaseChars: 500,
  totalChars: 1900,
});

const FRONT_MATTER_KEYS = ['id', 'title', 'applies', 'kinds', 'severity', 'source'];

/** Heading → field, in the order they are written. */
const SECTIONS = /** @type {const} */ ([
  ['Mistake', 'mistake'],
  ['Rule', 'rule'],
  ['Counter-case', 'counterCase'],
  ['Check', 'check'],
]);

/** How a field is called in messages: the way the author sees it in the file. @type {Record<string, string>} */
const LABELS = Object.fromEntries(SECTIONS.map(([heading, field]) => [field, `## ${heading}`]));

const FIELDS = [...FRONT_MATTER_KEYS, ...SECTIONS.map(([, field]) => field)];

/**
 * @param {string} markdown
 * @param {{ file?: string }} [options] `file` is named in errors, and its name must be the id of the lesson
 * @returns {Lesson}
 * @throws {ValidationError} naming the file and every problem
 */
export function parseLesson(markdown, { file } = {}) {
  /** @type {Problem[]} */
  const problems = [];
  if (typeof markdown !== 'string') throw invalid(file, [{ path: 'file', message: 'must be text' }]);
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimStart().split('\n');

  /** @type {Record<string, unknown>} */
  const lesson = {};
  let body = 0;
  if (lines[0].trimEnd() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
    if (end === -1) throw invalid(file, [{ path: 'front matter', message: 'has no closing "---" line' }]);
    readFrontMatter(lines.slice(1, end), lesson, problems);
    body = end + 1;
  } else {
    problems.push({ path: 'front matter', message: 'is missing: the file must start with a "---" line' });
  }
  readSections(lines.slice(body), lesson, problems);

  // A field with a problem of its own is not reported a second time.
  const reported = new Set(problems.map((problem) => problem.path));
  for (const problem of findProblems(lesson)) {
    const isFrontMatter = FRONT_MATTER_KEYS.includes(problem.path);
    if (reported.has(problem.path) || (isFrontMatter && reported.has('front matter'))) continue;
    problems.push(problem);
  }
  if (file !== undefined && typeof lesson.id === 'string') {
    const name = path.basename(file).replace(/\.md$/i, '');
    if (name !== lesson.id) {
      problems.push({ path: 'id', message: `is "${lesson.id}", but the file is named "${name}"` });
    }
  }
  if (problems.length > 0) throw invalid(file, problems);
  return /** @type {Lesson} */ (/** @type {unknown} */ (lesson));
}

/**
 * The file for a lesson. `parseLesson` reads it back to an equal lesson; only white space inside texts is normalised
 * (line breaks within a paragraph or a bullet become spaces).
 * @param {Lesson} lesson
 * @returns {string}
 * @throws {ValidationError} when the lesson is not valid
 */
export function renderLesson(lesson) {
  const problems = findProblems(lesson);
  if (problems.length > 0) throw invalid(undefined, problems);
  return write(lesson);
}

/**
 * @param {unknown} value
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateLesson(value) {
  const errors = findProblems(value).map(describe);
  return { ok: errors.length === 0, errors };
}

/** @param {Lesson} lesson valid @returns {string} */
function write(lesson) {
  const bullets = (/** @type {string[]} */ items) => items.map((item) => `- ${oneLine(item)}`).join('\n');
  return `---
id: ${lesson.id}
title: ${scalar(lesson.title)}
applies: [${lesson.applies.join(', ')}]
kinds: [${lesson.kinds.join(', ')}]
severity: ${lesson.severity}
source: ${scalar(lesson.source)}
---
## Mistake
${prose(lesson.mistake)}

## Rule
${bullets(lesson.rule)}

## Counter-case
${prose(lesson.counterCase)}

## Check
${bullets(lesson.check)}
`;
}

/** @param {string[]} lines @param {Record<string, unknown>} lesson @param {Problem[]} problems */
function readFrontMatter(lines, lesson, problems) {
  for (const line of lines) {
    if (line.trim() === '') continue;
    const match = /^\s*([A-Za-z][\w-]*)\s*:(.*)$/.exec(line);
    if (!match) {
      problems.push({ path: 'front matter', message: `has a line that is not "key: value": ${quote(line.trim())}` });
      continue;
    }
    const [, key, raw] = match;
    if (!FRONT_MATTER_KEYS.includes(key)) {
      problems.push({ path: key, message: `is not a known key; use ${FRONT_MATTER_KEYS.join(', ')}` });
    } else if (Object.hasOwn(lesson, key)) {
      problems.push({ path: key, message: 'is given twice' });
    } else {
      lesson[key] = key === 'applies' || key === 'kinds' ? readList(raw) : unquote(oneLine(raw));
    }
  }
}

/** @param {string[]} lines @param {Record<string, unknown>} lesson @param {Problem[]} problems */
function readSections(lines, lesson, problems) {
  /** @type {Map<string, string[]>} */
  const sections = new Map();
  /** @type {string[] | undefined} */
  let current;
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) {
      const heading = oneLine(line).toLowerCase();
      const known = SECTIONS.find(([name]) => heading === `## ${name}`.toLowerCase());
      current = [];
      if (!known) {
        problems.push({ path: quote(line.trim()), message: `is not a section of a lesson; use ${sectionNames()}` });
      } else if (sections.has(known[1])) {
        problems.push({ path: LABELS[known[1]], message: 'is there twice' });
      } else {
        sections.set(known[1], current);
      }
    } else if (current) {
      current.push(line);
    } else if (line.trim() !== '') {
      problems.push({ path: 'text', message: `stands before the first section: ${quote(line.trim())}` });
      current = []; // one report is enough
    }
  }
  for (const [field, content] of sections) {
    lesson[field] =
      field === 'rule' || field === 'check'
        ? readBullets(content, LABELS[field], problems)
        : prose(content.join('\n'));
  }
}

/** @param {string[]} lines @param {string} label @param {Problem[]} problems @returns {string[]} */
function readBullets(lines, label, problems) {
  /** @type {string[]} */
  const items = [];
  let afterBlank = false;
  for (const line of lines) {
    const bullet = /^\s*[-*](?:\s+(.*))?$/.exec(line);
    if (bullet) {
      items.push(oneLine(bullet[1] ?? ''));
    } else if (line.trim() !== '') {
      // A wrapped bullet goes on in the next line; after a blank line only an indented one still belongs to it.
      if (items.length > 0 && (!afterBlank || /^\s/.test(line))) items.push(oneLine(`${items.pop()} ${line}`));
      else problems.push({ path: label, message: `has a line that is not a "- " bullet: ${quote(line.trim())}` });
    }
    afterBlank = line.trim() === '';
  }
  return items;
}

/** @param {string} raw `[a, b]` or `a, b` @returns {string[]} */
function readList(raw) {
  const inner = raw.trim().replace(/^\[(.*)\]$/, '$1');
  if (inner.trim() === '') return [];
  return inner.split(',').map((item) => unquote(item.trim()));
}

/**
 * Every rule of the format, for values from files, from people and from models alike.
 * @param {unknown} value
 * @returns {Problem[]}
 */
function findProblems(value) {
  if (!isPlainObject(value)) return [{ path: 'lesson', message: 'must be an object' }];
  /** @type {Problem[]} */
  const problems = [];
  const report = (/** @type {string} */ field, /** @type {string} */ message) => {
    problems.push({ path: LABELS[field] ?? field, message });
  };
  for (const key of Object.keys(value)) {
    if (!FIELDS.includes(key)) report(showInvisible(key), 'is not a field of a lesson');
  }

  /** @param {string} field @param {string} content @param {string} [where] @param {boolean} [isLine] */
  const visible = (field, content, where = '', isLine = false) => {
    const found = invisibleCharacters(content, { oneLine: isLine });
    if (found.length === 0) return;
    const more = found.length > 3 ? ` and ${found.length - 3} more` : '';
    report(field, `${where}contains characters that nobody can see: ${found.slice(0, 3).join(', ')}${more}. Remove them`);
  };
  /** @param {string} field @param {number} [max] @returns {string | undefined} the text, when there is one */
  const text = (field, max) => {
    const content = value[field];
    if (content === undefined) return void report(field, 'is missing');
    if (typeof content !== 'string') return void report(field, 'must be text');
    visible(field, content, '', FRONT_MATTER_KEYS.includes(field));
    const length = prose(content).length;
    if (length === 0) return void report(field, 'is empty');
    if (max !== undefined && length > max) report(field, `has ${length} characters; at most ${max} are allowed`);
    return content;
  };
  /** @param {string} field @param {number} max @param {string} noun @returns {string[]} */
  const list = (field, max, noun) => {
    const items = value[field];
    if (items === undefined) return report(field, 'is missing'), [];
    if (!Array.isArray(items) || items.some((item) => typeof item !== 'string')) {
      return report(field, 'must be a list of texts'), [];
    }
    if (items.length === 0) report(field, `needs at least one ${noun}`);
    if (items.length > max) report(field, `has ${items.length} ${noun}s; at most ${max} are allowed`);
    return items;
  };
  /** @param {string} field @param {number} max @param {readonly string[]} allowed */
  const words = (field, max, allowed) => {
    const items = list(field, max, 'entry').map(String);
    for (const item of new Set(items)) {
      if (allowed.includes(item)) continue;
      report(field, `has the unknown entry ${quote(item)}; use only ${allowed.join(', ')}`);
    }
    if (new Set(items).size < items.length) report(field, 'names the same entry twice');
  };
  /** @param {string} field */
  const bullets = (field) => {
    const items = list(field, LESSON_LIMITS.bullets, 'bullet');
    items.forEach((item, index) => {
      visible(field, item, `bullet ${index + 1} `);
      const { length } = oneLine(item);
      if (length === 0) report(field, `bullet ${index + 1} is empty`);
      if (length > LESSON_LIMITS.bulletChars) {
        report(field, `bullet ${index + 1} has ${length} characters; at most ${LESSON_LIMITS.bulletChars} are allowed`);
      }
    });
    return items;
  };

  const id = text('id', LESSON_LIMITS.idChars);
  if (id !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
    report('id', `is ${quote(id)}; use lower-case words joined by hyphens`);
  }
  text('title', LESSON_LIMITS.titleChars);
  words('applies', LESSON_LIMITS.tags, LESSON_TAGS);
  words('kinds', LESSON_KINDS.length, LESSON_KINDS);
  const severity = text('severity');
  if (severity !== undefined && !LESSON_SEVERITIES.includes(severity)) {
    report('severity', `is ${quote(severity)}; use ${LESSON_SEVERITIES.join(', ')}`);
  }
  text('source');
  const mistake = text('mistake');
  bullets('rule');
  const counterCase = text('counterCase', LESSON_LIMITS.counterCaseChars);
  bullets('check').forEach((item, index) => {
    if (oneLine(item) !== '' && !/^given\b.*\bwhen\b.*\bthen\b/i.test(oneLine(item))) {
      report('check', `bullet ${index + 1} must have the form "Given ..., when ..., then ..."`);
    }
  });
  for (const [field, content] of [['mistake', mistake], ['counterCase', counterCase]]) {
    // Written to a file, such a paragraph would start a new section.
    if (field && content && /^#{1,6}\s/m.test(prose(content))) report(field, 'must not contain a heading');
  }

  if (problems.length === 0) {
    const total = write(/** @type {Lesson} */ (/** @type {unknown} */ (value))).length;
    if (total > LESSON_LIMITS.totalChars) {
      problems.push({
        path: 'lesson',
        message: `has ${total} characters in total; at most ${LESSON_LIMITS.totalChars} are allowed`,
      });
    }
  }
  return problems;
}

/** @param {string | undefined} file @param {Problem[]} problems @returns {ValidationError} */
function invalid(file, problems) {
  const what = file === undefined ? 'The lesson is not valid' : `The lesson ${file} is not valid`;
  const details = file === undefined ? {} : { file };
  return new ValidationError(`${what}: ${problems.map(describe).join('; ')}.`, problems, details);
}

/** @param {Problem} problem @returns {string} */
function describe({ path: where, message }) {
  return `${where} ${message}`;
}

/** @returns {string} */
function sectionNames() {
  return SECTIONS.map(([heading]) => `"## ${heading}"`).join(', ');
}

/** @param {string} text @returns {string} shortened: messages are shown in one line */
function quote(text) {
  return showInvisible(JSON.stringify(text.length > 60 ? `${text.slice(0, 57)}...` : text));
}

/** @param {string} text @returns {string} */
function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** Paragraphs separated by one blank line, each in one line. @param {string} text @returns {string} */
function prose(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map(oneLine)
    .filter((paragraph) => paragraph !== '')
    .join('\n\n');
}

/**
 * A front matter value; quoted only where `unquote` would otherwise change it.
 * @param {string} text
 * @returns {string}
 */
function scalar(text) {
  const value = oneLine(text);
  return unquote(value) === value ? value : JSON.stringify(value);
}

/**
 * Authors who know YAML quote values that contain a colon.
 * @param {string} value
 * @returns {string}
 */
function unquote(value) {
  if (/^'(?:[^']|'')*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  if (!/^".*"$/.test(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === 'string' ? parsed : value;
  } catch {
    return value; // e.g. `"Yes" and "no"`: quotes that belong to the text
  }
}
