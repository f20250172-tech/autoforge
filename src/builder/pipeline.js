// @ts-check
/**
 * Run kind "build": turn a plain-language request into a verified project.
 *
 * Two modes:
 *  - blueprint: the request matches a tested project template → copy it and generate only its configuration;
 *  - scratch:   specification → plan → test-first generation → verification → repair → review → package.
 * Every phase is a durable step, so a run survives restarts, exhausted quotas and human approval gates.
 *
 * A from-scratch build gets the lessons of earlier projects that fit it (`lessons.js`), and may start on a tested
 * foundation (`starters.js`). After its outcome is decided, a build that went wrong somewhere may propose lessons of
 * its own (`learn.js`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ForgeError, LlmInvalidOutputError, ValidationError, rethrowIfControl } from '../core/errors.js';
import { copyDir, resolveInside } from '../core/fsx.js';
import { runCommand } from '../core/proc.js';
import { validate } from '../core/schema-validate.js';
import { getSetting } from '../core/settings.js';
import { deepMerge, getPath, isPlainObject, safeJsonParse } from '../core/util.js';
import { trimLog } from '../llm/text.js';
import { PAGES_NOT_TRIED, findProjectBrowser } from './browser.js';
import { checkpoint } from './checkpoints.js';
import { readCount, resolveCommand } from './commands.js';
import { endOfFinding, isBlocking } from './findings.js';
import { askAboutSpecialCases, unjudgedText } from './fitted-opinion.js';
import { maskedSecrets, readRequestSecrets, redactSecrets, runTestCommand } from './gates.js';
import { digestsOf } from './foundation.js';
import { writeProjectFile } from './generate.js';
import { collectEvidence, learnFromBuild } from './learn.js';
import {
  chooseLessons, kindOfStack, lessonsGiven, nameLessons, namesIn, readLessons, recommendStack, specLessons, specTopicText,
} from './lessons.js';
import { isProjectFile, listProjectFiles } from './projects.js';
import { INTAKE_SCHEMA, blueprintConfigMessages, intakeMessages } from './prompts.js';
import { clearForNewPlan, currentPlan } from './replan.js';
import { llmUsageForRun, notReviewedLabel, renderReadme, renderReport } from './report.js';
import { repairProject } from './repair.js';
import { reviewProject } from './review.js';
import { withRunCache } from './run-cache.js';
import { applicationStacks, buildUnits, requireStack, starterSource, writePlan, writeSpec } from './scratch.js';
import { listStacks } from './stacks.js';
import { newNoticeMemory } from './tests-notice.js';
import { checkSecrets, isGreen, verifyProject } from './verify.js';

/**
 * @typedef {import('../types.js').RunContext<BuildInput>} Ctx
 * @typedef {import('../types.js').BuildInput} BuildInput
 * @typedef {import('../types.js').BuildOutput} BuildOutput
 * @typedef {import('../types.js').BlueprintRecord} BlueprintRecord
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').CheckResult} CheckResult
 * @typedef {import('../types.js').Project} Project
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../types.js').Engine} Engine
 */

/** @param {Engine} engine */
export function registerBuildKind(engine) {
  engine.registerKind('build', buildHandler);
}

/** @param {string} request @returns {string} a short name from the first words of a request */
export function nameFromRequest(request) {
  const words = request
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !/^(the|and|for|with|that|this|build|make|create|want|need|please|website|app|application|software)$/i.test(w));
  return words.slice(0, 4).join(' ') || 'Project';
}

/**
 * @param {Ctx} runCtx
 * @param {BuildInput} input
 * @returns {Promise<BuildOutput>}
 */
export async function buildHandler(runCtx, input) {
  const ctx = withRunCache(runCtx);
  if (!input || typeof input.request !== 'string' || input.request.trim().length < 5) {
    throw new ValidationError('A build needs a "request" that describes what to build.');
  }
  if (input.request.length > 20_000) throw new ValidationError('The request is too long (limit: 20 000 characters).');
  const stored = getSetting(ctx.services.settings, 'builder.defaults');
  const options = {
    gates: { ...stored.gates, ...(input.gates ?? {}) },
    maxRepairRounds: input.limits?.maxRepairRounds ?? stored.maxRepairRounds,
    maxReviewRounds: input.limits?.maxReviewRounds ?? stored.maxReviewRounds,
    maxFiles: input.limits?.maxFiles ?? stored.maxFiles,
    research: input.research ?? stored.research,
  };

  if (input.kind === 'workflow') return buildWorkflow(ctx, input, options);
  if (input.kind === 'capability') {
    return buildFromScratch(ctx, input, input.name?.trim() || nameFromRequest(input.request), options, 'capability');
  }

  ctx.progress({ phase: 'intake', percent: 2, detail: 'choosing how to build' });
  const intake = await ctx.step('intake', () => decideMode(ctx, input));
  ctx.log('info', `mode: ${intake.mode}${intake.blueprint ? ` (${intake.blueprint})` : ''} — ${intake.reason}`);

  if (intake.mode === 'blueprint' && intake.blueprint) {
    const blueprint = ctx.services.blueprints.get(intake.blueprint);
    if (!blueprint) throw new ConfigError(`Blueprint "${intake.blueprint}" is not installed.`);
    return buildFromBlueprint(ctx, input, blueprint, intake.name, options);
  }
  return buildFromScratch(ctx, input, intake.name, options, 'app');
}

/**
 * @param {Ctx} ctx @param {BuildInput} input
 * @returns {Promise<{ mode: 'blueprint' | 'scratch', blueprint: string | null, name: string, reason: string }>}
 */
async function decideMode(ctx, input) {
  const fallbackName = input.name?.trim() || nameFromRequest(input.request);
  if (input.blueprint) {
    if (!ctx.services.blueprints.get(input.blueprint)) throw new ValidationError(`Unknown blueprint "${input.blueprint}".`);
    return { mode: 'blueprint', blueprint: input.blueprint, name: fallbackName, reason: 'blueprint requested explicitly' };
  }
  if (input.mode === 'scratch') return { mode: 'scratch', blueprint: null, name: fallbackName, reason: 'from-scratch build requested' };
  const match = ctx.services.blueprints.match(input.request);
  if (!match) {
    if (input.mode === 'blueprint') throw new ValidationError('No installed blueprint matches this request. Use mode "auto" or "scratch".');
    return { mode: 'scratch', blueprint: null, name: fallbackName, reason: 'no blueprint matches the request' };
  }
  const bp = match.blueprint.manifest;
  if (input.mode === 'blueprint') return { mode: 'blueprint', blueprint: bp.name, name: fallbackName, reason: `matched keywords: ${match.matched.join(', ')}` };
  // auto: let a model confirm the keyword match; without a model, trust a strong match.
  try {
    const { value } = await ctx.services.llm.completeJson({
      role: 'fast',
      messages: intakeMessages({ request: input.request, blueprint: { name: bp.name, title: bp.title, description: bp.description } }),
      schema: INTAKE_SCHEMA,
      schemaName: 'routing decision',
      purpose: 'build.intake',
      runId: ctx.runId,
      signal: ctx.signal,
      maxRepairs: 1,
    });
    const v = /** @type {{ useBlueprint: boolean, name: string, reason?: string }} */ (value);
    const name = input.name?.trim() || v.name.trim() || fallbackName;
    return v.useBlueprint
      ? { mode: 'blueprint', blueprint: bp.name, name, reason: v.reason ?? 'the request matches the blueprint' }
      : { mode: 'scratch', blueprint: null, name, reason: v.reason ?? 'the request needs something the blueprint does not provide' };
  } catch (err) {
    rethrowIfControl(err);
    if (err instanceof ConfigError || err instanceof LlmInvalidOutputError) {
      const strong = match.score >= 0.3;
      return {
        mode: strong ? 'blueprint' : 'scratch',
        blueprint: strong ? bp.name : null,
        name: fallbackName,
        reason: `decided by keywords (${match.matched.join(', ')}) because no model answered`,
      };
    }
    throw err;
  }
}

/**
 * @param {Ctx} ctx @param {string} key @param {string} title @param {string} body
 * @returns {Promise<{ approved: boolean, comment: string }>}
 */
async function approvalGate(ctx, key, title, body) {
  const answer = /** @type {{ approved: boolean, comment?: string }} */ (await ctx.human(key, { kind: 'approval', title, body }));
  return { approved: answer.approved === true, comment: answer.comment ?? '' };
}

/** @param {Spec} spec @returns {string} markdown */
function specMarkdown(spec) {
  return [
    `**${spec.title}** (stack: \`${spec.stack}\`)`,
    '',
    spec.summary,
    '',
    ...spec.features.flatMap((f) => [`**${f.id} ${f.title}** — ${f.description}`, ...f.acceptance.map((a) => `- ${a}`), '']),
    spec.assumptions.length ? `Assumptions:\n${spec.assumptions.map((a) => `- ${a}`).join('\n')}` : '',
    spec.nonGoals.length ? `\nNot included:\n${spec.nonGoals.map((a) => `- ${a}`).join('\n')}` : '',
  ].join('\n');
}

/* ─────────────────────────────────── from scratch ─────────────────────────────────── */

/** The status of a project that passed every check but the one for which a browser is needed. */
const PAGES_NOT_TRIED_LABEL = 'Checks passed, pages not tried in a browser';
const lowerFirst = (/** @type {string} */ text) => `${text[0].toLowerCase()}${text.slice(1)}`;

/** @typedef {{ gates: Required<import('../types.js').BuildGates>, maxRepairRounds: number, maxReviewRounds: number, maxFiles: number, research: string }} Options */

/**
 * What is decided before anything is planned.
 * @typedef {object} Prepared
 * @property {boolean} isCapability
 * @property {string[]} credentials in the request
 * @property {string[]} doubtful values in the request that only look like credentials
 * @property {string[]} known everything of the request that has to be masked
 * @property {Spec} spec
 * @property {import('./stacks.js').Stack} stack
 * @property {ReturnType<typeof kindOfStack>} kindOfSoftware
 * @property {import('../lessons/match.js').LessonMatch[]} lessons
 * @property {Project} project
 */

/**
 * What a way of building hands over: a project with all its files, and how they came about.
 * @typedef {object} Built
 * @property {Ctx} ctx the context for everything that follows; its keys belong to the plan that was carried out
 * @property {import('./generate.js').BuildEnv} env with the plan of all files
 * @property {Awaited<ReturnType<typeof buildUnits>>['files']} files
 * @property {Awaited<ReturnType<typeof buildUnits>>['units']} units
 * @property {{ rounds: number, reverted: number }} repair
 * @property {Awaited<ReturnType<typeof reviewProject>>} review its `verify` is the last result of all checks
 * @property {import('./learn.js').Incident[]} incidents what went wrong on the way, solved or not
 * @property {string[]} notes for the report
 * @property {string[]} problems changes that could not be undone
 */

/**
 * @param {Ctx} ctx @param {BuildInput} input @param {string} name @param {Options} options
 * @param {'app' | 'capability'} kind
 * @returns {Promise<BuildOutput>}
 */
async function buildFromScratch(ctx, input, name, options, kind) {
  const prepared = await prepare(ctx, input, name, options, kind);
  return finish(input, options, prepared, await buildAtOnce(ctx, prepared, options));
}

/**
 * From the request to an empty project: research, lessons, specification, stack.
 * @param {Ctx} ctx @param {BuildInput} input @param {string} name @param {Options} options
 * @param {'app' | 'capability'} kind
 * @returns {Promise<Prepared>}
 */
async function prepare(ctx, input, name, options, kind) {
  const { services } = ctx;
  const isCapability = kind === 'capability';
  /** Credentials in the person's own words. They must not turn up in the project, whatever they are called there. */
  const { secrets: credentials, doubtful, masked: known } = readRequestSecrets(input.request);
  const request = isCapability
    ? `Build a capability (a tool) for AutoForge, to be called by its workflows, agents and builds.\n\n${input.request}`
    : input.request;
  const stacks = isCapability ? ['forge-capability'] : applicationStacks(ctx);

  // Background knowledge: what the research base already knows (cheap), or a full research run when asked.
  const research = await ctx.step('research', async () => {
    if (options.research === 'off') return '';
    try {
      // Without a named collection the search leaves out the copies of the lessons. They have a way of their own into a
      // build, whole and subject to the settings.
      const hits = services.research.search(input.request.slice(0, 300), { limit: 4 });
      return hits.map((h) => `[${h.title}] ${h.text.slice(0, 700)}`).join('\n\n');
    } catch (err) {
      rethrowIfControl(err);
      return '';
    }
  });
  let notes = research;
  if (options.research === 'on' && services.engine.hasKind('research')) {
    const out = /** @type {{ answerMd?: string }} */ (
      await ctx.child('research', { kind: 'research', title: `Research for: ${name}`, input: { question: `What should be known to build this well? ${input.request.slice(0, 600)}`, depth: 'quick' } })
    );
    notes = [out?.answerMd ?? '', research].filter(Boolean).join('\n\n');
  }

  ctx.progress({ phase: 'specify', percent: 6, detail: 'writing the specification' });
  const early = readLessons(ctx, await chooseLessons(ctx, 'lessons:request', {
    // The kind is passed on only when it is certain: what an application becomes is decided by the specification.
    text: input.request, ...(isCapability ? { kind: 'capability' } : {}),
  }));
  const specOptions = {
    stacks,
    lessons: specLessons(early),
    recommendation: recommendStack(early, input.request, listStacks(starterSource(services)).filter((s) => stacks.includes(s.id))),
  };
  /** The names of the lessons are kept with the step that used them. @param {{ feedback?: string, salt?: string }} [more] @returns {Promise<Spec & { given?: import('./lessons.js').LessonName[] }>} */
  const specify = async (more) => ({ ...await writeSpec(ctx, request, { research: notes, ...more, ...specOptions }), given: namesIn(specOptions.lessons, early) });
  let { given: _given, ...spec } = await ctx.step('spec', () => specify());
  if (options.gates.spec) {
    let gate = await approvalGate(ctx, 'gate:spec', `Approve the specification for "${spec.title}"?`, specMarkdown(spec));
    if (!gate.approved && gate.comment.trim()) {
      const comment = gate.comment;
      ({ given: _given, ...spec } = await ctx.step('spec:revised', () => specify({ feedback: comment, salt: 'revised' })));
      gate = await approvalGate(ctx, 'gate:spec:2', `Approve the revised specification for "${spec.title}"?`, specMarkdown(spec));
    }
    if (!gate.approved) throw new ForgeError('The specification was not approved, so the build was stopped.', { code: 'E_REJECTED' });
  }
  const stack = requireStack(spec.stack, starterSource(services));
  // Now it is known what is built, so the lessons are chosen again, for this kind of software.
  const kindOfSoftware = kindOfStack(stack);
  const lessons = readLessons(ctx, await chooseLessons(ctx, 'lessons:spec', {
    text: specTopicText(spec), kind: kindOfSoftware, without: stack.implementsLessons,
  }));
  if (lessons.length > 0) ctx.log('info', `lessons from earlier projects that fit this build: ${lessons.map(({ lesson }) => lesson.id).join(', ')}`);

  const project = /** @type {Project} */ (
    await ctx.step('project', () => services.projects.create({ name: input.name?.trim() || spec.title, kind, request: input.request, stack: stack.id, runId: ctx.runId }))
  );
  ctx.setProject(project.id);
  ctx.event('artifact', `project directory: ${project.dir}`, { projectId: project.id, dir: project.dir });
  return { isCapability, credentials, doubtful, known, spec, stack, kindOfSoftware, lessons, project };
}

/**
 * Build the whole project from one plan: plan, files, checks, repair, review.
 * @param {Ctx} ctx @param {Prepared} prepared @param {Options} options
 * @returns {Promise<Built>}
 */
async function buildAtOnce(ctx, { credentials, doubtful, known, spec, stack, lessons, project }, options) {
  const { services } = ctx;
  // From here on everything rests on the plan. When an earlier one made this build crash, a new one is asked for.
  const planned = currentPlan(ctx);
  ctx = planned.ctx;
  ctx.progress({ phase: 'plan', percent: 12, detail: 'planning the files' });
  const plan = await ctx.step('plan', () => writePlan(ctx, spec, stack, { maxFiles: options.maxFiles, failed: planned.failed }));
  if (options.gates.plan) {
    const body = [plan.overview, '', ...plan.files.map((f) => `- \`${f.path}\` (${f.kind}) — ${f.purpose}`)].join('\n');
    const gate = await approvalGate(ctx, 'gate:plan', `Approve the plan for "${spec.title}" (${plan.files.length} files)?`, body);
    if (!gate.approved) throw new ForgeError('The plan was not approved, so the build was stopped.', { code: 'E_REJECTED' });
  }

  const scaffolded = await planned.guard(() => ctx.step('scaffold', async () => {
    if (planned.isNew) await clearForNewPlan(project.dir, ctx.signal);
    const files = stack.scaffold({ name: project.name, slug: project.slug, spec });
    for (const [rel, content] of Object.entries(files)) writeProjectFile(project.dir, rel, content);
    // The specification may repeat a key that was pasted into the request; the project must not carry it on.
    writeProjectFile(project.dir, 'forge.spec.json', redactSecrets(`${JSON.stringify({ spec, plan }, null, 2)}\n`, { known }));
    await checkpoint(project.dir, 'scaffold', ctx.signal);
    return { foundation: stack.foundation ? digestsOf(files) : null };
  }));

  // Before a model writes the first file: afterwards the project could answer whatever a model wants.
  const look = scaffolded.foundation ? await ctx.step('browser', () => lookForBrowser(ctx, project.dir)) : { looked: false, browser: null };

  /** @type {import('./generate.js').BuildEnv} */
  const env = {
    llm: services.llm,
    runId: ctx.runId,
    signal: ctx.signal,
    projectDir: project.dir,
    spec,
    plan,
    stack,
    foundation: scaffolded.foundation ?? undefined,
    originals: scaffolded.foundation ? stack.scaffold({ name: project.name, slug: project.slug, spec }) : undefined,
    lessons,
    known: new Set([...plan.files.map((f) => f.path), ...stack.scaffolded, ...Object.keys(scaffolded.foundation ?? {})]),
    log: (level, message, data) => ctx.log(level, message, data),
    secrets: credentials,
    doubtful,
    notice: newNoticeMemory(),
    browser: look.looked ? look.browser : undefined,
  };

  const generation = await planned.guard(() => buildUnits(ctx, env));
  await ctx.step('checkpoint:generated', async () => (await checkpoint(project.dir, 'generated', ctx.signal)) ?? '');

  ctx.progress({ phase: 'verify', percent: 78, detail: 'running every check' });
  const first = await ctx.step('verify:initial', () => verifyProject(env));
  ctx.log('info', `verification: ${isGreen(first) ? 'all checks pass' : `score ${first.score}, ${first.failures.length} failure(s)`}`);
  const repaired = isGreen(first) ? { verify: first, rounds: 0, reverted: 0, problems: [], incidents: [], notes: [] } : await repairProject(ctx, env, first, { maxRounds: options.maxRepairRounds });

  ctx.progress({ phase: 'review', percent: 88, detail: 'independent review' });
  const review = options.maxReviewRounds > 0 ? await reviewProject(ctx, env, repaired.verify, { maxRounds: options.maxReviewRounds }) : { verify: repaired.verify, issues: [], fixed: [], abstained: true, reason: 'the review is switched off for this build (0 review rounds)', unseen: [], problems: [], incidents: [], verdicts: 0 };

  return {
    ctx, env, files: generation.files, units: generation.units, repair: { rounds: repaired.rounds, reverted: repaired.reverted }, review,
    incidents: [...generation.incidents, ...repaired.incidents, ...review.incidents], notes: repaired.notes,
    problems: [...repaired.problems, ...review.problems],
  };
}

/**
 * @param {Ctx} ctx @param {string} projectDir
 * @returns {Promise<{ looked: boolean, browser: string | null }>} `looked`: false when the project has no tests that
 *   open pages, or could not say; then a skipped test counts as a problem, like in every other project
 */
async function lookForBrowser(ctx, projectDir) {
  try {
    const browser = await findProjectBrowser(projectDir, ctx.signal);
    if (browser === undefined) return { looked: false, browser: null };
    ctx.log(browser ? 'info' : 'warn', browser ? `the tests open pages in ${browser}` : `the pages of this project are not tried in a browser: ${PAGES_NOT_TRIED}`);
    return { looked: true, browser };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    ctx.log('warn', err.message);
    return { looked: false, browser: null };
  }
}

/**
 * The last checks, the outcome, installing a capability, lessons, README and report.
 * @param {BuildInput} input @param {Options} options @param {Prepared} prepared @param {Built} built
 * @returns {Promise<BuildOutput>}
 */
async function finish(input, options, prepared, built) {
  const { isCapability, credentials, known, spec, stack, kindOfSoftware, project } = prepared;
  const { ctx, env, review, incidents, problems: undoProblems } = built;
  const { plan } = env;
  const { services } = ctx;
  ctx.progress({ phase: 'package', percent: 95, detail: 'running every check once more' });
  // Special cases that nobody could judge before, and those that a fix of the review has brought in.
  await askAboutSpecialCases(ctx, env);
  const final = await ctx.step('verify:final', () => verifyProject(env));

  // Checks only find what they look for. A serious defect that the reviewer pointed out in the code and that nobody
  // could fix is reason enough not to call the project verified, and not to install it.
  const openFindings = review.issues.filter(isBlocking);
  // A change that could not be undone leaves the project in a state that nobody intended, whatever the checks say.
  let status = /** @type {'verified' | 'unverified'} */ (
    final.ok && undoProblems.length === 0 && openFindings.length === 0 ? 'verified' : 'unverified');
  /** Why a project that passed every check is not verified; '' when there is no such reason. */
  let reason = openFindings.length === 0 ? '' : `the independent review found ${openFindings.length === 1 ? 'a serious defect that was' : `${openFindings.length} serious defects that were`} not resolved: `
    + openFindings.slice(0, 3).map((i) => `${i.title} (\`${i.file}\`)`).join('; ');
  /** Why nobody knows whether the pages work, when that is all that is missing. */
  const pagesNotTried = !final.ok && isGreen(final) && undoProblems.length === 0 && openFindings.length === 0 ? PAGES_NOT_TRIED : '';
  if (pagesNotTried) reason = `its pages were not tried in a browser (${pagesNotTried})`;
  /** Checks alone are not what "verified" promises to somebody who relies on it, so it is said wherever the status is. */
  const written = plan.files.filter((f) => f.kind !== 'test' && f.kind !== 'doc').map((f) => f.path);
  const unseen = review.abstained ? [] : review.unseen.filter((file) => written.includes(file));
  const unjudged = unjudgedText(env);
  const notReviewed = [
    review.abstained ? review.reason || 'the reviewing model gave no usable answer' : '',
    unseen.length > 0 ? `the reviewing model has not seen ${unseen.slice(0, 5).map((file) => `\`${file}\``).join(', ')}${
      unseen.length > 5 ? ` and ${unseen.length - 5} more` : ''} (${review.reason || 'it gave no usable answer'})` : '',
    unjudged,
  ].filter(Boolean).join('; ');
  /** Set when there was a review, but not of everything. */
  const reviewGap = notReviewed && !review.abstained ? { files: unseen.length, of: written.length } : undefined;
  const label = notReviewedLabel(reviewGap);
  /** Who switches the review off has decided that; a review that could not take place is something else. */
  const lacksReview = notReviewed !== '' && (options.maxReviewRounds > 0 || unjudged !== '');
  /** @type {string[]} */
  const notes2 = undoProblems.map((problem) => `A rejected change is still in the project. ${problem}`);
  notes2.push(...built.notes, ...(final.notes ?? []));
  const todo = credentials.length === 0 ? [] : [
    `Your request contains a password or key (${maskedSecrets(credentials)}). It does not belong into the project, because that is passed on. Put it into the settings file by hand (usually \`.env\`, or an environment variable).`,
  ];
  /** The README names the outcome, so it is written only when the outcome is known. */
  const writeReadme = () => writeProjectFile(
    project.dir, 'README.md', redactSecrets(renderReadme({ spec, plan, stack, verified: status === 'verified', reason, notReviewed, reviewGap }), { known }),
  );
  /** @type {BuildOutput['capability']} */
  let capability;
  if (isCapability && status !== 'verified' && input.install !== false) {
    notes2.push('The capability was NOT installed, because it is not verified. Read what is open in this report. If you '
      + 'accept it, add it yourself: open the project in the dashboard and choose "Add to AutoForge as a capability".');
  }
  if (isCapability && status === 'verified' && lacksReview && input.install !== false) {
    notes2.push(`The capability was NOT installed by itself, because ${reviewGap ? 'not all of its code was reviewed' : 'its code was not reviewed'}: ${notReviewed}. Read it. If you accept it, open the `
      + 'project in the dashboard and choose "Add to AutoForge as a capability", or build it again when a reviewing model is available.');
  }
  if (isCapability && status === 'verified' && !lacksReview && input.install !== false) {
    // Incorporate what was built: the capability goes through the same validation pipeline as any other install.
    const installed = await ctx.step('install', async () => {
      try {
        writeReadme(); // the installed copy gets it too
        // Never with `replace`: a build must not push aside a capability that came from somewhere else.
        const record = await services.capabilities.installFromDir(project.dir, { origin: { projectId: project.id, runId: ctx.runId }, signal: ctx.signal });
        const switchedOff = record.validation?.checks?.find((check) => check.name === 'automatic workflows');
        return { ok: true, name: record.name, version: record.version, problem: '', notice: switchedOff?.detail ?? '' };
      } catch (err) {
        rethrowIfControl(err);
        return { ok: false, name: '', version: '', problem: err instanceof Error ? err.message : String(err), notice: '' };
      }
    });
    if (installed.ok) {
      capability = { name: installed.name, version: installed.version, installed: true };
      notes2.push(`Installed as capability \`${installed.name}\` version ${installed.version}; its tools are now available to workflows, agents and builds.`);
      if (installed.notice) notes2.push(installed.notice);
    } else {
      status = 'unverified';
      reason = `it could not be installed: ${installed.problem}`;
      notes2.push(`The capability could not be installed: ${installed.problem}`);
    }
  }
  if (status === 'verified' && options.gates.release) {
    const gate = await approvalGate(ctx, 'gate:release', `Release "${spec.title}"?`, `Every check passed${notReviewed ? `, but ${reviewGap ? 'not all of the code was reviewed' : 'the code was not reviewed'} (${notReviewed})` : ''}. The project is in \`${project.dir}\`.`);
    if (!gate.approved) {
      status = 'unverified';
      reason = 'a person did not approve the release';
      notes2.push(`Release was not approved by a person${gate.comment ? `: ${gate.comment}` : ''}.`);
    }
  }

  const given = lessonsGiven(ctx);
  const learned = await learnFromBuild(ctx, {
    evidence: collectEvidence({
      incidents,
      issues: review.issues,
      verify: final,
      files: plan.files,
      secrets: known,
    }),
    given,
    kind: kindOfSoftware,
    projectId: project.id,
    secrets: known,
  });

  return ctx.step('package', async () => {
    writeReadme();
    const usage = llmUsageForRun(services.db, ctx.runId);
    const knownIssues = [
      ...(pagesNotTried ? [`${PAGES_NOT_TRIED_LABEL}: ${pagesNotTried}`] : []),
      ...(pagesNotTried && lacksReview ? [`${reviewGap ? 'Not all of the code' : 'The code'} was ${reviewGap ? '' : 'not '}reviewed: ${notReviewed}`] : []),
      ...(status === 'verified' && lacksReview ? [`${label}: ${notReviewed}`] : []),
      ...undoProblems,
      ...final.failures.slice(0, 8).map((f) => `[${f.check}] ${f.title}`),
      ...review.issues.filter((i) => i.severity !== 'low' && i.confirmed && !i.resolved && i.end !== 'dismissed')
        .map((i) => `Review (${i.severity}) in ${i.file}: ${i.title} (${endOfFinding(i)})`),
    ];
    const howToRun = stack.run
      ? `\`\`\`bash\ncd "${project.dir}"\nnpm start\n\`\`\`\n\nThen open http://localhost:${stack.run.defaultPort} .`
      : isCapability
        ? 'This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.'
        : `\`\`\`bash\ncd "${project.dir}"\nnode ${stack.cliSmoke ? stack.cliSmoke.args.join(' ') : 'bin/cli.js --help'}\n\`\`\``;
    const reportFile = 'FORGE_REPORT.md';
    writeProjectFile(
      project.dir,
      reportFile,
      renderReport({
        title: spec.title,
        request: input.request,
        mode: 'scratch',
        stack: stack.id,
        foundation: stack.foundation ? stack.title : undefined,
        lessons: {
          given,
          builtIn: { name: stack.title, lessons: nameLessons(services, stack.implementsLessons ?? []) },
          learned,
        },
        status,
        reason,
        notReviewed,
        reviewGap,
        secrets: known,
        verify: final,
        files: built.files,
        units: built.units,
        repair: built.repair,
        review,
        changedTests: incidents.filter((i) => i.kind === 'test rewritten'),
        addedTests: plan.files.filter((f) => /\.functions\.test\.js$/.test(f.path)).map((f) => ({ path: f.path, purpose: f.purpose })),
        usage,
        todo,
        knownIssues,
        notes: notes2,
        howToRun,
        finishedAt: services.clock.now(),
      }),
    );
    await checkpoint(project.dir, 'packaged', ctx.signal);
    services.projects.update(project.id, {
      status,
      lastRunId: ctx.runId,
      summary: {
        description: spec.summary,
        mode: 'scratch',
        features: spec.features.map((f) => f.title),
        files: plan.files.length,
        verify: { ok: final.ok, testsPassed: final.testsPassed, testsFailed: final.testsFailed, checks: final.checks.map((c) => ({ name: c.name, ok: c.ok, skipped: c.skipped })) },
        run: stack.run ? { ...stack.run } : null,
        ...(notReviewed ? { notReviewed, ...(reviewGap ? { reviewGap } : {}) } : {}),
        ...(pagesNotTried ? { pagesNotTried } : {}),
        todo,
        knownIssues,
        models: usage.models,
        llmCalls: usage.calls,
        reportFile,
      },
    });
    ctx.progress({ phase: 'done', percent: 100, detail: pagesNotTried ? lowerFirst(PAGES_NOT_TRIED_LABEL) : status === 'verified' && notReviewed ? lowerFirst(label) : status });
    /** @type {BuildOutput} */
    const output = { projectId: project.id, projectDir: project.dir, status, mode: 'scratch', verify: final, reportFile: path.join(project.dir, reportFile) };
    if (notReviewed) output.notReviewed = notReviewed;
    if (pagesNotTried) output.pagesNotTried = pagesNotTried;
    if (capability) output.capability = capability;
    return output;
  });
}

/* ─────────────────────────────────── workflow definitions ─────────────────────────────────── */

/**
 * kind "workflow": have a model write a workflow definition, validate it, and save it. A definition with a
 * schedule, webhook or event trigger is saved disabled until a person enables it.
 * @param {Ctx} ctx @param {BuildInput} input
 * @param {{ gates: Required<import('../types.js').BuildGates> }} options
 * @returns {Promise<BuildOutput>}
 */
async function buildWorkflow(ctx, input, options) {
  const { services } = ctx;
  ctx.progress({ phase: 'workflow', percent: 20, detail: 'writing the workflow definition' });
  const generated = await ctx.step('workflow:generate', async () => {
    const { generateWorkflow } = await import('../workflows/generate.js');
    return generateWorkflow({
      llm: services.llm,
      description: input.request,
      tools: services.tools.list(),
      workflows: services.workflows.list().map((w) => w.id),
      signal: ctx.signal,
      runId: ctx.runId,
    });
  });
  const definition = generated.definition;
  if (options.gates.release) {
    const gate = await approvalGate(ctx, 'gate:release', `Save the workflow "${definition.name}"?`, `\`\`\`json\n${JSON.stringify(definition, null, 2)}\n\`\`\``);
    if (!gate.approved) throw new ForgeError('The workflow was not approved, so it was not saved.', { code: 'E_REJECTED' });
  }
  const automatic = (definition.triggers ?? []).some((t) => t.type !== 'manual');
  const record = await ctx.step('workflow:save', () => services.workflows.save(definition, { origin: { runId: ctx.runId }, enabled: !automatic }));
  ctx.log('info', `saved workflow "${record.id}"${automatic ? ' (disabled: it has automatic triggers; enable it when you are ready)' : ''}`);
  ctx.progress({ phase: 'done', percent: 100, detail: 'saved' });
  return { projectId: '', projectDir: '', status: 'verified', mode: 'scratch', verify: null, reportFile: '', workflowId: record.id };
}

/* ─────────────────────────────────── from a blueprint ─────────────────────────────────── */

/**
 * Blank generated values at "noInvent" paths unless they come from the person or appear in the request.
 * Supports `*` for "every element of an array".
 * @param {any} config @param {string[]} paths @param {string} request @param {unknown} provided
 * @returns {string[]} paths that were blanked
 */
export function enforceNoInvent(config, paths, request, provided) {
  const text = request.toLowerCase().replace(/\s+/g, ' ');
  const digits = request.replace(/\D+/g, ' ');
  /** @type {string[]} */
  const blanked = [];
  /** @param {unknown} value @returns {boolean} */
  const stated = (value) => {
    if (typeof value === 'number') return new RegExp(`(^|\\D)${String(value).replace('.', '\\.')}(\\D|$)`).test(request);
    const s = String(value).trim().toLowerCase().replace(/\s+/g, ' ');
    if (s === '') return true;
    const d = s.replace(/\D/g, '');
    if (d.length >= 7 && d.length >= s.replace(/[\s()+.-]/g, '').length - 1) {
      // Phone-like: accept when the request contains the national number (models often add or reformat a country code).
      return digits.replace(/ /g, '').includes(d.slice(-Math.min(d.length, 10)));
    }
    return text.includes(s);
  };
  /** @param {any} node @param {string[]} parts @param {string} trail @param {unknown} given */
  const walk = (node, parts, trail, given) => {
    if (node === null || typeof node !== 'object') return;
    const [head, ...rest] = parts;
    if (head === '*') {
      if (Array.isArray(node)) node.forEach((item, i) => walk(item, rest, `${trail}${i}.`, Array.isArray(given) ? given[i] : undefined));
      return;
    }
    if (!Object.hasOwn(node, head)) return;
    const givenChild = isPlainObject(given) ? given[head] : undefined;
    if (rest.length > 0) {
      walk(node[head], rest, `${trail}${head}.`, givenChild);
      return;
    }
    if (givenChild !== undefined) return; // supplied by the person
    const value = node[head];
    if (Array.isArray(value)) {
      if (value.length > 0) {
        node[head] = [];
        blanked.push(`${trail}${head}`);
      }
    } else if (typeof value === 'number') {
      if (!stated(value)) {
        node[head] = null;
        blanked.push(`${trail}${head}`);
      }
    } else if (typeof value === 'string' && value.trim() !== '' && !stated(value)) {
      node[head] = '';
      blanked.push(`${trail}${head}`);
    }
  };
  for (const p of paths) walk(config, p.split('.'), '', provided);
  return blanked;
}

/**
 * Blank `values` in every text of a configuration.
 * @param {any} node changed in place @param {string[]} values
 * @returns {boolean} whether something was found
 */
function removeValues(node, values) {
  if (node === null || typeof node !== 'object') return false;
  let found = false;
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && values.some((secret) => value.includes(secret))) {
      node[key] = '';
      found = true;
    } else if (removeValues(value, values)) found = true;
  }
  return found;
}

/**
 * Run a blueprint's verification commands. At least one of them has to run tests that can be counted. A script of
 * package.json is taken apart, and its commands run in their order, so that a build step comes before the tests that
 * need it; those that run tests go through the guarded runner. A script that needs a shell runs as it is written.
 * @param {BlueprintRecord} blueprint @param {string} projectDir @param {AbortSignal} signal
 * @param {string[]} [knownSecrets] credentials from the request
 * @param {string[]} [doubtful] other generated-looking values of the request
 * @returns {Promise<VerifyResult>}
 */
export async function verifyBlueprintProject(blueprint, projectDir, signal, knownSecrets = [], doubtful = []) {
  /** @type {CheckResult[]} */
  const checks = [];
  /** @type {import('../types.js').Failure[]} */
  const failures = [];
  /** @type {string[]} */
  const notes = [];
  let testsPassed = null;
  let testsFailed = null;
  for (const spec of blueprint.manifest.verify) {
    const options = { timeoutMs: spec.timeoutMs ?? 300_000, signal };
    const steps = resolveCommand(projectDir, spec);
    /** @type {CheckResult} */
    const check = { name: spec.name, ok: true, skipped: false, exitCode: 0, timedOut: false, durationMs: 0, output: '' };
    let asWritten = steps === null;
    for (const step of steps ?? [{ kind: /** @type {const} */ ('run'), cmd: spec.cmd, args: spec.args, env: spec.env ?? {} }]) {
      if (step.kind === 'test') {
        // An exit code of 0 proves nothing for a test run: no test may have matched, or all may have been skipped.
        const run = await runTestCommand(projectDir, step.args, { ...options, env: step.env });
        const { summary } = run;
        notes.push(...run.notes);
        testsPassed = (testsPassed ?? 0) + summary.pass;
        testsFailed = (testsFailed ?? 0) + summary.fail + summary.cancelled;
        for (const f of summary.failures.slice(0, 10)) failures.push({ check: spec.name, title: f.name, detail: `${f.file}${f.line ? `:${f.line}` : ''}\n${f.error}`, files: f.file ? [f.file] : [] });
        if (!run.ok && summary.failures.length === 0) {
          failures.push({ check: spec.name, title: run.problems.join('; '), detail: run.output.slice(-2500), files: [] });
        }
        check.durationMs += run.durationMs;
        if (!run.ok) Object.assign(check, { ok: false, exitCode: run.exitCode, timedOut: run.timedOut, output: trimLog(`${run.problems.join('\n')}\n\n${run.output}`, 3000) });
      } else {
        const res = await runCommand({
          ...options, env: step.env, cmd: step.cmd === 'node' ? process.execPath : step.cmd, args: step.args, cwd: projectDir, maxOutputBytes: 600_000,
        });
        // Tests may run here too, without the guard. What their runner prints is all there is to go by.
        const count = readCount(res.output);
        const vacuous = count !== null && (count.fail > 0 || count.skipped > 0);
        if (count) {
          asWritten = true;
          testsPassed = (testsPassed ?? 0) + count.pass;
          testsFailed = (testsFailed ?? 0) + count.fail;
        }
        const ok = res.code === 0 && !res.timedOut && !vacuous;
        const shown = [step.cmd, ...step.args].join(' ').slice(0, 120);
        if (!ok) {
          const title = res.spawnFailed ? `could not start "${step.cmd}"` : vacuous && res.code === 0 ? `"${shown}" reports ${count.fail} failed and ${count.skipped} skipped test(s)`
            : `"${spec.name}" failed`;
          failures.push({ check: spec.name, title, detail: `${shown}\n${trimLog(res.output, 2500)}`, files: [] });
        }
        check.durationMs += res.durationMs;
        if (!ok) Object.assign(check, { ok, exitCode: res.code, timedOut: res.timedOut, output: trimLog(res.output, 3000) });
      }
      if (!check.ok) break; // as with `&&`
    }
    if (asWritten) {
      notes.push(`The check "${spec.name}" ran as written (${[spec.cmd, ...spec.args].join(' ').slice(0, 120)}): its result is the exit code and what its runner printed, without the guard against tests that never ran.`);
      if (check.ok) check.output = 'ran as written';
    }
    checks.push(check);
  }
  // Judged on its own: a blueprint without verify commands stays unverified even when this passes.
  const hasCommands = checks.length > 0;
  if (hasCommands && !testsPassed && checks.every((c) => c.ok)) {
    const title = 'no test run could be counted';
    const detail = 'None of the verify commands of this blueprint runs tests in a way that shows how many passed. Use '
      + '"node --test <files>", or "npm test" with such a command as the "test" script in package.json.';
    checks.push({ name: 'counted tests', ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: detail, reason: title });
    failures.push({ check: 'counted tests', title, detail, files: [] });
  }
  const secrets = checkSecrets(projectDir, await listProjectFiles(projectDir), knownSecrets, doubtful);
  checks.push(secrets.check);
  failures.push(...secrets.failures);
  notes.push(...secrets.notes);
  const ok = hasCommands && checks.every((c) => c.ok);
  return { ok, checks, testsPassed, testsFailed, failures, notes, score: ok ? 1 : checks.filter((c) => c.ok).length / Math.max(1, checks.length + 1) };
}

/**
 * @param {Ctx} ctx @param {BuildInput} input @param {BlueprintRecord} blueprint @param {string} name
 * @param {{ gates: Required<import('../types.js').BuildGates> }} options
 * @returns {Promise<BuildOutput>}
 */
async function buildFromBlueprint(ctx, input, blueprint, name, options) {
  const { services } = ctx;
  const manifest = blueprint.manifest;
  const templateDir = path.resolve(blueprint.dir, manifest.templateDir);
  const { secrets: credentials, doubtful, masked: known } = readRequestSecrets(input.request);

  const project = /** @type {Project} */ (
    await ctx.step('project', () => services.projects.create({ name, kind: 'app', request: input.request, blueprint: manifest.name, runId: ctx.runId }))
  );
  ctx.setProject(project.id);
  ctx.event('artifact', `project directory: ${project.dir}`, { projectId: project.id, dir: project.dir });

  ctx.progress({ phase: 'copy', percent: 10, detail: `copying the ${manifest.title} blueprint` });
  await ctx.step('copy', async () => {
    await copyDir(templateDir, project.dir, { filter: isProjectFile });
    return true;
  });
  const configPath = resolveInside(project.dir, manifest.configFile);
  const defaults = safeJsonParse(fs.readFileSync(path.join(templateDir, manifest.configFile), 'utf8'), {});

  ctx.progress({ phase: 'customise', percent: 25, detail: 'writing the configuration' });
  const generated = await ctx.step('config', async () => {
    /** @type {string[]} */
    const notes = [];
    /** @type {string[]} */
    const todo = [];
    /** @type {unknown} */
    let config = null;
    try {
      const { value } = await services.llm.completeJson({
        role: 'plan',
        messages: blueprintConfigMessages({ request: input.request, guidance: manifest.customization.guidance, schema: manifest.configSchema, defaults, provided: input.config }),
        schema: manifest.configSchema,
        schemaName: 'configuration',
        purpose: 'build.blueprint-config',
        runId: ctx.runId,
        signal: ctx.signal,
        maxTokens: 8000,
      });
      config = value;
    } catch (err) {
      rethrowIfControl(err);
      if (err instanceof ConfigError) notes.push('No model is configured, so the blueprint was set up with its sample content. Edit the configuration file to describe your business.');
      else if (err instanceof LlmInvalidOutputError) notes.push('The model did not produce a valid configuration, so the blueprint keeps its sample content. Edit the configuration file by hand.');
      else throw err;
    }
    let usedDefaults = config === null;
    let final = config === null ? structuredClone(defaults) : config;
    /** @type {Set<string>} */
    const mentioned = new Set();
    if (config !== null) {
      const blanked = enforceNoInvent(final, manifest.customization.noInvent ?? [], input.request, input.config);
      for (const p of blanked) {
        mentioned.add(p);
        todo.push(`Fill in \`${p}\` in \`${manifest.configFile}\` (it was not stated in the request, so it was left empty rather than invented).`);
      }
    }
    if (input.config && isPlainObject(input.config)) final = deepMerge(/** @type {Record<string, unknown>} */ (final), input.config);
    // Facts only the person knows (address, phone, opening hours) stay empty unless they were given: say so, or the
    // site goes live without a way to reach the business.
    if (!usedDefaults) {
      for (const p of manifest.customization.noInvent ?? []) {
        if (p.includes('*') || mentioned.has(p)) continue;
        const value = getPath(final, p);
        if (value === '' || value === null || value === undefined) {
          todo.push(`Fill in \`${p}\` in \`${manifest.configFile}\` if it applies (it was not in the request, so it is empty).`);
        }
      }
    }
    if (removeValues(final, credentials)) {
      todo.push(`Your request contains a password or key (${maskedSecrets(credentials)}). It was left out of \`${manifest.configFile}\`, because that file is passed on with the project. Set it where the documentation of the project says (usually \`.env\`).`);
    }
    const check = validate(manifest.configSchema, final);
    if (!check.ok) {
      notes.push(`The generated configuration was invalid (${check.errors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join('; ')}); the sample content was kept.`);
      final = isPlainObject(input.config) ? deepMerge(structuredClone(defaults), input.config) : structuredClone(defaults);
      usedDefaults = true;
    }
    return { config: final, usedDefaults, notes, todo };
  });
  fs.writeFileSync(configPath, `${JSON.stringify(generated.config, null, 2)}\n`, 'utf8');

  ctx.progress({ phase: 'verify', percent: 55, detail: 'running the blueprint checks' });
  let verify = await ctx.step('verify:1', () => verifyBlueprintProject(blueprint, project.dir, ctx.signal, credentials, doubtful));
  const notes = [...generated.notes];
  let usedDefaults = generated.usedDefaults;
  if (!verify.ok && !generated.usedDefaults) {
    // The customised configuration broke something: fall back to the tested sample content plus the person's own values.
    const failed = verify.failures.slice(0, 3).map((f) => `[${f.check}] ${f.title}`);
    ctx.log('warn', `the customised configuration failed verification (${failed.join('; ') || 'no details'}); falling back to the sample content`);
    // Kept next to the real file: the texts are usually fine, and the person can copy what they like.
    const rejectedFile = manifest.configFile.replace(/(\.json)?$/i, '.rejected.json');
    fs.writeFileSync(resolveInside(project.dir, rejectedFile), redactSecrets(`${JSON.stringify(generated.config, null, 2)}\n`, { known }), 'utf8');
    const fallback = isPlainObject(input.config) ? deepMerge(structuredClone(defaults), input.config) : structuredClone(defaults);
    fs.writeFileSync(configPath, `${JSON.stringify(fallback, null, 2)}\n`, 'utf8');
    verify = await ctx.step('verify:2', () => verifyBlueprintProject(blueprint, project.dir, ctx.signal, credentials, doubtful));
    notes.push(`The generated configuration made a check fail (${failed.join('; ') || 'see the run log'}), so the sample content was restored. `
      + `The generated version is kept in \`${rejectedFile}\`; copy what you like from it into \`${manifest.configFile}\`.`);
    usedDefaults = true;
  }

  notes.push(...(verify.notes ?? []));
  let status = /** @type {'verified' | 'unverified'} */ (verify.ok ? 'verified' : 'unverified');
  let reason = '';
  if (status === 'verified' && options.gates.release) {
    const gate = await approvalGate(ctx, 'gate:release', `Release "${name}"?`, `Every check passed. The project is in \`${project.dir}\`.`);
    if (!gate.approved) {
      status = 'unverified';
      reason = 'a person did not approve the release';
      notes.push(`Release was not approved by a person${gate.comment ? `: ${gate.comment}` : ''}.`);
    }
  }

  const implemented = nameLessons(services, manifest.implementsLessons ?? []);
  const learned = await learnFromBuild(ctx, {
    evidence: collectEvidence({ verify, secrets: known }),
    given: implemented,
    kind: 'web',
    projectId: project.id,
    secrets: known,
  });

  return ctx.step('package', async () => {
    const usage = llmUsageForRun(services.db, ctx.runId);
    const todo = [...generated.todo];
    if (usedDefaults) todo.unshift(`Replace the sample content in \`${manifest.configFile}\` with your own.`);
    for (const doc of manifest.docs ?? []) todo.push(`Read \`${doc}\`.`);
    const run = manifest.run;
    const howToRun = `\`\`\`bash\ncd "${project.dir}"\n${run.cmd} ${run.args.join(' ')}\n\`\`\`\n\nThen open http://localhost:${run.defaultPort} (set \`${run.portEnv}\` to change the port).`;
    const title = String(getPath(generated.config, 'business.name') ?? '') || name;
    const reportFile = 'FORGE_REPORT.md';
    writeProjectFile(
      project.dir,
      reportFile,
      renderReport({
        title,
        request: input.request,
        mode: 'blueprint',
        blueprint: `${manifest.name}@${manifest.version}`,
        lessons: { given: [], builtIn: { name: manifest.title, lessons: implemented }, learned },
        status,
        reason,
        secrets: known,
        verify,
        usage,
        todo,
        knownIssues: verify.failures.slice(0, 8).map((f) => `[${f.check}] ${f.title}`),
        notes,
        howToRun,
        finishedAt: services.clock.now(),
      }),
    );
    await checkpoint(project.dir, 'built from blueprint', ctx.signal);
    services.projects.update(project.id, {
      name: title,
      status,
      lastRunId: ctx.runId,
      summary: {
        description: manifest.description,
        mode: 'blueprint',
        features: manifest.keywords.slice(0, 8),
        verify: { ok: verify.ok, testsPassed: verify.testsPassed, testsFailed: verify.testsFailed, checks: verify.checks.map((c) => ({ name: c.name, ok: c.ok, skipped: c.skipped })) },
        run: { ...run },
        todo,
        knownIssues: verify.failures.slice(0, 8).map((f) => `[${f.check}] ${f.title}`),
        models: usage.models,
        llmCalls: usage.calls,
        reportFile,
      },
    });
    ctx.progress({ phase: 'done', percent: 100, detail: status });
    /** @type {BuildOutput} */
    const output = { projectId: project.id, projectDir: project.dir, status, mode: 'blueprint', verify, reportFile: path.join(project.dir, reportFile) };
    return output;
  });
}
