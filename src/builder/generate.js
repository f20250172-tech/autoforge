// @ts-check
/**
 * File generation with gates: one model call per file, parsed tolerantly and verified strictly.
 * A file is accepted only when it parses, passes the syntax check, the import audit, the placeholder scan and —
 * for modules — loads in a child process and exports what the plan promised. Rules of thumb, and code that looks fitted
 * to a test, cost one more request and never a file. Files of a tested foundation are never written here, whoever asks
 * for it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../core/fsx.js';
import { sha256 } from '../core/util.js';
import {
  END_SENTINEL, TEST_DISPUTE, cutToLastCompleteLine, exportSurface, parseDispute, parseSingleFile, stitchContinuation,
} from '../agent/protocol.js';
import { parseObjections } from './findings.js';
import { describeFitted, findSpecialCases } from './fitted.js';
import { isFoundationFile } from './foundation.js';
import { auditSource, checkSyntax, fileAdvice, importSmoke } from './gates.js';
import { listProjectFiles } from './projects.js';
import { changedFileProblems } from './steps/changed.js';
import { statementGate } from './steps/check-gate.js';

/**
 * @typedef {import('../types.js').LlmRouter} LlmRouter
 * @typedef {import('../types.js').ChatMessage} ChatMessage
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('../types.js').Plan} Plan
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('./stacks.js').Stack} Stack
 */

/**
 * Everything a generation call needs to know about the project being built.
 * @typedef {object} BuildEnv
 * @property {LlmRouter} llm
 * @property {string} runId
 * @property {AbortSignal} signal
 * @property {string} projectDir
 * @property {Spec} spec
 * @property {Plan} plan
 * @property {Stack} stack
 * @property {Set<string>} known project-relative paths that exist or are planned
 * @property {(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void} log
 * @property {string[]} [secrets] credentials that the person wrote into the request
 * @property {string[]} [doubtful] values in the request that look generated, without being called a credential
 * @property {import('./foundation.js').Foundation} [foundation] files of a starter, which no model may change
 * @property {Record<string, string>} [originals] their contents, to put them back when a test has changed them
 * @property {import('../lessons/match.js').LessonMatch[]} [lessons] lessons from earlier projects for this build
 * @property {import('./learn.js').Incident[]} [incidents] set by the steps that write files (`noteIncidents`)
 * @property {import('./lessons.js').LessonName[]} [given] set there as well: the lessons that were put into a prompt
 * @property {Record<string, string>} [cleared] special cases that an independent model holds to be honest, with its
 *   reason (`fitted-opinion.js`)
 * @property {Record<string, string>} [unjudged] special cases that no model could judge, with the reason. They block
 *   nothing, but the project does not count as reviewed
 * @property {import('./fitted-opinion.js').OpinionMemory} [opinions] what was asked about special cases so far
 * @property {import('./tests-notice.js').NoticeMemory} [notice] what `tests-notice` has measured in this process
 * @property {string | null} [browser] the program in which the tests open pages, as the builder itself found it
 *   (`browser.js`); null: it looked and found none; absent: nobody looked, or the project has no such tests
 * @property {Set<string>} [own] paths that the running step wrote or changed; absent when the whole project is built
 * @property {import('./steps/attempt.js').StepContext} [step] set for everything that runs while one step is built
 * @property {Wrote[]} [wrote] set by the steps that write files (`noteIncidents`), in a step only
 * @property {boolean} [mayWait] the caller waits once for a reviewing model that is away (`findings.js`)
 */

/** A version of a file that a model wrote. Which one was kept is known by its digest. @typedef {{ path: string, digest: string, model: string }} Wrote */

/**
 * @typedef {object} GenerateResult
 * @property {boolean} ok
 * @property {number} attempts
 * @property {string[]} problems problems of the last attempt (empty when ok)
 * @property {string | null} model model that wrote the accepted (or last) version
 * @property {string} [dispute] the model did not write the file, because it holds that a test contradicts the
 *   specification; this is its reason
 * @property {Array<{ number: number, claim: string }>} [objections] nor here: it holds that findings of the review are
 *   wrong, by their number in the prompt
 */

const JS_EXT = new Set(['.js', '.mjs']);

/**
 * Whether tests are written for this file, and it is the one to change when they fail: a module, or a script of a page,
 * which is often planned as an "asset".
 * @param {Pick<PlanFile, 'path' | 'kind'> | undefined} file
 * @returns {boolean}
 */
export function isSubject(file) {
  return file !== undefined && (file.kind === 'source' || /^public\/.+\.js$/.test(file.path));
}

/**
 * Do the work of a step and return, with its result, what went wrong on the way and which lessons its prompts held.
 * The lists belong to the step, so they are stored and repeated with it when a run is resumed.
 * @template T
 * @param {BuildEnv} env @param {(env: BuildEnv) => Promise<T>} work gets the environment that keeps the lists
 * @returns {Promise<T & { incidents: import('./learn.js').Incident[], given: import('./lessons.js').LessonName[], wrote?: Wrote[] }>}
 */
export async function noteIncidents(env, work) {
  /** @type {import('./learn.js').Incident[]} */
  const incidents = [];
  /** @type {import('./lessons.js').LessonName[]} */
  const given = [];
  if (!env.step) return { ...await work({ ...env, incidents, given }), incidents, given };
  /** @type {Wrote[]} */
  const wrote = [];
  return { ...await work({ ...env, incidents, given, wrote }), incidents, given, wrote };
}

/** @param {string} projectDir @param {string} relPath @param {string} content */
export function writeProjectFile(projectDir, relPath, content) {
  const abs = resolveInside(projectDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

/** @param {string} projectDir @param {string} relPath @returns {string | null} */
export function readProjectFile(projectDir, relPath) {
  try {
    return fs.readFileSync(resolveInside(projectDir, relPath), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Names a plan entry promises to export, taken from signatures such as `createApp({ dataDir }) → Server`.
 * @param {PlanFile} file
 * @returns {string[]}
 */
export function plannedExportNames(file) {
  /** @type {string[]} */
  const names = [];
  for (const sig of file.exports) {
    const m = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s*|class\s+|const\s+|let\s+)?([A-Za-z_$][\w$]*)/.exec(sig.trim());
    if (m && !['function', 'class', 'const', 'let', 'async', 'default', 'export'].includes(m[1])) names.push(m[1]);
  }
  return [...new Set(names)];
}

/**
 * Real context for a generation prompt: export surfaces of already-written dependencies, with full content for
 * small ones (the model should read real code, not its memory of the plan).
 * @param {BuildEnv} env
 * @param {string[]} paths
 * @param {{ fullBudgetChars?: number }} [options]
 * @returns {Array<{ path: string, surface: string[], content?: string }>}
 */
export function dependencyContext(env, paths, options = {}) {
  let budget = options.fullBudgetChars ?? 14_000;
  /** @type {Array<{ path: string, surface: string[], content?: string }>} */
  const out = [];
  for (const p of paths) {
    const content = readProjectFile(env.projectDir, p);
    if (content === null) continue;
    const ext = path.posix.extname(p).toLowerCase();
    const surface = JS_EXT.has(ext) ? exportSurface(content) : [];
    if (content.length <= budget && content.length <= 9000) {
      budget -= content.length;
      out.push({ path: p, surface, content });
    } else {
      out.push({ path: p, surface: surface.length ? surface : [`(${content.split('\n').length} lines; not shown)`] });
    }
  }
  return out;
}

/** What identifies a special case, also after lines were moved. @param {import('./fitted.js').SpecialCase} hit */
export const specialCaseKey = ({ file, text, answer }) => JSON.stringify([file, text, answer]);

/**
 * Places in the source code of the project that answer some inputs with a value that a test expects, see `fitted.js`.
 * @param {Pick<BuildEnv, 'projectDir' | 'spec' | 'plan' | 'foundation'>} env
 * @param {string[]} [files] all files of the project, when they are already listed
 * @returns {Promise<import('./fitted.js').SpecialCase[]>} strong and weak ones
 */
export async function findSuspicions(env, files) {
  // The foundation was not written for these tests.
  const own = (files ?? await listProjectFiles(env.projectDir)).filter((file) => /\.(?:js|mjs|cjs)$/.test(file) && !isFoundationFile(env, file));
  const read = (/** @type {string[]} */ names) => names.map((file) => ({ file, content: readProjectFile(env.projectDir, file) ?? '' }));
  const isTest = (/** @type {string} */ file) => file.startsWith('test/');
  return findSpecialCases({
    sources: read(own.filter((file) => !isTest(file))), tests: read(own.filter(isTest)), specification: { spec: env.spec, plan: env.plan },
  });
}

/**
 * The special cases that may keep the project from being verified: strong ones that nobody has cleared. Whether they do
 * is decided by a second opinion (`fitted-opinion.js`).
 * @param {Pick<BuildEnv, 'projectDir' | 'spec' | 'plan' | 'foundation' | 'cleared'>} env @param {string[]} [files]
 */
export async function findFittedFiles(env, files) {
  return (await findSuspicions(env, files)).filter((hit) => hit.strong && !Object.hasOwn(env.cleared ?? {}, specialCaseKey(hit)));
}

/**
 * Run the gates on a file that has just been written to disk.
 * @param {BuildEnv} env
 * @param {PlanFile} file
 * @param {string} content
 * @returns {Promise<{ problems: string[], advice: string[] }>} no `problems` = usable; `advice` is worth one more try
 */
export async function gateFile(env, file, content) {
  /** @type {string[]} */
  const problems = [];
  const ext = path.posix.extname(file.path).toLowerCase();
  const audit = auditSource(file.path, content, {
    zeroDependency: env.stack.zeroDependency, knownFiles: env.known, entryFiles: env.stack.entryFiles,
  });
  problems.push(...audit.problems);
  problems.push(...statementGate(env, file.path, content)); // only while a step is built
  const syntax = await checkSyntax(env.projectDir, file.path, { signal: env.signal });
  if (!syntax.ok) problems.push(`syntax error:\n${syntax.detail}`);
  const advice = fileAdvice(file.kind, content);
  if (file.kind !== 'test' && JS_EXT.has(ext)) {
    // Asked again once. Whether it blocks the project is decided at the end, with a second opinion.
    const fitted = (await findFittedFiles(env)).filter((hit) => hit.file === file.path);
    for (const hit of fitted) env.incidents?.push({ kind: 'fitted code', file: file.path, text: describeFitted(hit) });
    advice.push(...fitted.map((hit) => `${describeFitted(hit)}. If the test expects something wrong, follow the specification; a failing test is examined`));
  }
  const isModule = JS_EXT.has(ext) && file.kind === 'source' && !env.stack.entryFiles.includes(file.path) && !file.path.startsWith('public/');
  if (isModule && syntax.ok && audit.ok) {
    const smoke = await importSmoke(env.projectDir, file.path, { signal: env.signal });
    if (!smoke.ok) problems.push(`the module cannot be imported:\n${smoke.detail}`);
    else {
      const missing = plannedExportNames(file).filter((n) => !smoke.exports.includes(n));
      if (missing.length) problems.push(`missing export(s): ${missing.join(', ')} (the file exports: ${smoke.exports.join(', ') || 'nothing'})`);
    }
  }
  if (syntax.ok) problems.push(...await changedFileProblems(env, file.path, content));
  return { problems, advice };
}

/** How often the rest of a cut-off file is asked for before the file is requested again. */
const MAX_CONTINUATIONS = 2;

/**
 * Ask for the rest of a file that was cut off.
 * @param {BuildEnv} env @param {PlanFile} file
 * @param {ChatMessage[]} messages the request for the file @param {string} answer the answer that was cut off
 * @param {string} partial what it holds of the file
 * @param {{ purpose: string, salt: string }} options
 * @returns {Promise<string | null>} the complete file, null when it could not be completed
 */
async function finishFile(env, file, messages, answer, partial, options) {
  // Stitched on the last complete line.
  const { kept, lastLines } = cutToLastCompleteLine(partial);
  const again = `Continue the file ${file.path} from exactly after these last lines (do not repeat them, no commentary), `
    + `then close the code fence and write ${END_SENTINEL}:\n\n${lastLines}`;
  let refused = '';
  for (let attempt = 1; attempt <= MAX_CONTINUATIONS; attempt++) {
    /** @type {ChatMessage[]} */
    const request = [
      ...messages,
      { role: 'assistant', content: answer },
      { role: 'user', content: `Your answer was cut off before the file was complete. ${refused}${again}` },
    ];
    const more = await env.llm.complete({
      role: 'code',
      messages: request,
      purpose: `${options.purpose}.continue`,
      runId: env.runId,
      signal: env.signal,
      continueOnLength: false,
      cacheSalt: `${options.salt}#cont${attempt === 1 ? '' : attempt}`,
    });
    const stitched = stitchContinuation(kept, more.text);
    if (stitched.complete) return stitched.content;
    if (!stitched.prose) return null; // cut off again, or something else than this file
    refused = 'Your last continuation began with a sentence to the reader, which would have ended up in the file. '
      + 'Your first line must be the next line of the file itself. ';
    env.log('warn', `rejected a continuation of ${file.path}: it began with a sentence instead of the file`);
  }
  return null;
}

/**
 * Generate one file: up to `maxAttempts` model calls, each followed by the gates; the reasons for a rejection are part
 * of the next request. Rejected answers stay in the answer cache: a build that pauses in the middle of a step gets them
 * back and goes on where it was, while a retry or another build never sees them (`run-cache.js`).
 * The best attempt stays on disk even when no attempt passes, so later steps and the final report can see it.
 * @param {BuildEnv} env
 * @param {PlanFile} file
 * @param {(feedback: string | undefined) => ChatMessage[]} buildMessages
 * @param {{ salt?: string, purpose?: string, maxAttempts?: number, mayDispute?: boolean, mayContest?: number }} [options]
 *   `mayDispute`: the prompt allowed the model to object to a test instead of writing the file; `mayContest`: how many
 *   findings of the review the prompt allowed it to call wrong
 * @returns {Promise<GenerateResult>}
 */
export async function generateFile(env, file, buildMessages, options = {}) {
  if (isFoundationFile(env, file.path)) {
    env.log('warn', `${file.path} belongs to the tested foundation of this project, so it was not written again`);
    return { ok: false, attempts: 0, problems: ['this file is fixed foundation code and must not be changed'], model: null };
  }
  if (Object.hasOwn(env.step?.locks ?? {}, file.path)) {
    env.log('warn', `${file.path} is a test of a finished step, so it was not written again`);
    return { ok: false, attempts: 0, problems: ['this file is a test of a finished step and must not be changed'], model: null };
  }
  const maxAttempts = options.maxAttempts ?? 3;
  const purpose = options.purpose ?? 'build.file';
  /** @type {string | undefined} */
  let feedback;
  /** @type {{ content: string, problems: string[], advice: string[] } | null} */
  let best = null;
  /** @type {string | null} */
  let model = null;
  /** @type {string[]} */
  let problems = [];
  /** Whether an acceptable version has been sent back once because of advice. */
  let advised = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const messages = buildMessages(feedback);
    const salt = `${file.path}#${options.salt ?? 'gen'}#${attempt}`;
    const result = await env.llm.complete({
      role: 'code',
      messages,
      purpose,
      runId: env.runId,
      signal: env.signal,
      continueOnLength: false,
      cacheSalt: salt,
    });
    model = result.routedVia ?? `${result.providerId}/${result.model}`;
    const dispute = parseDispute(result.text);
    if (dispute && options.mayDispute) {
      env.log('info', `the model objects to a test of ${file.path}: ${dispute}`, { model });
      if (best) writeProjectFile(env.projectDir, file.path, best.content);
      return { ok: false, attempts: attempt, problems: [`a test contradicts the specification: ${dispute}`], model, dispute };
    }
    let parsed = parseSingleFile(result.text, { expectedPath: file.path, finishReason: result.finishReason });
    // Next to a complete file the words are a remark; the file is what counts.
    const objections = options.mayContest && !parsed.ok ? parseObjections(result.text, options.mayContest) : null;
    if (objections) {
      env.log('info', `the model holds that ${objections.length} finding(s) about ${file.path} are wrong`, { model });
      if (best) writeProjectFile(env.projectDir, file.path, best.content);
      return { ok: false, attempts: attempt, problems: ['findings of the review were contested'], model, objections };
    }

    if (!parsed.ok && parsed.reason === 'truncated' && parsed.partial && parsed.partial.trim() !== '') {
      const content = await finishFile(env, file, messages, result.text, parsed.partial, { purpose, salt });
      if (content !== null) parsed = { ok: true, path: file.path, content, warnings: ['stitched from a continuation'] };
    }

    if (!parsed.ok) {
      problems =
        dispute !== null
          ? [options.mayDispute
            ? `after ${TEST_DISPUTE} say which expectation of which test contradicts which sentence of the specification`
            : `${TEST_DISPUTE} is no answer here: write the file as the specification says`]
          : parsed.reason === 'truncated'
            ? ['your answer was cut off before the file ended: write a shorter, simpler file that fits in one answer']
            : parsed.reason === 'no-fence'
              ? ['the answer contained no fenced code block: reply with the path line, ONE fenced block with the complete file, then ' + END_SENTINEL]
              : parsed.reason === 'empty'
                ? ['the code block was empty']
                : [`the answer was for a different file (${parsed.path ?? 'no path'}); write ${file.path}`];
      env.log('warn', `rejected output for ${file.path} (attempt ${attempt}): ${problems[0]}`, { model });
      feedback = `${attemptNote(attempt)}${problems.join('\n')}`;
      continue;
    }

    writeProjectFile(env.projectDir, file.path, parsed.content);
    env.wrote?.push({ path: file.path, digest: sha256(parsed.content), model });
    const gate = await gateFile(env, file, parsed.content);
    problems = gate.problems;
    const isBetter = !best || problems.length < best.problems.length
      || (problems.length === best.problems.length && gate.advice.length < best.advice.length);
    if (isBetter) best = { content: parsed.content, ...gate };
    if (problems.length === 0 && (gate.advice.length === 0 || advised || attempt === maxAttempts)) {
      if (best && !isBetter) writeProjectFile(env.projectDir, file.path, best.content);
      env.log('info', `wrote ${file.path} (${parsed.content.split('\n').length} lines, attempt ${attempt})`, { model });
      return { ok: true, attempts: attempt, problems: [], model };
    }
    const reasons = [...problems, ...gate.advice];
    if (problems.length === 0) advised = true;
    env.log('warn', `${file.path} failed its gates (attempt ${attempt}): ${reasons[0].split('\n')[0]}`, { model, problems: reasons.length });
    feedback = `${attemptNote(attempt)}Your previous version of ${file.path} was rejected by the automatic checks:\n${reasons.slice(0, 8).map((p) => `- ${p}`).join('\n')}\nFix every point and write the complete file again.`;
  }
  if (best) writeProjectFile(env.projectDir, file.path, best.content);
  // A usable version from an earlier attempt counts, even when the attempt after the advice went wrong.
  if (best && best.problems.length === 0) return { ok: true, attempts: maxAttempts, problems: [], model };
  return { ok: false, attempts: maxAttempts, problems: best ? best.problems : problems, model };
}

/** Two rejections for the same reason must not lead to the same request again. @param {number} attempt that failed */
const attemptNote = (attempt) => (attempt === 1 ? '' : `This is rejection number ${attempt}; the same answer again will be rejected again.\n`);
