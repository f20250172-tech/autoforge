// @ts-check
/**
 * Run kind "build": turn a plain-language request into a verified project.
 *
 * Two modes:
 *  - blueprint: the request matches a tested project template → copy it and generate only its configuration;
 *  - scratch:   specification → plan → test-first generation → verification → repair → review → package.
 * Every phase is a durable step, so a run survives restarts, exhausted quotas and human approval gates.
 *
 * On a stack with `staged` a from-scratch build has no plan of the whole project: its features are built one after the
 * other (`buildInSteps`), each by the step engine in `steps/`, and later a person can add more (`stepProject`).
 *
 * A from-scratch build gets the lessons of earlier projects that fit it (`lessons.js`), and may start on a tested
 * foundation (`starters.js`). After its outcome is decided, a build that went wrong somewhere may propose lessons of
 * its own (`learn.js`).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ConfigError, ConflictError, ForgeError, LlmInvalidOutputError, ValidationError, rethrowIfControl,
} from '../core/errors.js';
import { copyDir, resolveInside } from '../core/fsx.js';
import { runCommand } from '../core/proc.js';
import { validate } from '../core/schema-validate.js';
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { getSetting } from '../core/settings.js';
import { deepMerge, getPath, isPlainObject, safeJsonParse } from '../core/util.js';
import { trimLog } from '../llm/text.js';
import { PAGES_NOT_TRIED, findProjectBrowser } from './browser.js';
import { checkpoint, commitChanges } from './checkpoints.js';
import { readCount, resolveCommand } from './commands.js';
import { isBlocking } from './findings.js';
import { askAboutSpecialCases, unjudgedText } from './fitted-opinion.js';
import { maskedSecrets, readRequestSecrets, redactSecrets, runTestCommand } from './gates.js';
import { digestsOf } from './foundation.js';
import { readProjectFile, writeProjectFile } from './generate.js';
import {
  blockedBy, countsOf, findingText, keptFeatures, keptOf, mergeReviews, missStep, nextFeatureId, openIn, partialLabel,
  planOf, rememberTried, skipFeature, specFeature, startGrowth, stepFeature, versionOf, whatIsMissing, whoWrote,
} from './growth.js';
import {
  assertUnchanged, changeGrowth, cleanGrowth, cleanSpec, openProject, promotionStore, readStored, secretsOf, settleInProject, settlePending, strikeUnmet, writeCopy,
} from './growth-store.js';
import { KIT_PREFIX } from './kits.js';
import { collectEvidence, learnFromBuild } from './learn.js';
import {
  chooseLessons, kindOfStack, lessonsGiven, nameLessons, namesIn, readLessons, recommendStack, specLessons, specTopicText,
} from './lessons.js';
import { isProjectFile, listProjectFiles } from './projects.js';
import { INTAKE_SCHEMA, blueprintConfigMessages, intakeMessages } from './prompts.js';
import { clearForNewPlan, currentPlan, withKeys } from './replan.js';
import { README_LEFT, readmeIsOurs, signedReadme } from './readme-guard.js';
import { PAGES_NOT_TRIED_LABEL, llmUsageForRun, mergeUsage, notReviewedLabel, renderReadme, renderReport } from './report.js';
import { repairProject } from './repair.js';
import { reviewProject } from './review.js';
import { withRunCache } from './run-cache.js';
import { applicationStacks, buildUnits, requireStack, starterSource, writePlan, writeSpec } from './scratch.js';
import { listStacks } from './stacks.js';
import { RELEASE_OPEN, knownIssuesOf, notCalledByPages, reviewState, shortVerify } from './standing.js';
import { checkProject, describeProject, nextNumber, runStep } from './steps/index.js';
import { readAnswers } from './steps/check-reach.js';
import { changedSince, copyPlace, digestTree, memoryPlace, removeCopy } from './steps/workcopy.js';
import { newNoticeMemory } from './tests-notice.js';
import { checkSecrets, isGreen, verifyProject } from './verify.js';
import { MAX_WISH_CHARS, coverageFeedback, coverageStep, failureBody, maskedIn, statementsBody, whyWishStays, wishToFeatures, withoutSecrets } from './wish.js';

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
 * @typedef {import('../types.js').ProjectGrowth} Growth
 * @typedef {import('../types.js').StepOutcome} StepOutcome
 * @typedef {import('./steps/index.js').StepRecord} StepRecord
 * @typedef {import('./steps/index.js').StepBase} StepBase
 * @typedef {import('./steps/index.js').PromotionStore} PromotionStore
 * @typedef {import('./growth-store.js').Since} Since
 */
/**
 * What builds and checks a single step. Tests bring one of their own.
 * @typedef {object} StepEngine
 * @property {typeof runStep} runStep
 * @property {typeof checkProject} checkProject
 * @property {(ctx: Ctx, base: StepBase) => Promise<string>} [describe] what the project has (tables, routes, pages), as text for a model
 */

/** @type {StepEngine} */
const STEPS = { runStep, checkProject, describe: describeProject };
const LIVE = RUN_STATUSES.filter((status) => !(/** @type {readonly string[]} */ (TERMINAL_RUN_STATUSES).includes(status)));

/** @param {Engine} engine @param {StepEngine} [steps] */
export function registerBuildKind(engine, steps = STEPS) {
  engine.registerKind('build', (ctx, input) => buildHandler(/** @type {Ctx} */ (ctx), /** @type {BuildInput} */ (input), steps));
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
 * @param {StepEngine} [steps]
 * @returns {Promise<BuildOutput>}
 */
export async function buildHandler(runCtx, input, steps = STEPS) {
  const ctx = withRunCache(runCtx);
  if (input?.step || input?.check || input?.strike) return stepProject(ctx, input, optionsOf(ctx, input), steps);
  if (!input || typeof input.request !== 'string' || input.request.trim().length < 5) {
    throw new ValidationError('A build needs a "request" that describes what to build.');
  }
  if (input.request.length > 20_000) throw new ValidationError('The request is too long (limit: 20 000 characters).');
  const options = optionsOf(ctx, input);

  if (input.kind === 'workflow') return buildWorkflow(ctx, input, options);
  if (input.kind === 'capability') {
    return buildFromScratch(ctx, input, input.name?.trim() || nameFromRequest(input.request), options, 'capability', steps);
  }

  ctx.progress({ phase: 'intake', percent: 2, detail: 'choosing how to build' });
  const intake = await ctx.step('intake', () => decideMode(ctx, input));
  ctx.log('info', `mode: ${intake.mode}${intake.blueprint ? ` (${intake.blueprint})` : ''} — ${intake.reason}`);

  if (intake.mode === 'blueprint' && intake.blueprint) {
    const blueprint = ctx.services.blueprints.get(intake.blueprint);
    if (!blueprint) throw new ConfigError(`Blueprint "${intake.blueprint}" is not installed.`);
    return buildFromBlueprint(ctx, input, blueprint, intake.name, options);
  }
  return buildFromScratch(ctx, input, intake.name, options, 'app', steps);
}

/** @param {Ctx} ctx @param {BuildInput} input @returns {Options} */
function optionsOf(ctx, input) {
  const stored = getSetting(ctx.services.settings, 'builder.defaults');
  return {
    gates: { ...stored.gates, ...(input.gates ?? {}) },
    maxRepairRounds: input.limits?.maxRepairRounds ?? stored.maxRepairRounds,
    maxReviewRounds: input.limits?.maxReviewRounds ?? stored.maxReviewRounds,
    maxFiles: input.limits?.maxFiles ?? stored.maxFiles,
    research: input.research ?? stored.research,
  };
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

/** @param {Spec} spec @param {Growth['unmet']} [unmet] @returns {string} markdown */
function specMarkdown(spec, unmet = []) {
  return [
    `**${spec.title}** (stack: \`${spec.stack}\`)`,
    '',
    spec.summary,
    '',
    ...spec.features.flatMap((f) => [`**${f.id} ${f.title}** — ${f.description}`, ...f.acceptance.map((a) => `- ${a}`), '']),
    spec.assumptions.length ? `Assumptions:\n${spec.assumptions.map((a) => `- ${a}`).join('\n')}` : '',
    spec.nonGoals.length ? `\nNot included:\n${spec.nonGoals.map((a) => `- ${a}`).join('\n')}` : '',
    unmet.length ? `\nWishes of your request that are in no feature:\n${unmet.map(({ quote, why }) => `- "${quote}": ${why}`).join('\n')}` : '',
  ].join('\n');
}

/* ─────────────────────────────────── from scratch ─────────────────────────────────── */

const REFUSED = 'a person did not approve the release';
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
 * @property {{ unmet: Growth['unmet'], why: string, uncompared?: string[] }} coverage on a stack that is built in steps: wishes
 *   of the request that are in no feature, and why nobody has compared them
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
 * @property {InSteps} [inSteps] only for a project that is built in steps
 */
/**
 * @typedef {object} InSteps
 * @property {Growth} growth as it is stored
 * @property {() => Promise<VerifyResult>} measure all checks on the project as it is at this moment
 * @property {() => Promise<boolean>} isCurrent whether the project is still what `measure` has answered for
 * @property {string | null} writer the run that has to be the last one that stored the status: another one has been here since
 *   when it is not
 * @property {StepRecord[]} notKept
 * @property {StepOutcome[]} [steps] what a person asked for in this run
 * @property {import('../types.js').ProjectSummary} [before] the summary of a project that existed before this run
 * @property {boolean} [onlyChecks] nothing is built: no model and no person is asked
 */

/**
 * @param {Ctx} ctx @param {BuildInput} input @param {string} name @param {Options} options
 * @param {'app' | 'capability'} kind @param {StepEngine} steps
 * @returns {Promise<BuildOutput>}
 */
async function buildFromScratch(ctx, input, name, options, kind, steps) {
  const prepared = await prepare(ctx, input, name, options, kind);
  const built = prepared.stack.staged === true ? await buildInSteps(ctx, prepared, options, steps) : await buildAtOnce(ctx, prepared, options);
  return finish(input, options, prepared, built);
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
  /** Read before anything else, so that a kit that does not exist costs nothing. */
  const kit = isCapability && input.kit ? requireStack(`${KIT_PREFIX}${input.kit}`, starterSource(services)) : null;
  const stacks = kit ? [kit.id] : isCapability ? ['forge-capability'] : applicationStacks(ctx);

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
  // The rules of a kit are complete. Lessons of other software only distract a weak model from them (decision R10).
  const early = kit ? [] : readLessons(ctx, await chooseLessons(ctx, 'lessons:request', {
    // The kind is passed on only when it is certain: what an application becomes is decided by the specification.
    text: input.request, ...(isCapability ? { kind: 'capability' } : {}),
  }));
  const specOptions = {
    stacks,
    lessons: specLessons(early),
    recommendation: recommendStack(early, input.request, listStacks(starterSource(services)).filter((s) => stacks.includes(s.id))),
  };
  /** The names of the lessons are kept with the step that used them. @param {{ feedback?: string, salt?: string, stacks?: string[] }} [more] @returns {Promise<Spec & { given?: import('./lessons.js').LessonName[] }>} */
  const specify = async (more) => ({ ...await writeSpec(ctx, request, { research: notes, ...specOptions, ...more }), given: namesIn(specOptions.lessons, early) });
  let { given: _given, ...spec } = await ctx.step('spec', async () => (kit?.fixed ? { ...kit.fixed.spec, given: [] } : specify()));
  /** Built in steps, a wish that the specification leaves out is lost for good, so it is compared with the request. @type {Prepared['coverage']} */
  let coverage = { unmet: [], why: '' };
  /** @param {string} key @param {Spec} of */
  const compare = async (key, of) => {
    const chosen = requireStack(of.stack, starterSource(services));
    return chosen.staged ? coverageStep(ctx, key, { request, spec: of, stack: chosen }) : { unmet: [], why: '' };
  };
  /**
   * A new version of the specification is compared again. What was found before stays unless that comparison was
   * answered: no answer does not say that a wish is covered now.
   * @param {string} key @param {Spec} of @returns {Promise<Prepared['coverage']>}
   */
  const compareAgain = async (key, of) => {
    const now = await compare(key, of);
    return now.why ? { ...coverage, why: now.why } : now;
  };
  coverage = await compare('spec:coverage', spec);
  if (coverage.unmet.length > 0) {
    ctx.log('info', `the specification leaves out ${coverage.unmet.map(({ quote }) => `"${quote}"`).join(', ')}; it is written once more`);
    const first = spec;
    const feedback = coverageFeedback(first, coverage.unmet);
    const better = await ctx.step('spec:covered', async () => {
      try {
        return await specify({ feedback, salt: 'covered', stacks: [first.stack] });
      } catch (err) {
        if (!(err instanceof LlmInvalidOutputError)) throw err;
        return null; // the first one is usable, and what it lacks is known
      }
    });
    if (better) {
      const { given: _too, ...second } = better;
      const now = await compareAgain('spec:coverage:2', second);
      if (now.unmet.length <= coverage.unmet.length) [spec, coverage] = [second, now];
    }
  }
  if (options.gates.spec) {
    let gate = await approvalGate(ctx, 'gate:spec', `Approve the specification for "${spec.title}"?`, specMarkdown(spec, coverage.unmet));
    if (!gate.approved && gate.comment.trim()) {
      const comment = gate.comment;
      ({ given: _given, ...spec } = await ctx.step('spec:revised', () => specify({ feedback: comment, salt: 'revised' })));
      coverage = await compareAgain('spec:coverage:3', spec);
      gate = await approvalGate(ctx, 'gate:spec:2', `Approve the revised specification for "${spec.title}"?`, specMarkdown(spec, coverage.unmet));
    }
    if (!gate.approved) throw new ForgeError('The specification was not approved, so the build was stopped.', { code: 'E_REJECTED' });
  }
  const stack = requireStack(spec.stack, starterSource(services));
  // Now it is known what is built, so the lessons are chosen again, for this kind of software.
  const kindOfSoftware = kindOfStack(stack);
  const lessons = kit ? [] : readLessons(ctx, await chooseLessons(ctx, 'lessons:spec', {
    text: specTopicText(spec), kind: kindOfSoftware, without: stack.implementsLessons,
  }));
  if (lessons.length > 0) ctx.log('info', `lessons from earlier projects that fit this build: ${lessons.map(({ lesson }) => lesson.id).join(', ')}`);

  const project = /** @type {Project} */ (
    await ctx.step('project', () => services.projects.create({ name: input.name?.trim() || spec.title, kind, request: input.request, stack: stack.id, runId: ctx.runId }))
  );
  ctx.setProject(project.id);
  ctx.event('artifact', `project directory: ${project.dir}`, { projectId: project.id, dir: project.dir });
  return { isCapability, credentials, doubtful, known, spec, stack, kindOfSoftware, lessons, project, coverage };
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
  const plan = await ctx.step('plan', async () => stack.fixed?.plan ?? writePlan(ctx, spec, stack, { maxFiles: options.maxFiles, failed: planned.failed }));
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
  const review = options.maxReviewRounds > 0 ? await reviewProject(ctx, env, repaired.verify, { maxRounds: options.maxReviewRounds, remarksOnly: stack.fixed !== undefined }) : { verify: repaired.verify, issues: [], fixed: [], abstained: true, reason: 'the review is switched off for this build (0 review rounds)', unseen: [], problems: [], incidents: [], verdicts: 0 };

  return {
    ctx, env, files: generation.files, units: generation.units, repair: { rounds: repaired.rounds, reverted: repaired.reverted }, review,
    incidents: [...generation.incidents, ...repaired.incidents, ...review.incidents], notes: repaired.notes,
    problems: [...repaired.problems, ...review.problems],
  };
}

/* ─────────────────────────────────── in steps ─────────────────────────────────── */

/** @param {VerifyResult} verify @returns {string} what fails, in a sentence */
function whatFails(verify) {
  const titles = verify.failures.length > 0 ? verify.failures.map(({ title }) => title)
    : verify.checks.filter((check) => !check.ok).map((check) => `the check "${check.name}" ${check.skipped ? `did not run${check.reason ? ` (${check.reason})` : ''}` : 'failed'}`);
  return `${titles.slice(0, 5).join('; ')}${titles.length > 5 ? ` (and ${titles.length - 5} more)` : ''}`;
}

/**
 * @param {Prepared} prepared @param {Growth} growth @param {{ looked: boolean, browser: string | null }} look
 * @returns {StepBase}
 */
function stepBase({ project, spec, stack, lessons, credentials, doubtful }, growth, look) {
  return {
    project: { id: project.id, dir: project.dir, name: project.name, slug: project.slug }, spec, stack, kept: keptFeatures(growth), locks: growth.locks,
    browser: look.looked ? look.browser : undefined, lessons, credentials, doubtful,
  };
}

/**
 * Store what a feature of a build came to that is not in the project: in the database, and for people in `forge.spec.json`.
 * @param {Ctx} ctx @param {Prepared} prepared @param {Since} since @param {(growth: Growth) => Growth} change
 * @returns {Growth} as it is stored now
 */
function storeGrowth(ctx, { project, known }, since, change) {
  const growth = changeGrowth(ctx.services, project.id, change, { since, known, by: since.run });
  writeCopy(ctx.services, project.id, known);
  return growth;
}

/**
 * A kept step, in case the engine has not stored it itself while it moved it in.
 * @param {Ctx} ctx @param {Prepared} prepared @param {Since} since @param {StepRecord} record
 * @param {Omit<Parameters<typeof promotionStore>[2], 'since' | 'known'>} about
 * @returns {Growth} as it is stored now
 */
function storeKept(ctx, { project, known }, since, record, { onSettled, log, ...about }) {
  const { growth, isNew } = settleInProject(ctx.services, project.id, { ...about, run: since.run, record }, { since, known, log });
  if (isNew) onSettled?.();
  writeCopy(ctx.services, project.id, known);
  return growth;
}

/**
 * All checks on the project as it is.
 * @param {Ctx} ctx @param {string} key @param {StepEngine} engine @param {StepBase} base
 * @param {(verify: VerifyResult) => ForgeError} [refusal] what to say when they are not green. Only a green result is stored
 *   then: whoever repairs the project and tries the run again gets a new check, not the old answer
 * @param {() => void} [onRun] they really ran: a finished step is answered from memory
 * @returns {Promise<VerifyResult>}
 */
function checkStep(ctx, key, engine, base, refusal, onRun = () => {}) {
  return ctx.step(key, async () => {
    onRun();
    const verify = await engine.checkProject(withKeys(ctx, `${key}:`), base);
    if (refusal && !isGreen(verify)) throw refusal(verify);
    return verify;
  });
}

/** How often a run checks the project again because somebody goes on changing it. */
const MAX_CHECKS_AGAIN = 3;

/**
 * Somebody saves files faster than they can be checked, so the last result is about a state that is gone.
 * @param {VerifyResult} verify @param {string[]} changed @returns {VerifyResult}
 */
function neverStill(verify, changed) {
  const title = `the project was changed again and again while its checks ran (last: ${changed.slice(0, 5).join(', ')}), so nobody knows whether it works as it is now`;
  return { ...verify, ok: false, failures: [...verify.failures, { check: 'files', title, detail: 'Start a new check when nobody is working in the folder of the project.', files: [] }] };
}

/**
 * What the checks said, for as long as it is true. A run can be entered again after days, and a person can change the
 * project at any time, so a result counts only when it comes from this entry of the run and the files are still the ones
 * that were checked. Otherwise everything is checked again. A run that nobody disturbs checks nothing twice.
 *
 * What was checked is never read from the folder after a step was moved in: a person can have saved a file since. It is
 * what the attempt has accepted, which the step engine announces before it moves the first file.
 * @param {Ctx} ctx @param {StepEngine} engine @param {Project} project
 */
function measuring(ctx, engine, { dir }) {
  /** @type {{ verify: VerifyResult, files: Record<string, string> } | undefined} */
  let last;
  let cameIn = false;
  /** @type {Record<string, string> | undefined} */
  let accepted;
  let rounds = 0;
  let gaveUp = false;
  const changes = async () => (last ? changedSince(last.files, await digestTree(dir)) : []);
  return {
    /** The same store, and what it is told is noted here. @param {PromotionStore} store @returns {PromotionStore} */
    noting: (store) => ({ ...store, announce: (step) => { store.announce(step); ({ accepted } = step); } }),
    /** A step was moved in just now. */
    onSettled: () => { cameIn = true; },
    /** @param {StepRecord} record */
    kept({ verify }) {
      last = cameIn && accepted && verify ? { verify, files: accepted } : undefined;
      [cameIn, accepted] = [false, undefined];
    },
    /** @param {string} key @param {StepBase} base @param {(verify: VerifyResult) => ForgeError} [refusal] see `checkStep` */
    async check(key, base, refusal) {
      const before = await digestTree(dir);
      let ran = false;
      const verify = await checkStep(ctx, key, engine, base, refusal, () => { ran = true; });
      last = ran ? { verify, files: before } : undefined;
      return verify;
    },
    /** @param {StepBase} base @returns {Promise<VerifyResult>} of the project as it is now */
    async now(base) {
      for (;;) {
        const changed = await changes();
        if (last && (gaveUp || changed.length === 0)) return last.verify;
        if (last && rounds >= MAX_CHECKS_AGAIN) {
          gaveUp = true;
          last = { ...last, verify: neverStill(last.verify, changed) };
          return last.verify;
        }
        const before = await digestTree(dir);
        rounds++;
        ctx.log('info', 'every check runs on the project as it is now, because the last result is from before');
        const verify = await checkStep(ctx, `check:entry-${ctx.attempt}${rounds > 1 ? `.${rounds}` : ''}`, engine, base);
        last = { verify, files: before }; // a file can be saved while the checks run, too
      }
    },
    /** Whether that is still true. */
    isCurrent: async () => last !== undefined && (gaveUp || (await changes()).length === 0),
  };
}

/**
 * Features that failed give their number to the next one, and the keys of a step are made of its number. So a number that
 * was used in this run gets keys with the name of the feature: otherwise the next feature would be answered with the
 * stored result of the one that failed.
 * @param {Ctx} ctx @returns {(number: number, id: string) => Ctx}
 */
function keysForSteps(ctx) {
  /** @type {Set<number>} */
  const used = new Set();
  return (number, id) => {
    const own = used.has(number) ? withKeys(ctx, `${id}:`) : ctx;
    used.add(number);
    return own;
  };
}

/**
 * What `finish` needs to know about a project that is built in steps.
 * @param {Ctx} ctx @param {Prepared} prepared @param {StepRecord[]} records of this run
 * @param {VerifyResult} verify the last result that is known @param {Omit<InSteps, 'notKept'>} state
 * @returns {Built}
 */
function builtInSteps(ctx, { project, spec, stack, lessons, credentials, doubtful }, records, verify, state) {
  const kept = records.filter((record) => record.state === 'kept');
  const notKept = records.filter((record) => record.state !== 'kept');
  const plan = planOf(state.growth);
  return {
    ctx,
    env: {
      llm: ctx.services.llm, runId: ctx.runId, signal: ctx.signal, projectDir: project.dir, spec, plan, stack, lessons, secrets: credentials, doubtful,
      known: new Set(plan.files.map((file) => file.path)), log: (level, message, data) => ctx.log(level, message, data),
    },
    files: kept.flatMap(({ wrote }) => wrote).map(({ path: file, model }) => ({ path: file, ok: true, attempts: 1, problems: [], model })),
    units: [],
    repair: { rounds: 0, reverted: 0 },
    review: mergeReviews(state.growth, records, verify),
    incidents: /** @type {import('./learn.js').Incident[]} */ (records.flatMap(({ incidents }) => incidents)),
    // Problems in the working copy of a step that was not kept have never reached the project.
    notes: [...kept.flatMap(({ notes }) => notes), ...notKept.flatMap(({ title, problems }) => problems.map((problem) => `While "${title}" was tried: ${problem}`))],
    problems: kept.flatMap(({ problems }) => problems),
    inSteps: { ...state, notKept },
  };
}

/**
 * Build the features of the specification one after the other. The project's folder only ever holds a state that passed
 * every check, and what was reached is stored after every feature.
 * @param {Ctx} ctx @param {Prepared} prepared @param {Options} options @param {StepEngine} [engine]
 * @returns {Promise<Built>}
 */
export async function buildInSteps(ctx, prepared, options, engine = STEPS) {
  const { spec, stack, project, coverage, known } = prepared;
  const { services } = ctx;
  let growth = cleanGrowth(startGrowth(spec, coverage), known);
  /** @type {Since} */
  const since = { run: ctx.runId, version: 0 };
  // Not the first entry: somebody may have added to the project since, for example with "forge step --missing".
  if (openProject(services, project.id).summary.growth) assertUnchanged(await settlePending(services, project.id, (level, message) => ctx.log(level, message)), since);
  ctx.progress({ phase: 'plan', percent: 10, detail: 'laying the foundation' });
  await ctx.step('scaffold', async () => {
    for (const [rel, content] of Object.entries(stack.scaffold({ name: project.name, slug: project.slug, spec }))) writeProjectFile(project.dir, rel, content);
    const { summary } = openProject(services, project.id);
    if (!summary.growth) services.projects.update(project.id, { summary: { ...summary, description: cleanSpec(spec, known).summary, mode: 'scratch', growth, spec: cleanSpec(spec, known) } });
    writeCopy(services, project.id, known);
    await checkpoint(project.dir, 'scaffold', ctx.signal);
    return true;
  });
  // Before a model writes the first file: afterwards the project could answer whatever a model wants.
  const look = await ctx.step('browser', () => lookForBrowser(ctx, project.dir));
  const measured = measuring(ctx, engine, project);
  let checked = await measured.check('check:0', stepBase(prepared, growth, look), (verify) => new ForgeError(
    `The tested foundation of this project does not pass its own checks on this computer, so nothing was built on it: ${whatFails(verify)}.`, { code: 'E_FOUNDATION' },
  ));

  const keysFor = keysForSteps(ctx);
  /** @type {StepRecord[]} */
  const records = [];
  const about = { release: options.gates.release, log: ctx.log, onSettled: measured.onSettled };
  for (const [i, feature] of growth.features.entries()) {
    const why = blockedBy(growth, feature);
    if (why) {
      ctx.log('warn', `${feature.id} ${feature.title} is not tried: ${why}`);
      growth = await ctx.step(`growth:${feature.id}`, () => storeGrowth(ctx, prepared, since, (now) => skipFeature(now, feature.id, why)));
      continue;
    }
    ctx.progress({ phase: 'generate', percent: Math.round(12 + (78 * i) / growth.features.length), detail: `${feature.id} of ${growth.features.length} features: ${feature.title}` });
    const base = stepBase(prepared, growth, look);
    const number = nextNumber(base.kept);
    const record = await engine.runStep(keysFor(number, feature.id), base, stepFeature(feature), {
      number, maxRepairRounds: options.maxRepairRounds, maxReviewRounds: options.maxReviewRounds, planGate: options.gates.plan,
      promotion: measured.noting(promotionStore(services, project.id, { since, known, ...about })),
    });
    records.push(record);
    ctx.log(record.state === 'kept' ? 'info' : 'warn', record.state === 'kept' ? `kept: ${feature.id} ${feature.title}` : `not kept: ${feature.id} ${feature.title}, because ${record.why ?? 'no attempt passed every check'}`);
    // The time belongs to the stored result: a resumed run must come to the same state.
    growth = await ctx.step(`growth:${feature.id}`, () => (record.state === 'kept' ? storeKept(ctx, prepared, since, record, about)
      : storeGrowth(ctx, prepared, since, (now) => rememberTried(missStep(now, record), record, { at: services.clock.now(), wish: feature.title, run: ctx.runId }))));
    if (record.state === 'kept') {
      measured.kept(record);
      checked = record.verify ?? checked;
    }
  }
  return builtInSteps(ctx, prepared, records, checked, {
    growth: readStored(services, project.id).growth, measure: () => measured.now(stepBase(prepared, growth, look)), isCurrent: measured.isCurrent, writer: ctx.runId,
  });
}

/**
 * Take the project that a step or a check is for. Refuses everything that cannot be worked on, before anything is
 * changed. Without an await, so that of two runs only one can get through.
 * @param {Ctx} ctx @param {string} id @returns {true}
 */
function claimProject(ctx, id) {
  const { engine } = ctx.services;
  const project = openProject(ctx.services, id);
  ctx.setProject(project.id);
  const own = engine.getRun(ctx.runId);
  // The run that came first goes on. One that came later and has begun all the same did not know of this one.
  const other = engine.listRuns({ projectId: project.id, status: LIVE, limit: 50 }).find((run) => run.id !== own.id
    && (run.createdAt < own.createdAt || (run.createdAt === own.createdAt && run.id < own.id)
      || engine.listSteps(run.id).some((step) => step.key === 'step:start' && step.status === 'done')));
  if (other) {
    throw new ConflictError(`"${project.name}" is still being worked on. Wait until that run is finished, or cancel it first.`, { runId: other.id });
  }
  readStored(ctx.services, id);
  return true;
}

/**
 * The wish of the request that a person picked from the list.
 * @param {Project} project @param {Growth} growth @param {number} place from 0 @param {string} [words] what the person saw there
 * @returns {string} its quote as it is stored
 */
function pickUnmet(project, growth, place, words = '') {
  const quote = growth.unmet[place]?.quote;
  const plain = (/** @type {string} */ text) => withoutSecrets(text).trim(); // whoever creates a run masks and trims
  if (quote !== undefined && (words === '' || plain(words) === plain(quote))) return quote;
  throw new ValidationError(`The list of wishes that are in no feature of "${project.name}" has changed: this one is not in its place any more. Look at the list, then start again.`);
}

/**
 * What the project is when the work on it begins. The run goes by this until it ends, however often it is resumed.
 * @param {Ctx} ctx @param {string} id @param {BuildInput['step']} step @param {string} wish as it was typed
 * @returns {{ version: number, growth: Growth, spec: Spec, summary: import('../types.js').ProjectSummary, quote?: string }}
 */
function noteProject(ctx, id, step, wish) {
  const { project, growth: stored, spec } = readStored(ctx.services, id);
  const { masked } = secretsOf(project, stored, wish);
  const growth = cleanGrowth(stored, masked);
  const { growth: _stored, spec: _spec, ...summary } = project.summary;
  const noted = { version: versionOf(stored), growth, spec: cleanSpec(spec, masked), summary };
  if (step?.unmet === undefined) return noted;
  pickUnmet(project, stored, step.unmet, wish);
  return { ...noted, quote: growth.unmet[step.unmet].quote }; // as it is stored from the first change on, without passwords
}

/**
 * `input.step`: add what a person wishes, or what is still missing, to a project that was built in steps.
 * `input.check`: run every check on it again and store the result, for example on a computer that has a browser now.
 * `input.strike`: the same, after a wish of the request that nobody needs any more was taken off the list.
 * @param {Ctx} ctx @param {BuildInput} input @param {Options} options @param {StepEngine} [engine]
 * @returns {Promise<BuildOutput>}
 */
export async function stepProject(ctx, input, options, engine = STEPS) {
  const { services } = ctx;
  const id = (input.step ?? input.check ?? input.strike)?.project ?? '';
  const typed = input.step?.wish?.trim() ?? '';
  if (input.step && !input.step.missing && input.step.unmet === undefined && typed === '') throw new ValidationError('A step needs a "wish" that says what to add, or "missing".');
  // Whoever creates the run has masked passwords already, and a mask can be longer than what it hides.
  const { length } = maskedIn([typed]).reduce((text, mask) => text.replaceAll(mask, ''), typed);
  if (length > MAX_WISH_CHARS) throw new ValidationError(`The wish is too long: ${length} characters. Describe one step in at most ${MAX_WISH_CHARS}.`);

  ctx.progress({ phase: 'intake', percent: 2, detail: 'reading what the project has' });
  await ctx.step('step:start', () => claimProject(ctx, id));
  // On every entry: this run, or one before it, may have been interrupted while it moved a step in.
  const stored = await settlePending(services, id, (level, message) => ctx.log(level, message));
  const begun = await ctx.step('step:project', () => noteProject(ctx, id, input.step, typed));
  /** @type {Since} */
  const since = { run: ctx.runId, version: begun.version, what: input.step ? 'step' : 'check' };
  assertUnchanged(stored, since);
  const { strike } = input;
  // By its words from here on: after an interruption another wish may stand in that place.
  const struck = strike && await ctx.step('strike', () => ({ quote: pickUnmet(openProject(services, id), stored, strike.unmet, strike.quote) }));
  if (struck) strikeUnmet(services, id, struck.quote);
  const wish = withoutSecrets(begun.quote ?? typed);
  const project = openProject(services, id);
  ctx.setProject(project.id);
  let { growth } = begun;
  const stack = requireStack(project.stack ?? begun.spec.stack, starterSource(services));
  const { secrets: credentials, doubtful, masked: known } = secretsOf(project, stored, typed);
  const kindOfSoftware = kindOfStack(stack);
  const lessons = !input.step ? [] : readLessons(ctx, await chooseLessons(ctx, 'lessons:step', {
    text: `${wish}\n${specTopicText(begun.spec)}`, kind: kindOfSoftware, without: stack.implementsLessons,
  }));
  /** @type {Prepared} */
  let prepared = {
    isCapability: false, credentials, doubtful, known, spec: begun.spec, stack, kindOfSoftware, lessons, project, coverage: { unmet: growth.unmet, why: '' },
  };
  const look = await ctx.step('browser', () => lookWithDelivered(ctx, project, stack, begun.spec));

  ctx.progress({ phase: 'verify', percent: 8, detail: 'checking the project as it is' });
  const measured = measuring(ctx, engine, project);
  const checked = await measured.check('check:0', stepBase(prepared, growth, look), !input.step ? undefined : (verify) => new ForgeError(
    `Nothing was added to "${project.name}", because its checks fail as it is now: ${whatFails(verify)}. Put that in order first.`, { code: 'E_NOT_GREEN' },
  ));
  const whole = { ...input, request: project.request };
  /** As it is stored now: people may have changed what is theirs, such as the list of open wishes. */
  const growthNow = () => cleanGrowth(readStored(services, project.id).growth, known);
  if (!input.step) {
    const output = await finish(whole, options, prepared, builtInSteps(ctx, prepared, [], checked, {
      growth: growthNow(), measure: () => measured.now(stepBase(prepared, growth, look)), isCurrent: measured.isCurrent, before: begun.summary, onlyChecks: true,
      // A check remembers nothing from an earlier entry, so it starts from what is stored when it is entered.
      writer: project.lastRunId,
    }));
    return struck ? { ...output, struck } : output;
  }

  /** @param {StepOutcome[]} steps @returns {BuildOutput} for a run that changed nothing */
  const unchanged = (steps) => {
    ctx.progress({ phase: 'done', percent: 100, detail: 'nothing was added' });
    return {
      projectId: project.id, projectDir: project.dir, status: services.projects.get(project.id)?.status ?? project.status, mode: 'scratch', verify: checked,
      reportFile: path.join(project.dir, begun.summary.reportFile ?? 'FORGE_REPORT.md'), growth: countsOf(growth), steps,
    };
  };

  /** What to build, in order. @type {Array<Pick<import('../types.js').GrowthFeature, 'id' | 'title' | 'description' | 'statements' | 'needs'>>} */
  let wanted = growth.features.filter(({ state }) => state !== 'kept');
  /** @type {import('./wish.js').WishFeature[]} */
  let later = [];
  /** Why the wish of the request that this was started for stays on the list, even when the step is kept. */
  let stays = '';
  if (input.step?.missing) {
    if (wanted.length === 0) throw new ValidationError(`Nothing is missing in "${project.name}": every feature that was asked for is in it.`);
  } else {
    ctx.progress({ phase: 'specify', percent: 15, detail: 'working out what the wish means' });
    const described = engine.describe;
    const map = described ? await ctx.step('step:map', () => described(ctx, stepBase(prepared, growth, look))) : '';
    const about = { wish, spec: begun.spec, growth, stack, map };
    const hide = (/** @type {string} */ text) => redactSecrets(text, { known });
    /** @param {Parameters<typeof wishToFeatures>[1]} what */
    const understand = async (what) => (await wishToFeatures(ctx, what)).map(({ title, description, statements, cut }) => (
      { title: hide(title), description: hide(description), statements: statements.map(hide), ...(cut ? { cut: cut.map(hide) } : {}) }));
    let features = await ctx.step('step:features', () => understand(about));
    const staysNow = (corrected = false) => (begun.quote === undefined ? '' : whyWishStays(features, corrected));
    stays = staysNow();
    if (!input.step?.yes) {
      const ask = (/** @type {string} */ key, again = false) => approvalGate(ctx, key, `Add this to ${project.name}?`, statementsBody(features, { again, stays }));
      let gate = await ask('step:statements');
      if (gate.comment.trim() !== '') {
        const correction = { first: features, comment: withoutSecrets(gate.comment) };
        features = await ctx.step('step:features:2', () => understand({ ...about, correction }));
        stays = staysNow(true);
        gate = await ask('step:statements:2', true);
      }
      if (!gate.approved) return unchanged([{ title: features[0].title, state: 'not kept', statements: [], why: 'not added, you said no', declined: true }]);
    }
    const newId = nextFeatureId(growth);
    const [first, ...others] = features;
    later = others.map(({ title, description, statements }) => ({ title, description, statements }));
    wanted = [{ id: newId, title: first.title, description: first.description, statements: first.statements.map((text, i) => ({ id: `${newId}.${i + 1}`, text, test: null })) }];
    prepared = { ...prepared, spec: { ...begun.spec, features: [...begun.spec.features, specFeature(stepFeature(wanted[0]))] } };
  }

  const keysFor = keysForSteps(ctx);
  /** @type {StepRecord[]} */
  const records = [];
  /** @type {StepOutcome[]} */
  const steps = [];
  const mayAsk = input.step?.yes !== true;
  /** What is stored with a step that is kept. */
  const about = {
    wish, later, ...(begun.quote === undefined ? {} : stays ? { stays: begun.quote } : { quote: begun.quote }),
    release: options.gates.release || (mayAsk && project.summary.releaseOpen !== undefined), log: ctx.log, onSettled: measured.onSettled,
  };
  for (const [i, feature] of wanted.entries()) {
    const blocked = blockedBy(growth, feature);
    if (blocked) {
      steps.push({ title: feature.title, state: 'not kept', statements: [], why: blocked });
      continue;
    }
    ctx.progress({ phase: 'generate', percent: Math.round(20 + (70 * i) / wanted.length), detail: feature.title });
    const base = stepBase(prepared, growth, look);
    const number = nextNumber(base.kept);
    const record = await engine.runStep(keysFor(number, feature.id), base, stepFeature(feature), {
      number, maxRepairRounds: options.maxRepairRounds, maxReviewRounds: options.maxReviewRounds, planGate: options.gates.plan,
      promotion: measured.noting(promotionStore(services, project.id, { since, known, ...about })),
      afterFailedAttempt: async (failed) => {
        if (input.step?.yes) return 'again';
        const answer = /** @type {{ value: string }} */ (await ctx.human(input.step?.missing ? `step:after-failure:${feature.id}` : 'step:after-failure', {
          kind: 'choice', title: `"${feature.title}" did not work. Try again?`, body: failureBody(failed),
          options: [{ value: 'again', label: 'Try again' }, { value: 'stop', label: 'Stop' }],
        }));
        return answer.value === 'again' ? 'again' : 'stop';
      },
    });
    records.push(record);
    const isKept = record.state === 'kept';
    const told = record.verify?.told ?? [];
    steps.push({
      ...(isKept ? { id: record.id } : {}), title: record.title, state: record.state, statements: record.statements,
      ...(isKept && told.length > 0 ? { notes: told } : {}),
      ...(isKept && stays && begun.quote !== undefined ? { wishStays: { quote: begun.quote, why: stays } } : {}),
      ...(isKept ? {} : { why: record.why ?? 'no attempt passed every check', ...(record.lastFailedDir ? { lastFailedDir: record.lastFailedDir } : {}) }),
    });
    growth = await ctx.step(`growth:${feature.id}`, () => {
      if (isKept) return storeKept(ctx, prepared, since, record, about);
      // Only this is remembered. The folder of the project, its status and everything else stay as they are.
      const tried = { at: services.clock.now(), wish: wish || feature.title, run: ctx.runId };
      return changeGrowth(services, project.id, (now) => rememberTried(now, record, tried), { since, known });
    });
    if (isKept) measured.kept(record);
  }
  const last = records.findLast((record) => record.state === 'kept');
  if (!last) return unchanged(steps);
  return finish(whole, options, prepared, builtInSteps(ctx, prepared, records, last.verify ?? checked, {
    growth: growthNow(), measure: () => measured.now(stepBase(prepared, growth, look)), isCurrent: measured.isCurrent, writer: ctx.runId, steps, before: begun.summary,
  }));
}

/**
 * @param {Ctx} ctx @param {string} projectDir
 * @returns {Promise<{ looked: boolean, browser: string | null }>} `looked`: false when the project has no tests that
 *   open pages, or could not say; then a skipped test counts as a problem, like in every other project
 */
async function lookForBrowser(ctx, projectDir) {
  try {
    const browser = await findProjectBrowser(projectDir, ctx.signal, (sentence) => ctx.log('warn', sentence));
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

/** With it a project has tests that open its pages (see `browser.js`). */
const PAGE_TEST_DRIVER = 'lib/browser-testing.js';

/**
 * The same for a project that models have worked on already. The question is answered by the files that were delivered
 * and not by what stands in their place in the project, because the project must not decide what is tried. They are put
 * into a folder of their own: a check changes nothing in the project.
 * @param {Ctx} ctx @param {Project} project @param {Prepared['stack']} stack @param {Spec} spec
 */
async function lookWithDelivered(ctx, project, stack, spec) {
  if (!fs.existsSync(path.join(project.dir, PAGE_TEST_DRIVER))) return { looked: false, browser: null };
  const place = copyPlace(ctx.services.paths, ctx.runId, 'browser');
  try {
    for (const [file, text] of Object.entries(stack.scaffold({ name: project.name, slug: project.slug, spec }))) writeProjectFile(place.dir, file, text);
    return await lookForBrowser(ctx, place.dir);
  } finally {
    await removeCopy(place);
  }
}

/**
 * Whether another run has stored the state of the project since. Then that state is newer than anything this run knows,
 * and it stays. One thing only this run can do: ask a person about the release, as long as its own question is open.
 * @param {Ctx} ctx @param {string} id @param {InSteps} inSteps
 */
function isOutdated(ctx, id, { writer }) {
  const { lastRunId, summary } = openProject(ctx.services, id);
  return lastRunId !== writer && summary.releaseOpen?.run !== ctx.runId;
}

/**
 * The end of a run that another one has overtaken: what the project is now, as it is stored.
 * @param {Ctx} ctx @param {string} id @param {InSteps} inSteps @returns {BuildOutput}
 */
function presentState(ctx, id, { steps }) {
  const { dir, status, summary } = openProject(ctx.services, id);
  const { notReviewed, reviewGap, pagesNotTried, partial, releaseRefused, releaseOpen, growth, reportFile = 'FORGE_REPORT.md' } = summary;
  ctx.log('warn', 'another run has checked this project since and stored its state, so this run changes nothing; a new check brings it up to date');
  ctx.progress({ phase: 'done', percent: 100, detail: 'another run has stored the state of the project since' });
  return {
    projectId: id, projectDir: dir, status, mode: 'scratch', verify: null, reportFile: path.join(dir, reportFile), outdated: true,
    ...(notReviewed ? { notReviewed } : {}), ...(reviewGap ? { reviewGap } : {}), ...(pagesNotTried ? { pagesNotTried } : {}), ...(partial ? { partial } : {}),
    ...(releaseRefused ? { releaseRefused } : {}), ...(releaseOpen ? { releaseOpen } : {}), ...(growth ? { growth: countsOf(growth) } : {}), ...(steps ? { steps } : {}),
  };
}

/** The answer to a question that this run has asked before; asking again returns it at once. @param {Ctx} ctx @param {string} key */
const isAnswered = (ctx, key) => ctx.services.engine.listHumanTasks({ runId: ctx.runId, status: 'answered' }).some((task) => task.stepKey === key);

/** What a capability that was not installed calls itself. @param {string} dir of its project
 * @returns {{ name: string, version: string }} */
function capabilityOf(dir) {
  const { name, version } = Object(safeJsonParse(readProjectFile(dir, 'capability.json') ?? '', null));
  return { name: String(name ?? ''), version: String(version ?? '') };
}

/**
 * The last checks, the outcome, installing a capability, lessons, README and report.
 * @param {BuildInput} input @param {Options} options @param {Prepared} prepared @param {Built} built
 * @param {number} [round] from 2 on: somebody changed the project before its outcome could be stored
 * @returns {Promise<BuildOutput>}
 */
async function finish(input, options, prepared, built, round = 1) {
  const { isCapability, credentials, known, spec, stack, kindOfSoftware, project } = prepared;
  const { ctx, env, review, incidents, problems: undoProblems, inSteps } = built;
  const growth = inSteps?.growth;
  const { plan } = env;
  const { services } = ctx;
  if (inSteps && isOutdated(ctx, project.id, inSteps)) return presentState(ctx, project.id, inSteps);
  ctx.progress({ phase: 'package', percent: 95, detail: 'running every check once more' });
  // Special cases that nobody could judge before, and those that a fix of the review has brought in. A step has done both
  // before it was moved into the project.
  if (!inSteps) await askAboutSpecialCases(ctx, env);
  const final = inSteps ? await inSteps.measure() : await ctx.step('verify:final', () => verifyProject(env));

  // Checks only find what they look for. A serious defect that the reviewer pointed out in the code and that nobody
  // could fix is reason enough not to call the project verified, and not to install it.
  const openFindings = growth ? openIn(growth) : review.issues.filter(isBlocking).map(findingText);
  /** What of the request is not in the project. A project that is built from one plan has all of it, or fails a check. */
  const incomplete = growth ? whatIsMissing(growth) : '';
  const hasFeatures = !growth || countsOf(growth).kept > 0;
  const nothingWrong = undoProblems.length === 0 && openFindings.length === 0;
  // A change that could not be undone leaves the project in a state that nobody intended, whatever the checks say.
  let status = /** @type {'verified' | 'unverified'} */ (final.ok && nothingWrong && incomplete === '' ? 'verified' : 'unverified');
  /** Why nobody knows whether the pages work, when that is all that is wrong. */
  const pagesNotTried = !final.ok && isGreen(final) && nothingWrong && hasFeatures ? PAGES_NOT_TRIED : '';
  /** What is missing, when that is all that is wrong. */
  let partial = final.ok && nothingWrong && hasFeatures ? incomplete : '';
  /** Why a project that passed every check is not verified; '' when there is no such reason. */
  let reason = [
    openFindings.length === 0 ? '' : `the independent review found ${openFindings.length === 1 ? 'a serious defect that was' : `${openFindings.length} serious defects that were`} not resolved: ${openFindings.slice(0, 3).join('; ')}`,
    pagesNotTried && `its pages were not tried in a browser (${pagesNotTried})`,
    incomplete,
  ].filter(Boolean).join('; ');
  /** Checks alone are not what "verified" promises to somebody who relies on it, so it is said wherever the status is. */
  const written = plan.files.filter((f) => f.kind !== 'test' && f.kind !== 'doc').map((f) => f.path);
  const unjudged = unjudgedText(env);
  const { notReviewed, reviewGap } = reviewState(review, written, { unjudged, notCompared: growth?.notCompared });
  const label = notReviewedLabel(reviewGap);
  /** Who switches the review off has decided that; a review that could not take place is something else. A program from a
   * kit does not wait for one: two sets of recorded answers have measured it, and its review gives only remarks. */
  const lacksReview = notReviewed !== '' && (options.maxReviewRounds > 0 || unjudged !== '') && !stack.fixed;
  /** @type {string[]} */
  const notes2 = undoProblems.map((problem) => `A rejected change is still in the project. ${problem}`);
  notes2.push(...built.notes, ...(final.notes ?? []));
  /** It decides nothing, and stands with what is not done yet. */
  const notInPages = growth ? notCalledByPages(project.dir, growth, readAnswers(memoryPlace(services.paths, project.slug).record)) : [];
  const authors = growth ? whoWrote(growth, stack.scaffold({ name: project.name, slug: project.slug, spec })) : undefined;
  // Wishes were masked when they arrived, so the masks in them are all that is known. They count as long as the feature is there.
  const inWords = [...new Set([...credentials.map((value) => maskedSecrets([value])), ...maskedIn(growth ? keptOf(growth).map((f) => f.wish ?? '') : [])])];
  const todo = inWords.length === 0 ? [] : [
    `Your request contains a password or key (${inWords.join(', ')}). It does not belong into the project, because that is passed on. Put it into the settings file by hand (usually \`.env\`, or an environment variable).`,
  ];
  // A README that a person has changed is theirs: it is never written over. Asked once, before anything is written.
  const readmeOurs = readmeIsOurs(project.dir);
  if (!readmeOurs) notes2.push(README_LEFT);
  /** The README names the outcome, so it is written only when the outcome is known. */
  const writeReadme = () => {
    if (!readmeOurs) return;
    writeProjectFile(project.dir, 'README.md', signedReadme(redactSecrets(
      renderReadme({ spec, plan, stack, verified: status === 'verified', reason, notReviewed, reviewGap, growth, authors, pagesNotTried, partial }), { known },
    )));
  };
  /** @type {BuildOutput['capability']} */
  let capability;
  if (isCapability && status !== 'verified' && input.install !== false) {
    notes2.push('The capability was NOT installed, because it is not verified. Read what is open in this report. If you '
      + 'accept it, add it yourself: open the project in the dashboard and choose "Add to AutoForge as a capability".');
  }
  if (isCapability && status === 'verified' && lacksReview && input.install !== false) {
    const why = `${reviewGap ? 'not all of its code was reviewed' : 'its code was not reviewed'}: ${notReviewed}`;
    capability = { ...capabilityOf(project.dir), installed: false, why: `The tool was not installed, because ${why}.` };
    notes2.push(`The capability was NOT installed by itself, because ${why}. Read it. If you accept it, open the `
      + 'project in the dashboard and choose "Add to AutoForge as a capability", or build it again when a reviewing model is available.');
  }
  if (isCapability && status === 'verified' && !lacksReview && input.install !== false) {
    // Incorporate what was built: the capability goes through the same validation pipeline as any other install.
    const installed = await ctx.step('install', async () => {
      try {
        writeReadme(); // the installed copy gets it too
        // Never with `replace`: a build must not push aside a capability that came from somewhere else.
        const record = await services.capabilities.installFromDir(project.dir, {
          origin: { projectId: project.id, runId: ctx.runId, ...(input.kit && { kit: input.kit }) }, signal: ctx.signal,
        });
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
      capability = {
        ...capabilityOf(project.dir), installed: false, why: `The tool could not be installed: ${installed.problem.trim().split('\n', 1)[0]}`,
      };
      notes2.push(`The capability could not be installed: ${installed.problem}`);
    }
  }
  /** What a person has said stays until a person says otherwise: a check asks nobody, and a step asks again. */
  let { releaseRefused, releaseOpen } = inSteps ? openProject(services, project.id).summary : /** @type {import('../types.js').ProjectSummary} */ ({});
  const mayAskAgain = (releaseRefused ?? releaseOpen) !== undefined && input.step?.yes !== true;
  const isDue = status === 'verified' && (options.gates.release || mayAskAgain);
  // An answer that was given counts, also when a check finds something now that it did not find then.
  if (!inSteps?.onlyChecks && (isDue || (inSteps && isAnswered(ctx, 'gate:release')))) {
    const added = (inSteps?.steps ?? []).filter(({ state }) => state === 'kept').map(({ id, title }) => `${id} ${title}`);
    const inIt = added.length > 0 ? ` What you asked for is in it already (${added.join(', ')}); with a no it stays there, but the project does not count as verified.` : '';
    const gate = await approvalGate(ctx, 'gate:release', `Release "${spec.title}"?`, `Every check passed${notReviewed ? `, but ${reviewGap ? 'not all of the code was reviewed' : 'the code was not reviewed'} (${notReviewed})` : ''}. The project is in \`${project.dir}\`.${inIt}`);
    releaseOpen = undefined;
    releaseRefused = gate.approved ? undefined : { at: services.clock.now(), comment: withoutSecrets(gate.comment.trim()) };
  }
  if (releaseRefused) {
    status = 'unverified';
    reason = [reason, REFUSED].filter(Boolean).join('; ');
    partial = '';
    notes2.push(`Release was not approved by a person${releaseRefused.comment ? `: ${releaseRefused.comment}` : ''}.`);
  }

  if (releaseOpen) {
    status = 'unverified';
    reason = [reason, RELEASE_OPEN].filter(Boolean).join('; ');
    partial = '';
  }

  const given = lessonsGiven(ctx);
  // Lessons are for software that a model plans. A program from a kit is not planned, and gets none.
  const learned = inSteps?.onlyChecks || stack.fixed ? { proposed: [], active: false } : await learnFromBuild(ctx, {
    evidence: collectEvidence({
      incidents,
      issues: review.issues,
      verify: final,
      files: plan.files,
      notKept: inSteps?.notKept,
      secrets: known,
    }),
    given,
    kind: kindOfSoftware,
    projectId: project.id,
    secrets: known,
  });

  // A project in steps is measured anew on every entry, so its outcome is stored anew as well.
  const key = `package${inSteps && ctx.attempt > 1 ? `:entry-${ctx.attempt}` : ''}${round > 1 ? `:again-${round}` : ''}`;
  const stored = await ctx.step(key, async () => {
    if (inSteps && isOutdated(ctx, project.id, inSteps)) return presentState(ctx, project.id, inSteps);
    writeReadme();
    const usage = mergeUsage(llmUsageForRun(services.db, ctx.runId), inSteps?.before);
    const knownIssues = knownIssuesOf({
      growth, review, status, partial, pagesNotTried, releaseRefused, releaseOpen, notReviewed, reviewGap, lacksReview, openFindings, problems: undoProblems, failures: final.failures, notInPages: notInPages.map(({ text }) => text),
    });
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
        growth,
        authors,
        pagesNotTried,
        partial,
        todo,
        knownIssues,
        // The checks of a step and the last ones can say the same.
        notes: [...new Set(notes2)],
        howToRun,
        finishedAt: services.clock.now(),
      }),
    );
    // What a person has changed in the project is theirs to commit, and so is a history that they took out.
    if (inSteps?.before) await (inSteps.onlyChecks ? null : commitChanges(project.dir, 'packaged', ctx.signal));
    else await checkpoint(project.dir, 'packaged', ctx.signal);
    // The last moment to see it: learning asks models, and the history of a large project takes its time.
    if (inSteps && !await inSteps.isCurrent()) return null;
    services.projects.update(project.id, {
      status,
      lastRunId: ctx.runId,
      summary: {
        description: spec.summary,
        mode: 'scratch',
        features: growth ? keptFeatures(growth).map((f) => f.title) : spec.features.map((f) => f.title),
        files: plan.files.length,
        verify: shortVerify(final),
        run: stack.run ? { ...stack.run } : null,
        ...(notReviewed ? { notReviewed, ...(reviewGap ? { reviewGap } : {}) } : {}),
        ...(pagesNotTried ? { pagesNotTried } : {}),
        // Not what this run remembers: what is stored now.
        ...(growth ? { growth: cleanGrowth(readStored(services, project.id).growth, known), spec: cleanSpec(spec, known) } : {}),
        ...(partial ? { partial } : {}),
        ...(releaseRefused ? { releaseRefused } : {}),
        ...(releaseOpen ? { releaseOpen } : {}),
        todo,
        knownIssues,
        models: usage.models,
        llmCalls: usage.calls,
        reportFile,
      },
    });
    ctx.progress({ phase: 'done', percent: 100, detail: pagesNotTried ? lowerFirst(PAGES_NOT_TRIED_LABEL) : growth && partial ? lowerFirst(partialLabel(countsOf(growth))) : status === 'verified' && notReviewed ? lowerFirst(label) : status });
    /** @type {BuildOutput} */
    const output = { projectId: project.id, projectDir: project.dir, status, mode: 'scratch', verify: final, reportFile: path.join(project.dir, reportFile) };
    if (notReviewed) output.notReviewed = notReviewed;
    if (notReviewed && reviewGap) output.reviewGap = reviewGap;
    if (pagesNotTried) output.pagesNotTried = pagesNotTried;
    if (growth) output.growth = countsOf(growth);
    if (partial) output.partial = partial;
    if (releaseRefused) output.releaseRefused = releaseRefused;
    if (releaseOpen) output.releaseOpen = releaseOpen;
    if (inSteps?.steps) output.steps = inSteps.steps.map((step) => withNotes(step, notInPages));
    if (capability) output.capability = capability;
    return output;
  });
  return stored ?? finish(input, options, prepared, built, round + 1);
}

/** @param {StepOutcome} step @param {ReturnType<typeof notCalledByPages>} said about the features of the project @returns {StepOutcome} */
function withNotes(step, said) {
  const own = said.filter(({ id }) => id === step.id).map(({ text }) => text);
  return own.length === 0 ? step : { ...step, notes: [...step.notes ?? [], ...own] };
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
