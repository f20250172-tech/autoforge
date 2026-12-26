// @ts-check
/**
 * Asking for a review so that it fits. One limit counts everything a request holds: files, rules of the stack,
 * specification and lessons. What does not fit into the first request is reviewed in parts, and when a model refuses a
 * request as too long, it is asked again without the lessons and then in smaller parts. Files that nobody has seen are
 * named, and when nobody has seen any, the build says that it was not reviewed.
 *
 * While one step of the work is built (`env.own`), the files of the step are shown and the others only named. Its tests
 * are under review like its code: whether a test would notice that its statement is untrue is a question for a reader.
 *
 * Cost: one request for most projects, never more than `MAX_REQUESTS` in a round (not counting one repeat of a malformed
 * answer).
 */
import { ForgeError, LlmContextError, LlmUnavailableError, errorMessage, rethrowIfControl } from '../core/errors.js';
import { PART_CHARS, REVIEW_CHARS } from './excerpt.js';
import { codeDigest, quotesRealCode } from './findings.js';
import { describeSuspicion } from './fitted.js';
import { findSuspicions, readProjectFile } from './generate.js';
import { knownLessonId, namesIn, reviewLessons } from './lessons.js';
import { listProjectFiles } from './projects.js';
import { reviewMessages, reviewSchema } from './prompts.js';
import { isFoundationFile } from './foundation.js';
import { isStatementTest, statementIds } from './steps/check-gate.js';

/**
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {{ path: string, content: string, isTest: boolean }} ReviewFile
 */

// A part holds a summary of the specification and the names of the other files instead of the rules.
export { PART_CHARS, REVIEW_CHARS };
export const MAX_REQUESTS = 10;

/**
 * @typedef {object} Review
 * @property {boolean} abstained nobody has reviewed anything
 * @property {string} reason why, when `abstained` or when a source file is among the `unseen`; '' otherwise
 * @property {ReviewIssue[]} issues
 * @property {Record<string, string>} digests of the files that the findings are about
 * @property {string[]} unseen files that were not part of any review
 * @property {import('./lessons.js').LessonName[]} given lessons that the reviewer has seen
 * @property {number} [retryAt] when a model that cannot be reached now may answer
 */

/**
 * @param {BuildEnv} env @param {VerifyResult} verify @param {number} round
 * @returns {Promise<Review>}
 */
export async function askReviewer(env, verify, round) {
  const lessons = env.lessons ?? [];
  const checklist = reviewLessons(env);
  const { own, step } = env;
  const hits = (await findSuspicions(env)).filter((hit) => !own || own.has(hit.file));
  const others = own ? (await listProjectFiles(env.projectDir)).filter((file) => !own.has(file) && !isFoundationFile(env, file)) : [];
  const spec = step ? { ...env.spec, features: [featureOf(step.feature)] } : env.spec;
  const checks = verify.checks
    .map((c) => `${c.name}: ${c.skipped ? `not run${c.reason ? ` (${c.reason})` : ''}` : c.ok ? 'passed' : 'FAILED'}${c.ok ? '' : `\n${c.output.slice(0, 600)}`}`)
    .join('\n');
  const files = env.plan.files.filter((f) => f.kind !== 'doc' && (!own || own.has(f.path))).flatMap((f) => {
    const content = readProjectFile(env.projectDir, f.path);
    return content === null ? [] : [{ path: f.path, content, isTest: f.kind === 'test' }];
  }).sort((a, b) => Number(a.isTest) - Number(b.isTest));

  /** @param {ReviewFile[]} group @param {{ isPart?: boolean, withLessons?: boolean }} how */
  const messagesFor = (group, { isPart = false, withLessons = false }) => withStepNotes(reviewMessages({
    spec, plan: env.plan, files: group, checks, stack: env.stack, lessons: withLessons ? checklist : '',
    suspicions: hits.filter((hit) => !isPart || group.some((f) => f.path === hit.file)).map(describeSuspicion),
    others: isPart ? env.plan.files.filter((f) => (!own || own.has(f.path)) && !group.some((shown) => shown.path === f.path)).map((f) => f.path) : undefined,
  }), step ? stepNotes(step.feature, group, others) : []);
  /** Room for files next to everything else. @param {number} limit @param {{ isPart?: boolean, withLessons?: boolean }} how */
  const roomIn = (limit, how) => limit - messagesFor([], how).reduce((sum, m) => sum + m.content.length, 0);

  /** @type {Review} */
  const review = { abstained: true, reason: 'there was no file to review', issues: [], digests: {}, unseen: [], given: [] };
  let requests = 0;
  /**
   * @param {ReviewFile[]} group @param {{ isPart?: boolean, withLessons?: boolean }} how
   * @returns {Promise<'done' | 'too long' | 'failed'>}
   */
  const ask = async (group, how) => {
    if (requests >= MAX_REQUESTS && !review.abstained) review.reason = `the limit of ${MAX_REQUESTS} requests for a review was reached`;
    if (requests >= MAX_REQUESTS || review.retryAt) return 'failed';
    requests++;
    try {
      const { value } = await env.llm.completeJson({
        role: 'review',
        messages: messagesFor(group, how),
        schema: reviewSchema(how.withLessons === true),
        schemaName: 'review',
        purpose: 'build.review',
        runId: env.runId,
        signal: env.signal,
        cacheSalt: `review#${round}${how.isPart ? `#${group.map((f) => f.path).join(',')}` : how.withLessons || checklist === '' ? '' : '#without-lessons'}`,
        maxRepairs: 1,
      });
      for (const { lesson: named, ...issue } of /** @type {{ issues: ReviewIssue[] }} */ (value).issues) {
        const file = issue.file.replace(/\\/g, '/').replace(/^\.\//, '');
        const lesson = how.withLessons ? knownLessonId(named, lessons) : undefined;
        review.issues.push({ ...issue, file, ...(lesson ? { lesson } : {}), confirmed: quotesRealCode(issue, group.find((f) => f.path === file)?.content) });
      }
      review.abstained = false;
      if (how.withLessons) review.given = namesIn(checklist, lessons);
      return 'done';
    } catch (err) {
      rethrowIfControl(err);
      if (!(err instanceof ForgeError)) throw err;
      if (err instanceof LlmContextError) {
        env.log('info', `the reviewer cannot take a request of this size (${group.length} file(s)): ${err.message}`);
        review.reason = 'no configured model takes a request of this size';
        return 'too long';
      }
      review.reason = err instanceof LlmUnavailableError ? `no reviewing model could be reached (${errorMessage(err)})` : `the reviewing model gave no usable answer (${errorMessage(err)})`;
      if (err instanceof LlmUnavailableError) review.retryAt = err.retryAt ?? undefined;
      env.log('warn', review.reason);
      return 'failed';
    }
  };
  /** Files that share a part, halved as long as the model finds it too long. @param {ReviewFile[]} group @returns {Promise<void>} */
  const askInParts = async (group) => {
    const outcome = await ask(group, { isPart: true });
    if (outcome === 'done') return;
    if (outcome === 'failed' || group.length === 1) {
      review.unseen.push(...group.map((f) => f.path));
      return;
    }
    const half = Math.ceil(group.length / 2);
    await askInParts(group.slice(0, half));
    await askInParts(group.slice(half));
  };

  if (files.length > 0) {
    const withLessons = checklist !== '';
    const { taken, rest } = take(files, roomIn(REVIEW_CHARS, { withLessons }));
    let outcome = taken.length === 0 ? 'too long' : await ask(taken, { withLessons });
    if (outcome === 'too long' && withLessons && taken.length > 0) outcome = await ask(taken, {});
    if (outcome === 'failed') review.unseen.push(...taken.map((f) => f.path));
    // Tests that did not fit are only the background of a review, so nothing is asked for them alone. In a step they are
    // reviewed themselves.
    const isBackground = (/** @type {ReviewFile} */ f) => f.isTest && !step;
    const open = [...(outcome === 'too long' ? taken : []), ...rest];
    review.unseen.push(...open.filter(isBackground).map((f) => f.path));
    let left = open.filter((f) => !isBackground(f));
    while (left.length > 0) {
      const part = take(left, roomIn(PART_CHARS, { isPart: true }));
      // A file that is too large for a part gets one of its own: the model may still take it.
      const [group, more] = part.taken.length > 0 ? [part.taken, part.rest] : [left.slice(0, 1), left.slice(1)];
      await askInParts(group);
      left = more;
    }
  }
  for (const { file } of review.issues) review.digests[file] = codeDigest(file, readProjectFile(env.projectDir, file));
  if (!review.abstained && !files.some((f) => (!f.isTest || step) && review.unseen.includes(f.path))) review.reason = '';
  return review;
}

/** More names than this say nothing to a reviewer. */
const MAX_OTHERS = 60;

/** The feature of a step as the specification has it, each statement with its id. @param {import('./steps/index.js').StepFeature} feature */
function featureOf(feature) {
  const { id, title, description, statements } = feature;
  return { id, title, description, acceptance: statementIds(feature).map((statement, i) => `${statement} ${statements[i]}`) };
}

/**
 * What a reviewer has to know when only one step is under review, and the question about its tests.
 * @param {import('./steps/index.js').StepFeature} feature @param {ReviewFile[]} group @param {string[]} others
 * @returns {string[]}
 */
function stepNotes(feature, group, others) {
  const tests = group.filter((file) => isStatementTest(file.path)).map((file) => file.path);
  return [
    `Under review is only the feature ${feature.id}, which was added to a finished project.${others.length > 0
      ? ` These files were there before and passed all checks. They are not shown, so do not report that something in them is missing or wrong: ${
        others.slice(0, MAX_OTHERS).join(', ')}${others.length > MAX_OTHERS ? ` and ${others.length - MAX_OTHERS} more` : ''}.` : ''}`,
    tests.length > 0
      ? `One question more, about ${tests.join(' and ')}: each test there stands for one statement, whose id is at the beginning of its name:\n${
        statementIds(feature).map((id, i) => `- ${id} ${feature.statements[i]}`).join('\n')}\nFor each of these tests: would it fail if its statement were untrue? `
        + 'Think of a program in which exactly this statement does not hold. If the test would still pass, that is an issue of severity "high" about the test '
        + 'file: quote the line with the name of the test, say in "detail" what could be broken without the test noticing, and in "suggestion" what it has to '
        + 'check besides. A test that checks its statement in another way than you would is no issue.'
      : '',
  ].filter(Boolean);
}

/** @param {import('../types.js').ChatMessage[]} messages @param {string[]} notes @returns {import('../types.js').ChatMessage[]} */
function withStepNotes(messages, notes) {
  if (notes.length === 0) return messages;
  const last = messages.length - 1;
  return messages.map((message, i) => (i === last ? { ...message, content: [message.content, ...notes].join('\n\n') } : message));
}

/** As many files as there is room for, in their order; one that is too large does not keep out those behind it. @param {ReviewFile[]} files @param {number} room */
function take(files, room) {
  /** @type {ReviewFile[]} */
  const taken = [];
  let left = room;
  for (const file of files) {
    const size = file.path.length + file.content.length + 12; // with the line that names it
    if (size > left) continue;
    left -= size;
    taken.push(file);
  }
  return { taken, rest: files.filter((file) => !taken.includes(file)) };
}
