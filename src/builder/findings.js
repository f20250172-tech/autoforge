// @ts-check
/**
 * The life of a review finding. A finding that can block a project has an identity that survives review rounds, and it
 * ends in exactly one of four ways:
 *
 *  - `resolved`:  after a fix the reviewing model has seen the finding with the old and the new code, and says that the
 *                 defect is gone. A changed line or a renamed variable resolves nothing by itself.
 *  - `dismissed`: the model that should fix it holds that the finding is wrong, and an independent verdict could not
 *                 name an input for which the code goes wrong.
 *  - `upheld`:    that verdict named one. It blocks "verified".
 *  - `open`:      nobody has settled it. It blocks as well.
 *
 * Models only answer questions here; what follows from an answer is decided by this code. The rounds are in `review.js`.
 */
import { ForgeError, LlmUnavailableError, rethrowIfControl } from '../core/errors.js';
import { sha256 } from '../core/util.js';
import { stripThink } from '../llm/text.js';
import { codeOnly, scanText } from './js-text.js';
import { FINDING_IS_WRONG, RESOLVED_SCHEMA, VERDICT_SCHEMA, findingVerdictMessages, resolvedMessages } from './prompts.js';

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

/**
 * Whether the reviewer talks about code that is really there. Weak models report defects of files they never saw.
 * @param {ReviewIssue} issue @param {string | undefined} content of the file as the reviewer saw it
 * @returns {boolean}
 */
export function quotesRealCode(issue, content) {
  if (content === undefined) return false;
  const flat = (/** @type {string} */ text) => text.replace(/\s+/g, '');
  const code = flat(content);
  const inText = [...`${issue.title}\n${issue.detail}`.matchAll(/`([^`\n]{12,400})`/g)].map((m) => m[1]);
  return [issue.quote ?? '', ...inText].some((quote) => {
    // Parts may be left out with "..."; every part that is quoted has to be there.
    const parts = quote.replace(/^\s*```\w*|```\s*$/g, '').split(/\.{3}|…/).map(flat).filter((part) => part !== '');
    const longest = Math.max(0, ...parts.map((part) => part.length));
    return longest >= MIN_QUOTE_CHARS && /[^\w.-]/.test(parts.join(' ').trim()) && parts.every((part) => code.includes(part));
  });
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

/**
 * Whether two findings are the same defect told twice: the same file, and the same title, or a description in largely
 * the same words, or the same quoted code with a similar title. When in doubt they are two. That is the harmless side:
 * findings of one file are fixed and checked together, so a resolution closes both.
 * @param {ReviewIssue} a @param {ReviewIssue} b
 */
export function isSameFinding(a, b) {
  if (a.file !== b.file) return false;
  const plain = (/** @type {string} */ text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (plain(a.title) === plain(b.title)) return true;
  if (wordsOf(a.title).size > 1 && wordsOf(b.title).size > 1 && commonWords(a.title, b.title) >= SAME_WORDS
    && commonWords(a.detail, b.detail) >= SAME_WORDS) return true;
  return (a.quote ?? '').replace(/\s+/g, '').length >= MIN_QUOTE_CHARS && shapeOf(a.quote) === shapeOf(b.quote) && commonWords(`${a.title} ${a.detail}`, `${b.title} ${b.detail}`) >= SAME_WORDS_SAME_CODE;
}

/**
 * Add the findings of a review round to those that are known. One that was resolved is open again when the reviewer
 * reports it again. One that was dismissed stays dismissed as long as the code it is about is the same. Findings of the
 * same round are never put together: a reviewer who lists two means two.
 * @param {ReviewIssue[]} known changed in place @param {ReviewIssue[]} found
 * @param {Record<string, string>} digests of the files as the reviewer saw them (`codeDigest`)
 */
export function addFindings(known, found, digests) {
  const earlier = new Set(known);
  for (const issue of found) {
    const before = [...earlier].find((other) => isSameFinding(other, issue));
    if (!before) {
      known.push({ ...issue, resolved: false, end: 'open' });
      continue;
    }
    earlier.delete(before);
    if (before.end === 'dismissed' && before.judgedCode === digests[issue.file]) continue;
    const wasSettled = before.end === 'resolved' || before.end === 'dismissed';
    // The newest description counts, but a finding does not become harmless because it is told more mildly.
    const severity = canBlock(before) && !canBlock(issue) ? { severity: before.severity, confirmed: before.confirmed, quote: before.quote } : {};
    Object.assign(before, issue, severity, wasSettled ? { resolved: false, end: 'open', why: 'the reviewer reported it again' } : {});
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
 * @typedef {object} FindingVerdict
 * @property {'upheld' | 'dismissed' | 'open'} end `open`: no usable answer, or none was allowed any more
 * @property {string} why
 * @property {number} calls verdicts that were asked for
 */

/**
 * Ask an independent model whether a contested finding is a defect. It counts as one only with an input or a sequence
 * of steps that shows it.
 * @param {BuildEnv} env
 * @param {ReviewIssue} issue @param {string} source the file as it is
 * @param {{ claim: string, salt: string, allowed: number, tests?: Array<{ path: string, content: string }> }} dispute
 *   `allowed`: how many verdicts may still be asked for
 * @returns {Promise<FindingVerdict>}
 */
export async function judgeFinding(env, issue, source, { claim, salt, allowed, tests }) {
  const limit = Math.min(allowed, MAX_VERDICTS_PER_FINDING - (issue.verdicts ?? 0));
  if (limit <= 0) return { end: 'open', why: 'the limit for independent verdicts was reached', calls: 0 };
  let insist = false;
  for (let calls = 1; calls <= limit; calls++) {
    try {
      const { value } = await env.llm.completeJson({
        role: 'review',
        messages: findingVerdictMessages({ spec: env.spec, stack: env.stack, issue, source, claim, tests, insist }),
        schema: VERDICT_SCHEMA,
        schemaName: 'verdict',
        purpose: 'build.verdict',
        runId: env.runId,
        signal: env.signal,
        cacheSalt: `verdict#${salt}#${(issue.verdicts ?? 0) + calls}`,
        maxRepairs: 1,
      });
      const { defect, example = '', reason } = /** @type {{ defect: boolean, example?: string, reason: string }} */ (value);
      if (defect && !namesInput(example)) {
        insist = true;
        if (calls < limit) continue;
        return { end: 'dismissed', why: 'the independent verdict could not name an input that shows it', calls };
      }
      env.log('info', `${issue.file}: the finding "${issue.title}" was ${defect ? 'confirmed' : 'dismissed'}: ${reason}`);
      return defect
        ? { end: 'upheld', why: `confirmed independently, for example with ${example.trim()}: ${reason}`, calls }
        : { end: 'dismissed', why: `judged wrong independently: ${reason}`, calls };
    } catch (err) {
      passOn(env, err);
      env.log('warn', `${issue.file}: nobody could judge the finding "${issue.title}" (${err.message})`);
      return { end: 'open', why: 'it was contested, but no independent verdict could be had', calls };
    }
  }
  return { end: 'open', why: 'the limit for independent verdicts was reached', calls: limit };
}

/** @param {string} example */
const namesInput = (example) => example.trim() !== '' && !/^(?:none|n\/?a|no(?:ne)? (?:example|input).*|unknown|null|-+)\.?$/i.test(example.trim());

/**
 * Show the reviewing model findings with the old and the new code, and ask which defects are gone.
 * @param {BuildEnv} env
 * @param {{ file: string, issues: ReviewIssue[], before: string, after: string, salt: string }} change
 * @returns {Promise<Array<{ resolved: boolean, reason: string }> | null>} in the order of `issues`; null without a
 *   usable answer
 */
export async function askWhetherResolved(env, { file, issues, before, after, salt }) {
  try {
    const { value } = await env.llm.completeJson({
      role: 'review',
      messages: resolvedMessages({ spec: env.spec, stack: env.stack, file, issues, before, after }),
      schema: RESOLVED_SCHEMA,
      schemaName: 'resolution',
      purpose: 'build.review-check',
      runId: env.runId,
      signal: env.signal,
      cacheSalt: `review-check#${salt}`,
      maxRepairs: 1,
    });
    const { findings } = /** @type {{ findings: Array<{ number: number, resolved: boolean, reason?: string }> }} */ (value);
    return issues.map((_issue, i) => {
      const answer = findings.find((f) => f.number === i + 1);
      return { resolved: answer?.resolved === true, reason: answer?.reason?.trim() || 'the reviewer gave no answer for it' };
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
