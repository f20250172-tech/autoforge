// @ts-check
/**
 * A new plan for a build whose plan could not be carried out.
 *
 * A finished step is never done again, and that is what makes a retry cheap. For a plan that made the build crash it is
 * wrong: every retry would crash in the same place. So such a plan is marked as failed, and a retry asks for another
 * one. All steps that follow from a plan have the number of that plan in their key, because their results belong to it.
 *
 * Cost: a person starts each retry, and a retry asks for one plan as the first build did (at most three requests).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ForgeError, errorMessage } from '../core/errors.js';
import { checkpoint } from './checkpoints.js';

/** @typedef {import('../types.js').RunContext<any>} RunContext */

/** What the file system says when a path of the plan cannot be a file. A full disk or missing rights are not the plan's fault. */
const PATH_ERRORS = new Set(['EISDIR', 'ENOTDIR', 'EEXIST', 'ENOENT', 'ENAMETOOLONG', 'EINVAL', 'E_POLICY']);
const FAILED = 'plan:failed:';

/** Whether a planned path could not be written, so that another plan is needed. @param {unknown} err @returns {boolean} */
export function isPathError(err) {
  return PATH_ERRORS.has(/** @type {{ code?: string }} */ (err)?.code ?? '');
}

/**
 * The plan that this build is working with.
 * @template {RunContext} C
 * @param {C} ctx
 * @returns {{ ctx: C, isNew: boolean, failed: string | undefined, guard: <T>(work: () => Promise<T>) => Promise<T> }}
 *   `ctx`: for the step that plans and all that follow; `isNew`: an earlier plan has failed, for the reason `failed`;
 *   `guard`: for work that writes the planned files
 */
export function currentPlan(ctx) {
  const failures = ctx.services.engine.listSteps(ctx.runId).filter((step) => step.key.startsWith(FAILED) && step.status === 'done');
  const round = failures.length + 1;
  const last = failures.at(-1)?.result;
  return {
    ctx: round === 1 ? ctx : withKeys(ctx, `plan${round}:`),
    isNew: round > 1,
    failed: typeof last === 'string' ? last : undefined,
    async guard(work) {
      try {
        return await work();
      } catch (err) {
        if (!isPathError(err)) throw err;
        const why = errorMessage(err);
        await ctx.step(`${FAILED}${round}`, () => why);
        throw new ForgeError(`The files of this build could not be written as they were planned (${why}). Retry the build: it then asks for a new plan.`, { code: 'E_PLAN' });
      }
    },
  };
}

/**
 * Remove what an earlier plan has left in the project folder. Its last state stays in the history of the project.
 * @param {string} projectDir @param {AbortSignal} signal
 */
export async function clearForNewPlan(projectDir, signal) {
  await checkpoint(projectDir, 'before a new plan', signal);
  for (const name of fs.readdirSync(projectDir)) {
    if (name !== '.git') fs.rmSync(path.join(projectDir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * The same context with other keys for everything durable. Prefixes add up: `withKeys(withKeys(ctx, 'a:'), 'b:')` stores
 * the step `x` as `a:b:x`.
 * @template {RunContext} C @param {C} ctx @param {string} prefix @returns {C}
 */
export function withKeys(ctx, prefix) {
  /** @type {Partial<RunContext>} */
  const own = {
    step: (key, fn, options) => ctx.step(prefix + key, fn, options),
    human: (key, request) => ctx.human(prefix + key, request),
    sleep: (key, ms) => ctx.sleep(prefix + key, ms),
    sleepUntil: (key, epochMs) => ctx.sleepUntil(prefix + key, epochMs),
    child: (key, run) => ctx.child(prefix + key, run),
  };
  return Object.create(ctx, Object.fromEntries(Object.entries(own).map(([name, value]) => [name, { value }])));
}
