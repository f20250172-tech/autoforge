// @ts-check
/**
 * What is stored about a project that is built in steps, and the only ways to change it. A run lives for hours or
 * days, so what it remembers of the project may be old. Therefore nothing is written from memory: every change reads
 * what is stored now and applies itself to that, in one transaction.
 */
import fs from 'node:fs';
import { ConfigError, ForgeError, NotFoundError } from '../core/errors.js';
import { isPlainObject } from '../core/util.js';
import { announceStep, dropStep, mapTexts, readGrowth, settleStep, textsOf, versionOf, withdrawStep } from './growth.js';
import { writeProjectFile } from './generate.js';
import { readRequestSecrets, redactSecrets } from './secrets.js';
import { markOutdated, shortVerify, standingWithStep } from './standing.js';
import { finishPromotion, forgetBefore } from './steps/promotion.js';

/**
 * @typedef {import('../types.js').ProjectGrowth} Growth
 * @typedef {import('../types.js').Project} Project
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {Pick<import('../types.js').Services, 'db' | 'projects' | 'paths' | 'clock'>} Services
 * @typedef {import('../types.js').ProjectSummary} Summary
 * @typedef {import('./steps/index.js').StepRecord} StepRecord
 * @typedef {(level: 'info' | 'warn', message: string) => void} Log
 * @typedef {{ wish?: string, quote?: string, stays?: string, later?: Growth['suggestions'], release?: boolean }} AboutStep see `PendingStep`
 * @typedef {{ run: string, version: number, what?: 'step' | 'check' }} Since the run that works on the project, and the version it began with
 */

/** Code of the error when another run has changed the project; trying the same run again cannot help. */
export const PROJECT_CHANGED = 'E_PROJECT_CHANGED';

/**
 * A run belongs to the state of the project it was started on. What it has added itself does not count.
 * @param {Growth} growth as it is stored now @param {Since} since
 * @throws {ForgeError} when another run has changed what is in the project
 */
export function assertUnchanged(growth, { run, version, what = 'step' }) {
  if (versionOf(growth) === version || growth.versionBy === run) return;
  throw new ForgeError(`The project has changed since this ${what} was started. Start it again as a new ${what}.`, { code: PROJECT_CHANGED });
}

/** @param {Services} services @param {string} id @returns {Project} that can be worked on */
export function openProject({ projects }, id) {
  const project = projects.get(id);
  if (!project || project.status === 'archived') throw new NotFoundError(`project ${id}. It may have been removed from the list`);
  return project;
}

/** @param {Services} services @param {string} id @returns {{ project: Project, growth: Growth, spec: Spec }} as it is stored now */
export function readStored(services, id) {
  const project = openProject(services, id);
  const growth = readGrowth(project.summary.growth, project.name);
  if (!fs.existsSync(project.dir)) throw new ConfigError(`The folder of "${project.name}" does not exist any more: ${project.dir}`);
  const { spec } = project.summary;
  if (!isPlainObject(spec) || !Array.isArray(spec.features) || typeof spec.summary !== 'string') {
    throw new ConfigError(`The specification of "${project.name}" is not stored any more, so nothing was changed. Restore the data folder of AutoForge from a copy, or build the project again.`);
  }
  return { project, growth, spec: /** @type {Spec} */ (spec) };
}

/**
 * Passwords and keys that people wrote about a project: in its request, in the wish of now, and in earlier wishes.
 * @param {Project} project @param {Growth} [growth] @param {string} [wish]
 */
export function secretsOf(project, growth, wish = '') {
  return readRequestSecrets([project.request, wish, ...(growth ? textsOf(growth) : [])].join('\n'));
}

/** @param {string[]} known @returns {(text: string) => string} */
const cleaner = (known) => (text) => (text === '' ? text : redactSecrets(text, { known }));

/** @param {Spec} spec @param {string[]} known @returns {Spec} */
export function cleanSpec(spec, known) {
  if (known.length === 0) return spec;
  const clean = cleaner(known);
  /** @type {(value: any) => any} */
  const each = (value) => (typeof value === 'string' ? clean(value) : Array.isArray(value) ? value.map(each)
    : isPlainObject(value) ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, each(one)])) : value);
  return each(spec);
}

/** @param {Growth} growth @param {string[]} known @returns {Growth} */
export const cleanGrowth = (growth, known) => (known.length === 0 ? growth : mapTexts(growth, cleaner(known)));

/**
 * Apply one change to what is stored now.
 * @param {Services} services @param {string} id @param {(growth: Growth) => Growth} change
 * @param {{ since?: Since, known?: string[], addToSpec?: boolean, by?: string, standing?: (project: Project, growth: Growth) => ReturnType<typeof standingWithStep> }} [options]
 *   `known`: values that are never stored; `addToSpec`: a kept feature that nobody had asked for before becomes part of the
 *   specification; `by`: the run whose state this is from now on, so that its end may store the status; `standing`: what
 *   the project says about itself after the change. The last two count only when something is changed
 * @returns {Growth} as it is stored now
 */
export function changeGrowth(services, id, change, { since, known, addToSpec = false, by, standing } = {}) {
  return services.db.tx(() => {
    const project = openProject(services, id);
    const stored = readGrowth(project.summary.growth, project.name);
    if (since) assertUnchanged(stored, since);
    const secret = known ?? secretsOf(project, stored).masked;
    const next = change(stored);
    const growth = cleanGrowth(next, secret);
    const { spec } = project.summary;
    const wider = spec && addToSpec ? { spec: cleanSpec(withKept(spec, growth), secret) } : {};
    const now = next === stored ? undefined : standing?.(project, growth);
    services.projects.update(id, {
      ...(now ? { status: now.status } : {}), ...(by && next !== stored ? { lastRunId: by } : {}),
      summary: { ...project.summary, ...wider, growth, ...(now ? { ...now.summary, knownIssues: now.summary.knownIssues?.map(cleaner(secret)) } : {}) },
    });
    return growth;
  });
}

/** @param {Spec} spec @param {Growth} growth @returns {Spec} with every feature that is in the project */
function withKept(spec, growth) {
  const added = growth.features.filter(({ id, state }) => state === 'kept' && !spec.features.some((feature) => feature.id === id));
  return added.length === 0 ? spec : {
    ...spec, features: [...spec.features, ...added.map(({ id, title, description, statements, needs = [] }) => ({ id, title, description, acceptance: statements.map(({ text }) => text), needs }))],
  };
}

/** The readable copy for people. It is never read back. @param {Services} services @param {string} id @param {string[]} [known] */
export function writeCopy(services, id, known) {
  const { project, growth, spec } = readStored(services, id);
  writeProjectFile(project.dir, 'forge.spec.json', redactSecrets(`${JSON.stringify({ spec, growth }, null, 2)}\n`, { known: known ?? secretsOf(project, growth).masked }));
}

/**
 * A step is in the project. In the same transaction everything that the project says about itself is brought up to date,
 * because the run may never come to its end; README and report say that they are older. Nothing happens the second time.
 * @param {Services} services @param {string} id
 * @param {AboutStep & { run: string, record: StepRecord, checked?: Summary['verify'] }} step `run`: that has built it
 * @param {{ since?: Since, known?: string[], log?: Log, settle?: (growth: Growth) => Growth }} [options] `settle`: when more has to be compared first
 * @returns {{ growth: Growth, isNew: boolean }} `isNew`: it was not stored as kept before
 */
export function settleInProject(services, id, step, { since, known, log = () => {}, settle = (now) => settleStep(now, step) } = {}) {
  const { run, record, release } = step;
  const checked = step.checked ?? (record.verify ? shortVerify(record.verify) : undefined);
  let isNew = false;
  const growth = changeGrowth(services, id, (now) => {
    const next = settle(now);
    isNew = next !== now;
    return next;
  }, { since, known, addToSpec: true, by: run, standing: (project, next) => standingWithStep(project, next, { run, record, checked, release }) });
  if (isNew) {
    const failed = markOutdated(openProject(services, id).dir, `${record.id} ${record.title}`);
    if (failed.length > 0) log('warn', `these files say nothing about the new step yet and could not be marked: ${failed.join(', ')}`);
  }
  return { growth, isNew };
}

/**
 * What the step engine tells while it moves a step into the project.
 * @param {Services} services @param {string} id
 * @param {AboutStep & { since: Since, known: string[], log?: Log, onSettled?: () => void }} about `onSettled`: the step has just come in,
 *   so what the checks said about it is true of the project at this moment
 * @returns {import('./steps/index.js').PromotionStore}
 */
export function promotionStore(services, id, { since, known, log, onSettled = () => {}, ...about }) {
  const change = (/** @type {(growth: Growth) => Growth} */ apply) => void changeGrowth(services, id, apply, { since, known, addToSpec: true });
  return {
    isDone(record) {
      const { growth } = readStored(services, id);
      return growth.versionBy === since.run && growth.features.some((f) => f.id === record.id && f.state === 'kept' && f.number === record.number);
    },
    announce: (step) => change((growth) => announceStep(growth, { run: since.run, wish: '', later: [], ...about, ...step })),
    withdraw: () => change(withdrawStep),
    settle(record) {
      if (settleInProject(services, id, { ...about, run: since.run, record }, { since, known, log }).isNew) onSettled();
    },
  };
}

/**
 * End a promotion that a run was interrupted in, whoever's it was. Only call this when no other run works on the
 * project: the promotion of a live run is not interrupted.
 * @param {Services} services @param {string} id @param {Log} [log]
 * @returns {Promise<Growth>} as it is stored now
 */
export async function settlePending(services, id, log = () => {}) {
  const { project, growth } = readStored(services, id);
  const { pending } = growth;
  if (!pending) return growth;
  const name = `${pending.record.id} ${pending.record.title}`;
  const end = await finishPromotion(services.paths, project, pending);
  const why = `interrupted while it was moved in${end.foreign.length > 0 ? `; ${end.foreign.slice(0, 5).join(', ')} had been changed by hand and stayed as it is` : ''}`;
  const isSame = (/** @type {Growth} */ now) => now.pending?.run === pending.run && now.pending.name === pending.name;
  const step = { ...pending, record: { ...pending.record, ...(end.commit ? { commit: end.commit } : {}) } };
  const settled = end.kept ? settleInProject(services, id, step, { log, settle: (now) => (isSame(now) ? settleStep(now, step) : now) }).growth
    : changeGrowth(services, id, (now) => (isSame(now) ? dropStep(now, pending, { at: services.clock.now(), why }) : now), { addToSpec: true });
  if (end.kept) writeCopy(services, id);
  await forgetBefore(services.paths, project.slug);
  log(end.kept ? 'info' : 'warn', end.kept ? `a run was interrupted while it moved "${name}" into the project; that is finished now, and it is kept`
    : `a run was interrupted while it moved "${name}" into the project; it could not be finished, so the project is as it was before`);
  return settled;
}

/**
 * A person says that a wish of the request does not matter any more.
 * @param {Services} services @param {string} id @param {string} quote as it is stored @returns {Growth}
 */
export function strikeUnmet(services, id, quote) {
  return changeGrowth(services, id, (growth) => ({ ...growth, unmet: growth.unmet.filter((wish) => wish.quote !== quote) }));
}
