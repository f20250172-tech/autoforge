// @ts-check
/** What happens after a run was created: wait for it or leave it to the daemon, and then say how it ended. */
import path from 'node:path';
import { countsOf, openIn, partialLabel } from '../builder/growth.js';
import { RELEASE_OPEN } from '../builder/standing.js';
import { cleanText, oneLine } from './output.js';
import { findDaemon, followRun, isFinished, statusText } from './follow.js';
import { isDeepReport, reportLines } from './report-text.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').Run} Run */
/** @typedef {import('../types.js').Project} Project */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/**
 * Why nothing works on what is waiting, and what to do about it.
 * @param {CommandContext} ctx @param {App} app @param {boolean} needsModel
 * @returns {string | null} null when AutoForge is working
 */
export function whatIsMissing(ctx, app, needsModel) {
  if (needsModel && !app.services.llm.status().configured) {
    return `No language model is set up yet, and nothing works without one. Set one up with: ${ctx.cmd('setup')}`;
  }
  return findDaemon(ctx) ? null : `Nothing is working on it yet. Start AutoForge with: ${ctx.cmd('start')}`;
}

/**
 * @param {CommandContext} ctx @param {App} app @param {Run} run @param {boolean} wait
 * @returns {Promise<number>} exit code: 0 when the run succeeded, or was queued as asked
 */
export async function handleRun(ctx, app, run, wait) {
  const { out } = ctx;
  if (!wait) {
    if (out.json({ run, daemonRunning: findDaemon(ctx) !== null })) return 0;
    out.print(`Queued: ${oneLine(run.title)}`);
    out.print(`Run id: ${run.id}`);
    // Some workflows need no model.
    out.info(whatIsMissing(ctx, app, run.kind !== 'workflow')
      ?? `AutoForge is running and will work on it. Watch it with: ${ctx.cmd(`logs ${run.id} --follow`)}`);
    if (run.kind === 'research') out.info(`The answer is kept. Read it later with: ${ctx.cmd('research notes')}`);
    return 0;
  }
  out.info(`Run id: ${run.id}`);
  if (findDaemon(ctx)) {
    out.info('AutoForge is already running, so the work happens there. This window shows the progress.');
  }
  const final = await followRun(ctx, app, run.id);
  const project = final.projectId ? app.services.projects.get(final.projectId) : undefined;
  if (!out.json({ run: final, project: project ?? null })) printOutcome(ctx, app, final, project);
  if (ctx.interruptible().aborted && !isFinished(final)) return 130;
  // A step that was asked for and is not in the project is no success for a script, although the run did its work.
  const { steps = [] } = /** @type {Partial<import('../types.js').BuildOutput>} */ (final.output ?? {});
  return final.status === 'succeeded' && !steps.some((step) => step.state !== 'kept') ? 0 : 1;
}

/** Trying such a run again can only end the same way; what helps is in the message, or below. */
const FINAL_ERRORS = ['E_PROJECT_CHANGED', 'E_NOT_IN_STEPS', 'E_VALIDATION'];

const lowerFirst = (/** @type {string} */ text) => `${text[0].toLowerCase()}${text.slice(1)}`;

/** @param {CommandContext} ctx @param {App} app @param {Run} run @param {Project} [project] */
export function printOutcome(ctx, app, run, project) {
  const { out } = ctx;
  if (!isFinished(run)) {
    if (ctx.interruptible().aborted) return;
    out.print(`Not finished: ${statusText(run.status)} (run ${run.id})`);
    if (project) printMovedIn(ctx, run, project);
    return;
  }
  out.info();
  if (run.status !== 'succeeded') {
    const reason = run.error?.message ? `: ${run.error.message}` : '.';
    out.print(run.status === 'cancelled' ? 'The run was cancelled.' : `It did not work${reason}`, 'red');
    if (project) out.print(`What exists so far is in ${project.dir}`);
    if (run.error?.code === 'E_CONFIG') out.info(`Check your model providers with: ${ctx.cmd('doctor')}`);
    out.info(`See what happened: ${ctx.cmd(`logs ${run.id}`)}`);
    if (project && printMovedIn(ctx, run, project)) {
      out.print(`To run all checks and bring its report up to date: ${ctx.cmd(`check ${project.slug}`)}`);
    }
    const again = nextTry(ctx, run, project);
    if (again) out.info(again);
    return;
  }
  const output = /** @type {any} */ (run.output) ?? {};
  if (run.kind === 'build') printBuild(ctx, app, output, project);
  else if (run.kind === 'research') printAnswer(ctx, output);
  else {
    out.print('Finished. Result:', 'green');
    out.print(typeof output === 'string' ? output : JSON.stringify(output, null, 2));
  }
}

/**
 * A run that did not come to its end may have moved a step in before that. The project then has it, whatever became of the
 * run, and what nobody has looked at or decided yet is said with it.
 * @param {CommandContext} ctx @param {Run} run @param {Project} project @returns {boolean} whether there was something to say
 */
function printMovedIn({ out }, run, { summary: { growth, knownIssues = [] } }) {
  if (run.kind !== 'build') return false;
  const names = (growth?.features ?? []).filter((feature) => feature.state === 'kept' && feature.run === run.id).map(({ id, title }) => `${id} ${oneLine(title)}`);
  if (names.length === 0 && growth?.versionBy !== run.id) return false;
  out.print(names.length === 0 ? 'What it had finished before that is in the project.' : `In the project already: ${names.join(', ')}`);
  if (knownIssues.length > 0) out.print('Still open in the project:');
  for (const issue of knownIssues) out.print(`  - ${oneLine(issue)}`);
  return true;
}

/** @param {CommandContext} ctx @param {Run} run @param {Project} [project] @returns {string} what a person can do now; '' when nothing helps */
function nextTry(ctx, run, project) {
  const code = run.error?.code ?? '';
  if (run.status === 'failed' && FINAL_ERRORS.includes(code) && run.kind === 'build') {
    if (code !== 'E_PROJECT_CHANGED' || !project) return '';
    const { step } = /** @type {Partial<import('../types.js').BuildInput>} */ (run.input);
    const { check, strike } = /** @type {Partial<import('../types.js').BuildInput>} */ (run.input);
    if (check || strike) return `Start a new check: ${ctx.cmd(`check ${project.slug}`)}`;
    if (step?.unmet !== undefined) return `See which wishes are still open: ${ctx.cmd(`steps ${project.slug}`)}`; // the numbers may be others now
    return `Start it again: ${ctx.cmd(`step ${project.slug} ${step?.wish ? `"${oneLine(step.wish).replaceAll('"', "'")}"` : '--missing'}`)}`;
  }
  const retry = ctx.cmd(`retry ${run.id} --wait`);
  return code === 'E_NOT_GREEN' ? `When that is in order, try again (all checks run anew): ${retry}` : `Try again from where it stopped: ${retry}`;
}

/**
 * @param {CommandContext} ctx @param {App} app @param {import('../types.js').BuildOutput} output
 * @param {Project} [project]
 */
function printBuild(ctx, app, output, project) {
  const { out } = ctx;
  if (output.workflowId) {
    const workflow = app.services.workflows.get(output.workflowId);
    out.print(`The workflow "${workflow?.name ?? output.workflowId}" is saved.`, 'green');
    out.print(workflow?.enabled === false
      ? 'It would start by itself, so it is switched off until you say so: '
        + ctx.cmd(`workflow enable ${output.workflowId}`)
      : `Run it with: ${ctx.cmd(`workflow run ${output.workflowId} --wait`)}`);
    return;
  }
  for (const step of output.steps ?? []) printStep(ctx, step, project);
  if (output.outdated && project) ctx.out.print(`Another run has checked this project since, so nothing was stored now. To check it again: ${ctx.cmd(`check ${project.slug}`)}`, 'yellow');
  if (project) printProject(ctx, project);
  if (output.capability?.installed) {
    out.print(`Installed as the capability "${output.capability.name}" ${output.capability.version}.`);
    warnRestart(ctx, 'its tools');
  }
}

/** @param {CommandContext} ctx @param {import('../types.js').StepOutcome} step what became of it @param {Project} [project] */
function printStep(ctx, { id, title, state, statements, why = '', lastFailedDir, wishStays, notes = [] }, project) {
  const { out } = ctx;
  if (state === 'kept') {
    out.print(`Kept: ${id} ${oneLine(title)}`, 'green');
    printStatements(ctx, statements);
    for (const note of notes) out.print(`  Note: ${oneLine(note)}`, 'yellow');
    const place = wishStays ? (project?.summary.growth?.unmet ?? []).findIndex(({ quote }) => quote === wishStays.quote) : -1;
    if (project && wishStays && place >= 0) {
      out.print(`  The wish "${oneLine(wishStays.quote)}" is still on the list of what is not built, because ${oneLine(wishStays.why)}.`, 'yellow');
      out.print(`  If this covers it, take it off the list: ${ctx.cmd(`steps ${project.slug} --strike ${place + 1}`)}`);
    }
  } else {
    out.print(`${oneLine(title)}: Not kept, because ${oneLine(why)}`, 'yellow');
    if (lastFailedDir) out.print(`  The attempt can be read in ${lastFailedDir}`);
    out.print('  Nothing was changed in the project.');
  }
  out.print();
}

/**
 * The statements of a feature that is in a project, with the test that stands for each.
 * @param {CommandContext} ctx @param {import('../types.js').GrowthFeature['statements']} statements
 */
export function printStatements(ctx, statements) {
  for (const { id, text, test, alreadyTrue } of statements) {
    ctx.out.print(`  ${id} ${oneLine(text)}`);
    ctx.out.print(`       ${test ? `tested in ${test}` : 'no test stands for this'}${alreadyTrue ? ' (was already true before this step)' : ''}`);
  }
}

/** Details of a project, as after a build. @param {CommandContext} ctx @param {Project} project */
export function printProject(ctx, project) {
  const { out } = ctx;
  const { verify, run, todo = [], knownIssues = [], reportFile, notReviewed, reviewGap, pagesNotTried, growth, partial, releaseRefused, releaseOpen } = project.summary;
  const tests = verify?.testsPassed == null
    ? ''
    : `, ${verify.testsPassed} tests passed${verify.testsFailed ? `, ${verify.testsFailed} failed` : ''}`;
  const status = {
    // The checks decide "verified"; a review that could not take place is said at once, because the code was then
    // read by nobody but the model that wrote it.
    verified: notReviewed
      ? reviewGap
        ? `checks passed, ${reviewGap.files > 0 ? `${reviewGap.files} of ${reviewGap.of} source files ` : ''}not reviewed - every check ran and passed${tests}; ${notReviewed}`
        : `checks passed, not reviewed - every check ran and passed${tests}; no second model read the code (${notReviewed})`
      : `verified - every check ran and passed${tests}`,
    unverified: releaseRefused
      ? `NOT verified - you did not approve the release${releaseRefused.comment ? ` ("${oneLine(releaseRefused.comment)}")` : ''}${tests}`
      : releaseOpen && verify?.ok && !(growth && openIn(growth).length > 0)
      ? `checks passed, not released - ${RELEASE_OPEN}${tests}`
      : pagesNotTried
      ? `checks passed, pages not tried in a browser - every other check ran and passed${tests}; ${pagesNotTried}`
      : growth && partial
      ? `${lowerFirst(partialLabel(countsOf(growth)))} - every check ran and passed${tests}; ${partial}`
      : `NOT verified - something failed or was not checked${tests}`,
    building: 'still being built',
    failed: 'the build failed',
    archived: 'removed from the list',
  }[project.status];
  out.print(project.name, 'bold');
  out.print(
    `  Status:   ${status}`,
    project.status === 'verified' && !notReviewed ? 'green' : project.status === 'archived' ? undefined : 'yellow',
  );
  out.print(`  Folder:   ${project.dir}`);
  if (reportFile) out.print(`  Report:   ${path.join(project.dir, reportFile)}`);
  if (run?.cmd) {
    out.print(`  Try it:   ${ctx.cmd(`run-project ${project.slug}`)}`);
    out.print(`  By hand:  ${run.cmd} ${run.args.join(' ')}   (in the folder above)`);
  }
  if (growth?.features.some(({ state }) => state !== 'kept')) out.print(`  Missing:  build it with ${ctx.cmd(`step ${project.slug} --missing`)}`);
  if (growth) out.print(`  Add more: ${ctx.cmd(`step ${project.slug} "what to add"`)}`);
  for (const [title, items] of /** @type {const} */ ([['Left for you to do', todo], ['Known problems', knownIssues]])) {
    if (items.length === 0) continue;
    out.print();
    out.print(`${title}:`, 'bold');
    for (const item of items) out.print(`  - ${oneLine(item)}`);
  }
}

/**
 * An answer with its sources. A deep report names them itself, with the words that were used; in a window its wide table
 * is set as a list, and a file or another program gets it as it was written.
 * @param {CommandContext} ctx
 * @param {{ answerMd?: string, citations?: Array<{ n: number, title: string, uri: string }> }} output
 */
export function printAnswer({ out }, { answerMd = '', citations = [] }) {
  const isReport = isDeepReport(answerMd);
  if (isReport && Number.isFinite(out.width)) {
    for (const { text, style } of reportLines(answerMd, out.width)) out.print(text, style);
  } else {
    out.print(cleanText(answerMd).trim() || 'There is no answer.');
  }
  if (isReport || citations.length === 0) return;
  out.print();
  out.print('Sources:', 'bold');
  for (const { n, title, uri } of citations) {
    out.print(`  [${n}] ${oneLine(title)}${uri ? ` - ${oneLine(uri)}` : ''}`);
  }
}

/** The daemon reads tools and providers when it starts. @param {CommandContext} ctx @param {string} what */
export function warnRestart(ctx, what) {
  if (!findDaemon(ctx)) return;
  ctx.out.warn(
    `AutoForge is running right now. It will use ${what} after a restart: press Ctrl+C in its window, then run `
      + ctx.cmd('start'),
  );
}
