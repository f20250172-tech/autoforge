// @ts-check
/**
 * From-scratch builds: specification → plan → test-first generation of each unit with bounded repair.
 * Lessons from earlier projects reach the specification and every file; a starter's foundation is never planned.
 * The control flow is a fixed workflow with programmatic gates; no model ever decides that work is finished.
 */
import path from 'node:path';
import { ForgeError, LlmInvalidOutputError } from '../core/errors.js';
import { cleanPath } from '../agent/protocol.js';
import { adjudicate, objectionRejected, rewriteTest } from './adjudicate.js';
import { returnToSafePoint, takeSafePoint } from './checkpoints.js';
import { runNodeTests } from './gates.js';
import { foundationNote, restoreFoundation } from './foundation.js';
import { dependencyContext, generateFile, isSubject, noteIncidents, readProjectFile } from './generate.js';
import { featuresForSteps } from './growth.js';
import { fileLessons } from './lessons.js';
import { isProjectFile } from './projects.js';
import {
  MAX_CRITERIA,
  PLAN_SCHEMA,
  planMessages,
  repairMessages,
  sourceFileMessages,
  specMessages,
  specSchema,
  testFileMessages,
} from './prompts.js';
import { getStack, listStacks } from './stacks.js';
import { isStatementTest } from './steps/check-gate.js';
import { repairTarget } from './steps/check-target.js';
import { stepFileMessages, stepTestMessages } from './steps/prompts.js';

/**
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../types.js').Plan} Plan
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./stacks.js').Stack} Stack
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('./gates.js').TestRun} TestRun
 * @typedef {import('./learn.js').Incident} Incident
 */

/** @param {import('../types.js').Services} services @returns {import('./stacks.js').StarterSource} */
export function starterSource({ paths, logger }) {
  return { dir: path.join(paths.root, 'starters'), logger };
}

/** @param {RunContext} ctx @returns {string[]} every stack for applications */
export function applicationStacks(ctx) {
  return listStacks(starterSource(ctx.services)).map((s) => s.id).filter((id) => id !== 'forge-capability');
}

/**
 * @param {RunContext} ctx
 * @param {string} request
 * @param {{ research?: string, feedback?: string, salt?: string, stacks?: string[], lessons?: string,
 *   recommendation?: string }} [extra] `stacks` restricts the stacks the model may choose from (default: every
 *   application stack); `lessons` and `recommendation`: see `specMessages`
 * @returns {Promise<Spec>}
 */
export async function writeSpec(ctx, request, extra = {}) {
  const stacks = extra.stacks ?? applicationStacks(ctx);
  const available = listStacks(starterSource(ctx.services));
  const { value } = await ctx.services.llm.completeJson({
    role: 'plan',
    messages: specMessages(request, { ...extra, stacks, available }),
    schema: specSchema(stacks, { inSteps: available.some((stack) => stack.staged && stacks.includes(stack.id)) }),
    schemaName: 'specification',
    purpose: 'build.spec',
    runId: ctx.runId,
    signal: ctx.signal,
    cacheSalt: extra.salt,
  });
  const raw = /** @type {Partial<Spec> & Pick<Spec, 'title' | 'summary' | 'stack' | 'features'>} */ (value);
  const isStaged = available.some((stack) => stack.staged && stack.id === raw.stack);
  return {
    title: raw.title.trim(),
    summary: raw.summary.trim(),
    stack: raw.stack,
    users: raw.users ?? [],
    features: isStaged ? featuresForSteps(raw.features, (message) => ctx.log('info', `specification: ${message}`))
      : raw.features.map(({ needs: _needs, ...feature }) => ({ ...feature, acceptance: feature.acceptance.slice(0, MAX_CRITERIA) })),
    dataModel: raw.dataModel ?? [],
    interfaces: raw.interfaces ?? [],
    nonGoals: raw.nonGoals ?? [],
    assumptions: raw.assumptions ?? [],
    risks: raw.risks ?? [],
  };
}

/** Written by AutoForge itself in every project, next to the README. */
export const WRITTEN_BY_FORGE = ['forge.spec.json', 'FORGE_REPORT.md'];

/** `SRC/App.js` and `src/app.js` are one file on Windows and macOS. @param {string} file */
export const sameFileKey = (file) => path.posix.normalize(file.replaceAll('\\', '/')).replace(/\/+$/, '').toLowerCase();

/**
 * What keeps a path from being written as a file of its own; '' when nothing does.
 * @param {string} file @param {Set<string>} existing keys of the files that the project already has
 * @param {Map<string, string>} planned key → path of the files planned so far, and later of all
 */
export function pathProblem(file, existing, planned) {
  const shown = JSON.stringify(file);
  const normal = path.posix.normalize(file.replaceAll('\\', '/')).replace(/(?<=.)\/+$/, '');
  if (normal !== file || normal.split('/').includes('..')) {
    const better = normal.startsWith('..') || normal.startsWith('/') || normal === '.' ? '' : `; write ${JSON.stringify(normal)}`;
    const taken = existing.has(sameFileKey(file)) ? '; that file already exists in this stack, so remove it from the plan' : better;
    return `${shown} is not a clean project-relative path (no "//", "/./", "..", backslash or slash at the end)${taken}`;
  }
  if (cleanPath(file) !== file) return `${shown} is not a clean project-relative path (use forward slashes, no leading "./", no spaces)`;
  const key = sameFileKey(file);
  if (existing.has(key)) return `${shown} already exists in this stack; remove it from the plan`;
  for (const [other, name] of [...[...existing].map((k) => [k, k]), ...planned]) {
    if (other.startsWith(`${key}/`)) return `${shown} is a folder, because the project has the file "${name}"; plan files only, not folders`;
    if (key.startsWith(`${other}/`)) return `${shown} cannot be written, because "${name}" is a file and not a folder; choose another path`;
  }
  return '';
}

/**
 * Mechanical validation of a plan. Returns messages a model can act on; empty = valid.
 * @param {Plan} plan
 * @param {Spec} spec
 * @param {Stack} stack
 * @param {{ maxFiles: number }} limits
 * @returns {string[]}
 */
export function validatePlan(plan, spec, stack, limits) {
  /** @type {string[]} */
  const errors = [];
  const files = plan.files;
  /** @type {Map<string, PlanFile>} */
  const byPath = new Map();
  const provided = new Set(stack.scaffolded.map(sameFileKey));
  const planned = new Map(files.map((f) => [sameFileKey(f.path), f.path]));
  /** @type {Set<string>} */
  const seen = new Set();
  for (const f of files) {
    const key = sameFileKey(f.path);
    const wrong = pathProblem(f.path, provided, planned);
    if (wrong) errors.push(wrong);
    else if (WRITTEN_BY_FORGE.some((name) => key === name.toLowerCase() || key.startsWith(`${name.toLowerCase()}/`))) errors.push(`"${f.path}" is written by AutoForge itself; remove it from the plan`);
    else if (!isProjectFile(f.path)) errors.push(`"${f.path}" would not be delivered with the project (the top-level folder data/ is for runtime data; settings files such as .env and .npmrc, and databases, are never included); put source files under src/ or public/`);
    if (seen.has(key)) errors.push(`"${f.path}" is listed twice${byPath.has(f.path) ? '' : ' (upper and lower case make no other file)'}`);
    seen.add(key);
    byPath.set(f.path, f);
    if (/(^|\/)README(\.md)?$/i.test(f.path)) errors.push(`"${f.path}": the README is written automatically; remove it from the plan`);
    if (f.approxLines > 250) errors.push(`"${f.path}" is planned with ${f.approxLines} lines; split it so no file exceeds 200 lines`);
    const isJs = /\.(js|mjs)$/.test(f.path);
    if (f.kind === 'test') {
      if (!stack.needsTests) errors.push(`"${f.path}": this stack already has its tests; do not plan test files`);
      if (!/^test\/[\w.-]+\.test\.js$/.test(f.path)) errors.push(`"${f.path}": test files must be named test/<name>.test.js`);
    } else if (/^test\//.test(f.path)) {
      errors.push(`"${f.path}": files under test/ must have kind "test"`);
    }
    if (f.kind === 'source' && isJs && f.exports.length === 0 && !stack.entryFiles.includes(f.path) && !f.path.startsWith('public/')) {
      errors.push(`"${f.path}": list the exact exported signatures in "exports"`);
    }
  }
  if (files.length > limits.maxFiles) errors.push(`the plan has ${files.length} files; the limit is ${limits.maxFiles}`);
  for (const req of stack.requiredFiles) if (!byPath.has(req.path)) errors.push(`required file "${req.path}" (${req.purpose}) is missing`);
  if (Array.isArray(plan.dependencies) && plan.dependencies.length > 0 && stack.zeroDependency) {
    errors.push('"dependencies" must be empty: only Node.js built-ins are allowed');
  }
  for (const f of files) {
    for (const dep of f.dependsOn) {
      if (dep === f.path) errors.push(`"${f.path}" depends on itself`);
      else if (!byPath.has(dep) && !stack.scaffolded.includes(dep)) errors.push(`"${f.path}" depends on "${dep}", which is not in the plan`);
    }
    if (f.kind === 'test') {
      const subjects = f.dependsOn.map((d) => byPath.get(d)).filter((d) => d && d.kind === 'source');
      if (subjects.length === 0) errors.push(`"${f.path}": dependsOn must name the source module it tests`);
    }
  }
  if (errors.length === 0 && orderFiles(plan) === null) errors.push('the dependsOn relations form a cycle; a file can only depend on files that do not depend on it');
  const featureIds = spec.features.map((f) => f.id);
  for (const id of featureIds) {
    if (!files.some((f) => f.kind !== 'test' && f.covers.includes(id))) errors.push(`feature ${id} is not covered by any source or asset file ("covers")`);
    if (stack.needsTests && !files.some((f) => f.kind === 'test' && f.covers.includes(id))) errors.push(`feature ${id} is not covered by any test file ("covers")`);
  }
  return [...new Set(errors)].slice(0, 25);
}

/**
 * Topological order of the plan (dependencies first, ties in plan order). Null when there is a cycle.
 * @param {Plan} plan
 * @returns {PlanFile[] | null}
 */
export function orderFiles(plan) {
  const byPath = new Map(plan.files.map((f) => [f.path, f]));
  /** @type {PlanFile[]} */
  const out = [];
  /** @type {Map<string, 'visiting' | 'done'>} */
  const state = new Map();
  /** @param {PlanFile} f @returns {boolean} */
  const visit = (f) => {
    const s = state.get(f.path);
    if (s === 'done') return true;
    if (s === 'visiting') return false;
    state.set(f.path, 'visiting');
    for (const dep of f.dependsOn) {
      const d = byPath.get(dep);
      if (d && !visit(d)) return false;
    }
    state.set(f.path, 'done');
    out.push(f);
    return true;
  };
  for (const f of plan.files) if (!visit(f)) return null;
  return out;
}

/**
 * @param {RunContext} ctx
 * @param {Spec} spec
 * @param {Stack} stack
 * @param {{ maxFiles: number, failed?: string }} limits `failed`: why an earlier plan could not be carried out
 * @returns {Promise<Plan>}
 */
export async function writePlan(ctx, spec, stack, limits) {
  /** @type {string[]} */
  let errors = limits.failed ? [`The plan was accepted, but it could not be carried out: ${limits.failed}`] : [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { value } = await ctx.services.llm.completeJson({
      role: 'plan',
      messages: planMessages(spec, stack, { maxFiles: limits.maxFiles, errors }),
      schema: PLAN_SCHEMA,
      schemaName: 'plan',
      purpose: 'build.plan',
      runId: ctx.runId,
      signal: ctx.signal,
      cacheSalt: `plan#${attempt}`,
    });
    const raw = /** @type {Plan} */ (value);
    /** @type {Plan} */
    const plan = {
      overview: raw.overview,
      testStrategy: raw.testStrategy ?? '',
      dependencies: [],
      files: raw.files.map((f) => ({
        ...f,
        // Only this one spelling is corrected without asking; everything else goes back to the model with a reason.
        path: String(f.path).replace(/^\.\//, ''),
        dependsOn: [...new Set(f.dependsOn.map((d) => String(d).replace(/\\/g, '/').replace(/^\.\//, '')))],
        covers: f.covers ?? [],
        exports: f.exports ?? [],
      })),
    };
    if (Array.isArray(raw.dependencies) && raw.dependencies.length > 0) plan.dependencies = raw.dependencies;
    errors = validatePlan(plan, spec, stack, limits);
    if (errors.length === 0) return plan;
    ctx.log('warn', `plan attempt ${attempt} rejected: ${errors.length} problem(s)`, { errors: errors.slice(0, 6) });
  }
  throw new LlmInvalidOutputError(`The model could not produce a valid plan after 3 attempts. Last problems: ${errors.slice(0, 5).join('; ')}`, {
    details: { errors },
  });
}

/**
 * Compact failure text for a repair prompt.
 * @param {TestRun} run
 * @returns {string}
 */
export function describeTestRun(run) {
  const parts = [];
  if (run.problems.length) parts.push(`Problems: ${run.problems.join('; ')}`);
  for (const f of run.summary.failures.slice(0, 6)) {
    parts.push(`FAILED: ${f.name}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}\n${f.error}`);
  }
  if (run.summary.failures.length === 0 && run.output) parts.push(`Output:\n${run.output.slice(-2500)}`);
  return parts.join('\n\n');
}

/**
 * When each test is written, and with which file it is run. A test is written before the file it judges. In a step a
 * test of pages is written when the pages exist and before their first script: it copies the names in the HTML, and the
 * script is then written for the test.
 * @param {PlanFile[]} order files to write @param {Map<string, PlanFile>} byPath the whole plan @param {boolean} isStep
 * @returns {Record<'writtenBefore' | 'writtenAfter' | 'unitOf', Map<string, PlanFile[]>>} each by the path of a file
 */
export function placeTests(order, byPath, isStep) {
  const position = new Map(order.map((f, i) => [f.path, i]));
  const at = (/** @type {string} */ file) => position.get(file) ?? 0;
  /** @type {Map<string, PlanFile[]>} */
  const writtenBefore = new Map();
  /** @type {Map<string, PlanFile[]>} */
  const writtenAfter = new Map();
  /** Tests grouped under the dependency that is written last. @type {Map<string, PlanFile[]>} */
  const unitOf = new Map();
  const add = (/** @type {Map<string, PlanFile[]>} */ map, /** @type {string} */ file, /** @type {PlanFile} */ t) => map.set(file, [...(map.get(file) ?? []), t]);
  for (const t of order.filter((f) => f.kind === 'test')) {
    const subjects = t.dependsOn.filter((d) => (!isStep || position.has(d)) && isSubject(byPath.get(d))).sort((a, b) => at(b) - at(a));
    const isPageTest = isStep && /\.page\.test\.js$/.test(t.path);
    const firstScript = isPageTest ? subjects.filter((d) => d.startsWith('public/')).at(-1) : undefined;
    // A page that is changed without its script: the test comes after everything it opens.
    const last = isPageTest && !firstScript ? t.dependsOn.filter((d) => position.has(d)).sort((a, b) => at(b) - at(a))[0] : undefined;
    const owner = last ?? subjects[0];
    if (!owner) continue;
    add(unitOf, owner, t);
    if (last) add(writtenAfter, last, t);
    else add(writtenBefore, firstScript ?? owner, t);
  }
  return { writtenBefore, writtenAfter, unitOf };
}

/**
 * Generate every planned file unit by unit. A unit is a source module or page script plus the test files written for it:
 * tests first (from the specification and the planned contract), then the module, then the unit's tests are run
 * and the module is repaired at most three times, rewritten once from scratch, and — if a test still fails — an
 * independent model decides whether the test or the implementation is wrong.
 *
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @returns {Promise<{ files: Array<{ path: string, ok: boolean, problems: string[] }>, units: Array<{ path: string, ok: boolean, detail: string }>,
 *   incidents: Incident[] }>} `incidents`: what went wrong on the way, solved or not
 */
export async function buildUnits(ctx, env) {
  const order = /** @type {PlanFile[]} */ (orderFiles(env.plan)).filter((f) => !env.own || env.own.has(f.path));
  const byPath = new Map(env.plan.files.map((f) => [f.path, f]));
  const { writtenBefore, writtenAfter, unitOf } = placeTests(order, byPath, Boolean(env.step));
  /** @type {Array<{ path: string, ok: boolean, problems: string[] }>} */
  const files = [];
  /** @type {Array<{ path: string, ok: boolean, detail: string }>} */
  const units = [];
  /** @type {Incident[]} */
  const incidents = [];
  const sources = order.filter((f) => f.kind !== 'test');
  /** Units whose tests failed while other files were still missing; settled once everything exists. */
  /** @type {Array<{ file: PlanFile, tests: PlanFile[] }>} */
  const postponed = [];
  let done = 0;
  /** @param {PlanFile} t @param {string} [unwritten] the file that is written after it */
  const writeTest = async (t, unwritten) => {
    const subjects = /** @type {PlanFile[]} */ (t.dependsOn.map((d) => byPath.get(d)).filter(isSubject));
    const written = t.dependsOn.filter((d) => d !== unwritten);
    const res = await ctx.step(`gen:${t.path}`, () => noteIncidents(env, (own) =>
      generateFile(
        own,
        t,
        (feedback) => (env.step && isStatementTest(t.path)
          ? stepTestMessages(env, t, { dependencies: dependencyContext(env, written), lessons: fileLessons(own, t), feedback })
          : testFileMessages({
            spec: env.spec, stack: env.stack, plan: env.plan, file: t, subjects, dependencies: dependencyContext(env, written),
            lessons: fileLessons(own, t), feedback,
          })),
        { purpose: 'build.test' },
      ),
    ));
    files.push({ path: t.path, ok: res.ok, problems: res.problems });
    incidents.push(...(res.incidents ?? []));
  };

  for (const file of sources) {
    ctx.checkpoint();
    const tests = unitOf.get(file.path) ?? [];
    ctx.progress({ phase: 'implement', percent: 20 + Math.round((done / Math.max(1, sources.length)) * 55), detail: file.path });

    // 1. Tests first: the contract is the plan entry, not an implementation.
    for (const t of writtenBefore.get(file.path) ?? []) await writeTest(t, file.path);

    // 2. The file itself, with the tests it must satisfy in view.
    const contentsOf = (/** @type {PlanFile[]} */ list) => list
      .map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }))
      .filter((t) => t.content !== '');
    let testContents = contentsOf(tests);
    const inView = env.step ? contentsOf(env.plan.files.filter((t) => t.kind === 'test' && t.dependsOn.includes(file.path))) : testContents;
    const before = env.step ? readProjectFile(env.step.projectDir, file.path) : null;
    const res = await ctx.step(`gen:${file.path}`, () => noteIncidents(env, (own) =>
      generateFile(
        own,
        file,
        (feedback) => {
          const seen = { dependencies: dependencyContext(env, file.dependsOn), tests: inView, lessons: fileLessons(own, file), feedback };
          return env.step ? stepFileMessages(env, file, { ...seen, before })
            : sourceFileMessages({ spec: env.spec, stack: env.stack, plan: env.plan, file, ...seen });
        },
        { purpose: 'build.source' },
      ),
    ));
    files.push({ path: file.path, ok: res.ok, problems: res.problems });
    for (const t of writtenAfter.get(file.path) ?? []) await writeTest(t);
    incidents.push(...(res.incidents ?? [])); // absent in a step that an earlier version of AutoForge has finished

    // 3. Run the unit's tests. A failure while other planned files are still missing (a page the server should
    //    serve, a module loaded at run time) is not evidence against this file: re-check after generation.
    if (writtenAfter.has(file.path)) testContents = contentsOf(tests);
    if (testContents.length > 0) {
      const isLast = done === sources.length - 1;
      const check = await ctx.step(`unit-check:${file.path}`, async () => {
        const run = await checkUnit(env, testContents.map((t) => t.path));
        return { ok: run.ok, pass: run.pass, detail: run.ok ? run.notJudged : run.failure.slice(0, 600) };
      });
      if (check.ok) {
        const detail = check.detail || `${check.pass} test(s) pass`;
        env.log(check.detail ? 'warn' : 'info', `unit ${file.path}: ${detail}`);
        units.push({ path: file.path, ok: true, detail });
      } else if (!isLast) {
        env.log('info', `unit ${file.path}: tests do not pass yet; re-checking after the remaining files exist`);
        postponed.push({ file, tests });
      } else {
        postponed.push({ file, tests });
      }
    }
    done++;
  }

  for (const { file, tests } of postponed) {
    ctx.checkpoint();
    ctx.progress({ phase: 'implement', percent: 76, detail: `settling ${file.path}` });
    // Stored first, so that an interrupted repair starts again from this state and not from a half-written file.
    const safe = await ctx.step(`unit:${file.path}:checkpoint`, () =>
      takeSafePoint(env.projectDir, env.own ? [...env.own] : [file, ...tests].map((f) => f.path), `before settling ${file.path}`, env.signal));
    const unit = await ctx.step(`unit:${file.path}`, async () => {
      const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
      if (blocked) throw new ForgeError(`${blocked} Check that the project folder can be written to, then retry.`, { code: 'E_RESTORE' });
      return noteIncidents(env, (own) => settleUnit(own, file, tests));
    });
    incidents.push(...(unit.incidents ?? []));
    units.push({ path: file.path, ok: unit.ok, detail: unit.detail });
    const entry = files.find((f) => f.path === file.path);
    if (entry && unit.ok) {
      entry.ok = true;
      entry.problems = [];
    }
  }
  return { files, units, incidents };
}

/**
 * @typedef {{ ok: boolean, pass: number, failure: string, failingFile: string, problems: string[], notJudged: string,
 *   atFault: Array<{ file: string, problem: string }>, first?: import('../types.js').Failure }} CheckedUnit
 *   `atFault`: set when nothing is wrong but the tests themselves; `first`: the first failure, as the project check would report it;
 *   `notJudged`: why nothing speaks for or against the unit, which then counts as ok: the check of the whole project says so
 */

/**
 * Run the tests of a unit. Code that recognises their inputs is not a matter of the unit: the model was already asked
 * to write it again, and the final check decides.
 * @param {BuildEnv} env @param {string[]} testPaths
 * @returns {Promise<CheckedUnit>}
 */
async function checkUnit(env, testPaths) {
  restoreFoundation(env);
  const run = await runNodeTests(env.projectDir, testPaths, { signal: env.signal, timeoutMs: 120_000, browser: env.browser });
  restoreFoundation(env); // the files that are written next are built on it
  // The browser did not start and nothing else is wrong: no file is at fault, so none is written again for it.
  const notJudged = run.noBrowserStart !== null && run.summary.failures.length + run.atFault.length + run.replaced.length === 0
    ? `not judged, because the browser could not be started: ${run.noBrowserStart}` : '';
  const ok = run.ok || notJudged !== '';
  const report = ok ? '' : describeTestRun(run);
  const [failed] = run.summary.failures;
  return {
    ...(failed ? { first: { check: 'tests', title: failed.name, detail: `${failed.file}${failed.line ? `:${failed.line}` : ''}\n${failed.error}`, files: [failed.file || testPaths[0]] } } : {}),
    ok,
    notJudged,
    pass: run.summary.pass,
    failure: [foundationNote(env, report), report].filter(Boolean).join('\n\n'),
    failingFile: run.summary.failures[0]?.file || run.atFault[0]?.file || '',
    problems: run.problems,
    atFault: run.summary.failures.length === 0 ? run.atFault : [],
  };
}

/**
 * Repair a unit until its tests pass: at most three repairs and one rewrite. A model that objects to a test, or a unit
 * that still fails, gets an independent verdict on whether the test is at fault.
 * @param {BuildEnv} env @param {PlanFile} file @param {PlanFile[]} tests
 * @returns {Promise<{ ok: boolean, detail: string, repairs: number, verdict?: string }>}
 */
async function settleUnit(env, file, tests) {
  /** In a step the kind of the failure says which file is at fault: a failed request is not the script's. @param {CheckedUnit} checked */
  const aim = (checked) => {
    const target = env.step && !checked.ok && checked.first ? repairTarget(env, checked.first) : undefined;
    const other = env.plan.files.find((f) => f.path === target);
    if (other && other.kind !== 'test') file = other;
    // No other file can give a test what it wrongly asks its helpers for.
    else if (other && checked.first) checked.atFault = [{ file: other.path, problem: checked.first.detail.split('\n').slice(1, 6).join('\n') }];
    return checked;
  };
  const present = tests.filter((t) => readProjectFile(env.projectDir, t.path) !== null);
  if (present.length === 0) return { ok: true, detail: 'no tests', repairs: 0 };
  const check = async () => aim(await checkUnit(env, present.map((t) => t.path)));
  const testContents = () => present.map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }));
  /** @param {string} failure @param {{ salt: string, mayDispute: boolean }} options */
  const repair = (failure, options) => generateFile(
    env,
    file,
    (feedback) => repairMessages({
      spec: env.spec,
      stack: env.stack,
      plan: env.plan,
      file,
      dependencies: dependencyContext(env, file.dependsOn, { fullBudgetChars: 8000 }),
      tests: testContents(),
      current: readProjectFile(env.projectDir, file.path) ?? '',
      failure: feedback ? `${failure}\n\n${feedback}` : failure,
      mayDispute: options.mayDispute,
    }),
    { ...options, purpose: 'build.repair', maxAttempts: 2 },
  );
  /** @param {string} failure @param {{ salt: string, mayDispute: boolean }} options */
  const startAfresh = (failure, options) => generateFile(
    env,
    file,
    (feedback) => sourceFileMessages({
      spec: env.spec,
      stack: env.stack,
      plan: env.plan,
      file,
      dependencies: dependencyContext(env, file.dependsOn),
      tests: testContents(),
      feedback: feedback
        ?? `An earlier implementation kept failing these tests. Write the file again from scratch, reading every test assertion carefully.\nLast failure:\n${failure.slice(0, 2000)}`,
      lessons: fileLessons(env, file),
      mayDispute: options.mayDispute,
    }),
    { ...options, purpose: 'build.fresh', maxAttempts: 2 },
  );
  const passed = (/** @type {string} */ how) => {
    const detail = `${result.notJudged || `${result.pass} test(s) pass`}${how}`;
    env.log('info', `unit ${file.path}: ${detail}`);
    return { ok: true, detail, repairs };
  };

  let result = await check();
  let repairs = 0;
  let claim = '';

  // A test that is skipped cannot be satisfied by any implementation: it is the one to write again.
  const worthless = result.atFault[0];
  const own = worthless && present.find((t) => t.path === worthless.file);
  if (own) {
    env.log('info', `unit ${file.path}: ${own.path} proves nothing (${worthless.problem}); writing it again`);
    await rewriteTest(env, file, { fault: 'test', test: own, reason: `${worthless.problem}.` }, 'worthless', 'the test runner');
    result = await check();
    if (result.ok) return passed(` after ${own.path} was written again`);
    // The project check reports it and the repair loop has another go; changing the implementation would not help.
    if (result.atFault.length > 0) return { ok: false, detail: result.failure.slice(0, 1200), repairs };
  }

  while (!result.ok && repairs < 3 && claim === '') {
    repairs++;
    env.log('info', `unit ${file.path}: tests failing, repair ${repairs}/3`, { problems: result.problems });
    const earlier = repairs > 1 ? `This is repair number ${repairs}; the earlier ones did not make the tests pass.\n\n` : '';
    claim = (await repair(`${earlier}${result.failure}`, { salt: `repair${repairs}`, mayDispute: true })).dispute ?? '';
    if (claim === '') result = await check();
  }
  if (result.ok) return passed(repairs ? ` after ${repairs} repair(s)` : '');

  if (claim === '') {
    // Fresh start: a rewrite without the failed history often succeeds where further patching does not.
    env.log('info', `unit ${file.path}: rewriting from scratch after ${repairs} failed repairs`);
    env.incidents?.push({ kind: 'rewrite', file: file.path, text: result.failure.slice(0, 1000) });
    repairs++;
    claim = (await startAfresh(result.failure, { salt: 'fresh', mayDispute: true })).dispute ?? '';
    if (claim === '') result = await check();
    if (result.ok) return passed(' after a rewrite');
  }

  // Is the test asking for something the specification never promised?
  const verdict = await adjudicate(env, file, present, { failure: result.failure, failingFile: result.failingFile, claim, salt: file.path });
  if (verdict.fault === 'test') {
    const corrected = await rewriteTest(env, file, verdict, 'adjudicated');
    result = await check();
    if (!corrected.ok && !result.ok) {
      return { ok: false, detail: `${corrected.problems.join('; ')}\n\n${result.failure}`.slice(0, 1200), repairs, verdict: verdict.fault };
    }
    if (!result.ok) {
      repairs++;
      await repair(result.failure, { salt: 'post-adjudication', mayDispute: false });
      result = await check();
    }
  } else if (claim !== '') {
    // The objection took the place of a repair, so the repairs that are left are still due.
    const rejected = objectionRejected(verdict, claim);
    for (let more = 1; more <= 2 && !result.ok; more++) {
      repairs++;
      const options = { salt: `objection-rejected${more}`, mayDispute: false };
      const failure = `${rejected}\n\n${result.failure}`;
      await (more === 1 ? repair(failure, options) : startAfresh(failure, options));
      result = await check();
    }
  }
  if (result.ok) return { ...passed(verdict.fault === 'test' ? ' after a wrong test was corrected' : ''), verdict: verdict.fault };
  return { ok: false, detail: result.failure.slice(0, 1200), repairs, verdict: verdict.fault };
}

/** @param {string} id @param {import('./stacks.js').StarterSource} [source] @returns {Stack} */
export function requireStack(id, source) {
  const stack = getStack(id, source);
  if (!stack) {
    throw new ForgeError(`This build uses the project template "${id}", which is not installed (any more). Put its folder back into `
      + '"starters" and retry the build, or start a new one.', { code: 'E_STACK' });
  }
  return stack;
}

/** @param {string} p @returns {boolean} */
export function isTestPath(p) {
  return /^test\/.+\.test\.js$/.test(p.split(path.sep).join('/'));
}
