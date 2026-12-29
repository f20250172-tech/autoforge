// @ts-check
/**
 * The life of a review finding. A finding that can block a project has an identity that survives review rounds, and it
 * ends in exactly one of four ways:
 *
 *  - `resolved`:  after a fix the reviewing model has seen the finding with the old and the new code, and says that the
 *                 defect is gone. A changed line or a renamed variable resolves nothing by itself.
 *  - `dismissed`: the model that should fix it holds that the finding is wrong, and so does an independent verdict.
 *  - `upheld`:    that verdict calls it a defect. It has to name an input that shows it; without one it is asked again,
 *                 and a second "defect" counts too. It blocks "verified".
 *  - `open`:      nobody has settled it. It blocks as well.
 *
 * Both questions show the place that matters: the whole file when there is room, or else the quoted and the changed lines
 * with their surroundings (`excerpt.js`). When these cannot be shown, nobody is asked and the finding stays open.
 *
 * Models only answer questions here; what follows from an answer is decided by this code. The rounds are in `review.js`.
 */
import { ForgeError, LlmContextError, LlmInvalidOutputError, LlmUnavailableError, rethrowIfControl } from '../core/errors.js';
import { sha256 } from '../core/util.js';
import { stripThink } from '../llm/text.js';
import { PART_CHARS, REVIEW_CHARS, changedLines, excerpt } from './excerpt.js';
import { codeOnly, scanText } from './js-text.js';
import {
  FINDING_IS_WRONG, LOOSE_VERDICT_SCHEMA, RESOLVED_SCHEMA, VERDICT_SCHEMA, findingVerdictMessages, resolvedMessages,
} from './prompts.js';

/**
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/** An honest project gets out after one verdict; a model that contests everything must not use up the day. */
export const MAX_VERDICTS_PER_FINDING = 2;
export const MAX_VERDICTS_PER_BUILD = 6;

/** Shorter quotes occur in every file and prove nothing. */
const MIN_QUOTE_CHARS = 8;

/** A serious finding about code that is really there. Others are remarks. @param {ReviewIssue} issue */
export function canBlock(issue) {
  return issue.severity === 'high' && issue.confirmed === true;
}

/** Whether a finding keeps the project from being verified. @param {ReviewIssue} issue */
export function isBlocking(issue) {
  return canBlock(issue) && issue.resolved !== true && issue.end !== 'resolved' && issue.end !== 'dismissed';
}

const flat = (/** @type {string} */ text) => text.replace(/\s+/g, '');

/**
 * The code that a finding quotes, without white space. Parts may be left out with "..."; each quote is a list of parts.
 * @param {ReviewIssue} issue @returns {string[][]} without quotes that are too short or too plain to prove anything
 */
function quotesOf(issue) {
  const inText = [...`${issue.title}\n${issue.detail}`.matchAll(/`([^`\n]{12,400})`/g)].map((m) => m[1]);
  return [issue.quote ?? '', ...inText]
    .map((quote) => quote.replace(/^\s*```\w*|```\s*$/g, '').split(/\.{3}|…/).map(flat).filter((part) => part !== ''))
    .filter((parts) => Math.max(0, ...parts.map((part) => part.length)) >= MIN_QUOTE_CHARS && /[^\w.-]/.test(parts.join(' ').trim()));
}

/**
 * Whether the reviewer talks about code that is really there. Weak models report defects of files they never saw.
 * @param {ReviewIssue} issue @param {string | undefined | null} content of the file as the reviewer saw it
 * @returns {boolean}
 */
export function quotesRealCode(issue, content) {
  if (typeof content !== 'string') return false;
  const code = flat(content);
  return quotesOf(issue).some((parts) => parts.every((part) => code.includes(part)));
}

/**
 * The lines of the code that a finding quotes, wherever it occurs in the file.
 * @param {ReviewIssue} issue @param {string} content
 * @returns {number[]} counted from 1; none when it is not there
 */
export function quotedLines(issue, content) {
  let code = '';
  /** @type {number[]} */
  const lineOf = [];
  for (const [i, line] of content.split('\n').entries()) {
    const text = flat(line);
    code += text;
    for (let n = 0; n < text.length; n++) lineOf.push(i + 1);
  }
  /** @type {Set<number>} */
  const lines = new Set();
  for (const parts of quotesOf(issue).filter((list) => list.every((part) => code.includes(part)))) {
    for (const part of parts) {
      for (let at = code.indexOf(part); at !== -1; at = code.indexOf(part, at + part.length)) {
        for (let n = lineOf[at]; n <= lineOf[at + part.length - 1]; n++) lines.add(n);
      }
    }
  }
  return [...lines];
}

/**
 * Digest of a file without layout and, in JavaScript, without comments: two versions that differ in nothing else have
 * the same one.
 * @param {string} file @param {string | null} text
 */
export function codeDigest(file, text) {
  if (text === null || !/\.(?:js|mjs|cjs)$/.test(file)) return sha256(text?.replace(/\s+/g, '') ?? '');
  const strings = scanText(text).filter((t) => t.type !== 'comment').map((t) => t.value);
  return sha256(JSON.stringify([codeOnly(text).replace(/\s+/g, ''), strings]));
}

/* ─────────────────────────── identity ─────────────────────────── */

/** From this share of common words on, two descriptions of the same file are about the same defect. */
const SAME_WORDS = 0.6;
/** The same quoted code needs less: a line can have two defects, but they are not described with the same words. */
const SAME_WORDS_SAME_CODE = 0.5;

/** @param {string} text @returns {Set<string>} word stems */
const wordsOf = (text) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((word) => word.slice(0, 6)));

/** @param {string} a @param {string} b @returns {number} 0 to 1, by the shorter one */
function commonWords(a, b) {
  const [first, second] = [wordsOf(a), wordsOf(b)];
  const smaller = Math.min(first.size, second.size);
  return smaller === 0 ? 0 : [...first].filter((word) => second.has(word)).length / smaller;
}

/** The shape of quoted code: a renamed variable does not make another defect of it. @param {string | undefined} quote */
function shapeOf(quote = '') {
  const texts = scanText(quote).filter((token) => token.type !== 'comment').map((token) => token.value);
  return JSON.stringify([codeOnly(quote).replace(/[A-Za-z_$][\w$]*/g, 'x').replace(/\s+/g, ''), ...texts]);
}

/** Whether two findings quote the same place: one may quote more of it than the other. @param {ReviewIssue} a @param {ReviewIssue} b */
function quoteSamePlace(a, b) {
  const [first, second] = [flat(a.quote ?? ''), flat(b.quote ?? '')];
  return first.includes(second) || second.includes(first) || shapeOf(a.quote) === shapeOf(b.quote);
}

/**
 * Whether two findings are the same defect told twice: the same file, and the same title, or a description in largely
 * the same words, or the same quoted code with a similar title. Two that quote different code that is really there are
 * never the same because of their title: weak reviewers use general ones ("Missing validation"). When in doubt they are
 * two. That is the harmless side: findings of one file are fixed and checked together, so a resolution closes both.
 * @param {ReviewIssue} a @param {ReviewIssue} b
 */
export function isSameFinding(a, b) {
  if (a.file !== b.file) return false;
  const plain = (/** @type {string} */ text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (plain(a.title) === plain(b.title)) return !(a.confirmed && b.confirmed && a.quote && b.quote) || quoteSamePlace(a, b);
  if (wordsOf(a.title).size > 1 && wordsOf(b.title).size > 1 && commonWords(a.title, b.title) >= SAME_WORDS
    && commonWords(a.detail, b.detail) >= SAME_WORDS) return true;
  return flat(a.quote ?? '').length >= MIN_QUOTE_CHARS && shapeOf(a.quote) === shapeOf(b.quote) && commonWords(`${a.title} ${a.detail}`, `${b.title} ${b.detail}`) >= SAME_WORDS_SAME_CODE;
}

/**
 * Add the findings of a review round to those that are known. One that was settled is open again when the reviewer
 * reports it again and quotes code that is in the file now; without such code it is only a remark. One that was dismissed
 * stays dismissed as long as the code it is about is the same. Findings of the same round are never put together: a
 * reviewer who lists two means two.
 * @param {ReviewIssue[]} known changed in place @param {ReviewIssue[]} found
 * @param {Record<string, string>} digests of the files as the reviewer saw them (`codeDigest`)
 * @param {boolean[]} [there] for each known finding, whether the code it quotes is still in the file; without it, yes
 */
export function addFindings(known, found, digests, there = []) {
  const earlier = known.map((issue, i) => ({ issue, now: there[i] === false ? { ...issue, confirmed: false } : issue }));
  for (const issue of found) {
    const at = earlier.findIndex(({ now }) => isSameFinding(now, issue));
    if (at === -1) {
      known.push({ ...issue, resolved: false, end: 'open' });
      continue;
    }
    const [{ issue: before }] = earlier.splice(at, 1);
    if (before.end === 'dismissed' && before.judgedCode === digests[issue.file]) continue;
    const wasSettled = before.end === 'resolved' || before.end === 'dismissed';
    if (wasSettled && !issue.confirmed) {
      known.push({ ...issue, resolved: false, end: 'open', why: 'it repeats a finding that was settled' });
      continue;
    }
    // The newest description counts, but a finding does not become harmless because it is told more mildly.
    const kept = canBlock(before) && !canBlock(issue)
      ? { severity: before.severity, ...(issue.confirmed ? {} : { confirmed: before.confirmed, quote: before.quote }) } : {};
    Object.assign(before, issue, kept, wasSettled ? { resolved: false, end: 'open', why: 'the reviewer reported it again' } : {});
  }
}

/* ─────────────────────────── objection ─────────────────────────── */

/**
 * Read an answer that says that findings are wrong instead of bringing a file.
 * @param {string} answer @param {number} count how many findings the model was shown
 * @returns {Array<{ number: number, claim: string }> | null} null when the answer is something else
 */
export function parseObjections(answer, count) {
  const lines = stripThink(answer).split(/\r?\n/).map((line) => line.replace(/^[\s`*#>-]+/, ''));
  /** @type {Array<{ number: number, claim: string }>} */
  const objections = [];
  for (const [i, line] of lines.entries()) {
    if (!line.startsWith(FINDING_IS_WRONG)) continue;
    const next = lines.findIndex((other, at) => at > i && other.startsWith(FINDING_IS_WRONG));
    const text = [line.slice(FINDING_IS_WRONG.length), ...lines.slice(i + 1, next === -1 ? undefined : next)].join(' ')
      .replace(/END_OF_FILE/g, '').replace(/\s+/g, ' ').replace(/^[\s:`*-]+/, '').trim();
    const numbered = /^(?:(?:finding|no\.?|#)\s*)?(\d{1,2})\s*[:.)-]\s*/i.exec(text);
    const claim = text.slice(numbered?.[0].length ?? 0).slice(0, 1_000);
    const number = numbered ? Number(numbered[1]) : 0;
    if (number >= 1 && number <= count) objections.push({ number, claim });
    else for (let n = 1; n <= count; n++) objections.push({ number: n, claim }); // without a number it means all of them
  }
  return objections.length > 0 ? objections.filter((o, i) => objections.findIndex((p) => p.number === o.number) === i) : null;
}

/* ─────────────────────────── the two questions ─────────────────────────── */

/**
 * Ask the reviewing model in a form that fits: the first one, or a short one when the model refuses that as too long.
 * @template T
 * @param {BuildEnv} env
 * @param {(limit: number) => import('../types.js').ChatMessage[] | null} messagesFor at most `limit` characters; null when
 *   the place in question does not fit into that
 * @param {Omit<Parameters<import('../types.js').LlmRouter['completeJson']>[0], 'role' | 'messages' | 'runId' | 'signal'>} request
 * @returns {Promise<T | null>} null when the place could not be shown, so that nobody was asked
 */
async function askShowing(env, messagesFor, request) {
  /** @type {unknown} */
  let refusal;
  for (const limit of [REVIEW_CHARS, PART_CHARS]) {
    const messages = messagesFor(limit);
    if (!messages) continue;
    try {
      const { value } = await env.llm.completeJson({ ...request, role: 'review', messages, runId: env.runId, signal: env.signal });
      return /** @type {T} */ (value);
    } catch (err) {
      if (!(err instanceof LlmContextError)) throw err;
      refusal = err;
    }
  }
  if (refusal) throw refusal;
  return null;
}

/** @param {import('../types.js').ChatMessage[]} messages */
const sizeOf = (messages) => messages.reduce((sum, message) => sum + message.content.length, 0);

/**
 * @typedef {object} FindingVerdict
 * @property {'upheld' | 'dismissed' | 'open'} end `open`: no usable answer, or none was allowed any more
 * @property {string} why
 * @property {number} calls verdicts that were asked for
 * @property {boolean} calledDefect an answer called it a defect, also when it named no example and nobody could be asked
 *   again
 */

/**
 * Ask an independent model whether a contested finding is a defect. An answer that calls it one without an input or a
 * sequence of steps that shows it is asked for once more. It never counts as "no defect".
 * @param {BuildEnv} env
 * @param {ReviewIssue} issue @param {string} source the file as it is
 * @param {{ claim: string, salt: string, allowed: number, tests?: Array<{ path: string, content: string }>, lines?: number[] }} dispute
 *   `allowed`: how many verdicts may still be asked for; `lines`: what it is about, when the finding quotes no code
 * @returns {Promise<FindingVerdict>}
 */
export async function judgeFinding(env, issue, source, { claim, salt, allowed, tests, lines = quotedLines(issue, source) }) {
  const limit = Math.min(allowed, MAX_VERDICTS_PER_FINDING - (issue.verdicts ?? 0));
  if (limit <= 0) return { end: 'open', why: 'the limit for independent verdicts was reached', calls: 0, calledDefect: false };
  let calledDefect = false;
  let schema = VERDICT_SCHEMA;
  for (let calls = 1; calls <= limit; calls++) {
    /** @param {number} size */
    const messagesFor = (size) => {
      const isShort = size < REVIEW_CHARS;
      const context = { spec: env.spec, stack: env.stack, issue, claim, tests: isShort ? [] : tests, insist: calledDefect, isShort };
      const shown = excerpt(source, lines, size - sizeOf(findingVerdictMessages({ ...context, source: '' })));
      return shown === null ? null : findingVerdictMessages({ ...context, source: shown });
    };
    try {
      const verdict = /** @type {{ defect: boolean, example?: string, reason: string } | null} */ (await askShowing(env, messagesFor, {
        schema, schemaName: 'verdict', purpose: 'build.verdict', cacheSalt: `verdict#${salt}#${(issue.verdicts ?? 0) + calls}`, maxRepairs: 1,
      }));
      if (!verdict) return { end: 'open', why: 'nobody was asked about it, because the code it is about could not be shown', calls: calls - 1, calledDefect };
      const { defect, example = '', reason } = verdict;
      if (defect && !namesInput(example) && !calledDefect) {
        calledDefect = true;
        if (calls < limit) continue;
        return { end: 'open', why: `an independent verdict calls it a defect without an example, and the limit for verdicts was reached: ${reason}`, calls, calledDefect };
      }
      env.log('info', `${issue.file}: the finding "${issue.title}" was ${defect ? 'confirmed' : 'dismissed'}: ${reason}`);
      if (!defect) return { end: 'dismissed', why: `judged wrong independently: ${reason}`, calls, calledDefect: false };
      const how = namesInput(example) ? `for example with ${example.trim()}` : 'twice, although without an example';
      return { end: 'upheld', why: `confirmed independently, ${how}: ${reason}`, calls, calledDefect: true };
    } catch (err) {
      if (err instanceof LlmInvalidOutputError && calls < limit) {
        // Perhaps nothing but the example was missing. Then the word "defect" must not be lost with the answer.
        schema = LOOSE_VERDICT_SCHEMA;
        continue;
      }
      passOn(env, err);
      env.log('warn', `${issue.file}: nobody could judge the finding "${issue.title}" (${err.message})`);
      return {
        end: 'open', calls, calledDefect,
        why: calledDefect ? 'an independent verdict calls it a defect without an example, and no second one could be had'
          : 'it was contested, but no independent verdict could be had',
      };
    }
  }
  return { end: 'open', why: 'the limit for independent verdicts was reached', calls: limit, calledDefect };
}

/** @param {string} example */
const namesInput = (example) => example.trim() !== '' && !/^(?:none|n\/?a|no(?:ne)? (?:example|input).*|unknown|null|-+)\.?$/i.test(example.trim());

/**
 * Show the reviewing model findings with the old and the new code, and ask which defects are gone. A finding whose code
 * cannot be shown is not asked about.
 * @param {BuildEnv} env
 * @param {{ file: string, issues: ReviewIssue[], before: string, after: string, salt: string }} change
 * @returns {Promise<Array<{ asked: boolean, resolved: boolean, reason: string }> | null>} in the order of `issues`; null
 *   without a usable answer
 */
export async function askWhetherResolved(env, { file, issues, before, after, salt }) {
  /** @type {ReviewIssue[]} */
  let shown = [];
  /** @param {number} size */
  const messagesFor = (size) => {
    const context = { spec: env.spec, stack: env.stack, file, isShort: size < REVIEW_CHARS };
    const roomWith = (/** @type {ReviewIssue[]} */ list) => size - sizeOf(resolvedMessages({ ...context, issues: list, before: '', after: '' }));
    shown = issues;
    if (before.length + after.length <= roomWith(shown)) return resolvedMessages({ ...context, issues: shown, before, after });
    shown = issues.filter((issue) => !canBlock(issue) || quotedLines(issue, before).length > 0);
    const changed = changedLines(before, after);
    const room = Math.floor(roomWith(shown) / 2);
    const [old, now] = [
      excerpt(before, [...changed.before, ...shown.flatMap((issue) => quotedLines(issue, before))], room),
      excerpt(after, [...changed.after, ...shown.flatMap((issue) => quotedLines(issue, after))], room),
    ];
    return shown.length === 0 || old === null || now === null ? null : resolvedMessages({ ...context, issues: shown, before: old, after: now });
  };
  try {
    const answer = /** @type {{ findings: Array<{ number: number, resolved: boolean, reason?: string }> } | null} */ (await askShowing(env, messagesFor, {
      schema: RESOLVED_SCHEMA, schemaName: 'resolution', purpose: 'build.review-check', cacheSalt: `review-check#${salt}`, maxRepairs: 1,
    }));
    return issues.map((issue) => {
      const number = shown.indexOf(issue) + 1;
      if (!answer || number === 0) return { asked: false, resolved: false, reason: 'the change is too large to show it to the reviewer, so nobody was asked whether the defect is gone' };
      const own = answer.findings.find((f) => f.number === number);
      return { asked: true, resolved: own?.resolved === true, reason: own?.reason?.trim() || 'the reviewer gave no answer for it' };
    });
  } catch (err) {
    passOn(env, err);
    env.log('warn', `${file}: nobody could say whether the fix resolves the findings (${err.message})`);
    return null;
  }
}

/** Thrown when the reviewing model may answer later and the caller is prepared to wait for it once. */
export class ReviewerAwayError extends Error {
  /** @param {number} retryAt epoch ms */
  constructor(retryAt) {
    super('the reviewing model cannot be reached now');
    this.name = 'ReviewerAwayError';
    this.retryAt = retryAt;
  }
}

/** @param {BuildEnv} env @param {unknown} err @returns {asserts err is ForgeError} */
function passOn(env, err) {
  rethrowIfControl(err);
  if (!(err instanceof ForgeError)) throw err;
  if (env.mayWait && err instanceof LlmUnavailableError && err.retryAt) throw new ReviewerAwayError(err.retryAt);
}

/** One line for the report. @param {ReviewIssue} issue @returns {string} */
export function endOfFinding(issue) {
  const why = issue.why ? `: ${issue.why.replace(/\s+/g, ' ').slice(0, 400)}` : '';
  if (issue.remark) return `remark only: ${issue.remark}`;
  // Without code that is really there nobody knows what was wrong, so nothing can be called fixed either.
  if (!issue.confirmed) {
    const what = 'remark only: the code it talks about was not found in that file';
    return issue.resolved ? `${what}; something was changed because of it` : issue.end === 'dismissed' ? `${what}; dismissed${why}` : what;
  }
  if (issue.end === 'resolved' || issue.resolved) return `resolved${why || ': the reviewer has compared the old and the new code'}`;
  if (issue.end === 'dismissed') return `dismissed${why}`;
  if (issue.end === 'upheld') return `upheld, not fixed${why}`;
  return `${issue.severity === 'low' ? 'noted' : 'open, not fixed'}${why}`;
}
