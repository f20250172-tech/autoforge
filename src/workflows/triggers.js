// @ts-check
/**
 * Starts workflows on schedules, webhooks and events.
 *
 * Fire times live in `trigger_state`, so a schedule survives restarts. A fire missed while AutoForge was off
 * happens once at the next tick, however many periods have passed.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { nextCronTime } from '../core/cron.js';
import { AuthError, ForgeError, NotFoundError, errorMessage } from '../core/errors.js';
import { evaluateCondition } from '../core/template.js';
import { getPath, safeJsonParse } from '../core/util.js';

/**
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').EventBus} EventBus
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('../types.js').Run} Run
 * @typedef {import('../types.js').SecretStore} SecretStore
 * @typedef {import('../types.js').TriggerManager} TriggerManager
 * @typedef {import('../types.js').WorkflowRecord} WorkflowRecord
 * @typedef {import('../types.js').WorkflowStore} WorkflowStore
 * @typedef {import('../types.js').WorkflowTrigger} WorkflowTrigger
 */

const SECRET_HEADER = 'x-forge-secret';
/** Headers passed on to the run. Others may carry credentials, which must not end up in the run history. */
const FORWARDED_HEADERS = ['content-type', 'user-agent'];
/** Longest chain of causes followed when looking for a feedback loop. */
const MAX_CAUSES = 100;

/**
 * @param {{ db: Db, clock: Clock, bus: EventBus, workflows: WorkflowStore, secrets: Pick<SecretStore, 'get'>,
 *   logger: Logger }} deps
 * @returns {TriggerManager}
 */
export function createTriggerManager({ db, clock, bus, workflows, secrets, logger }) {
  /** Schedule triggers of all enabled workflows. */
  function schedules() {
    return enabledTriggers(workflows).flatMap(({ workflow, trigger, index }) =>
      trigger.type === 'schedule' ? [{ workflow, trigger, index }] : [],
    );
  }

  /** @param {string} workflowId @param {number} index @returns {number | null} */
  function storedFireTime(workflowId, index) {
    const row = db.get('SELECT next_fire_at FROM trigger_state WHERE workflow_id = ? AND trigger_index = ?', [
      workflowId,
      index,
    ]);
    return /** @type {number | null | undefined} */ (row?.next_fire_at) ?? null;
  }

  /** @param {Array<{ workflow: WorkflowRecord, index: number }>} current */
  function removeObsoleteState(current) {
    const wanted = new Set(current.map(({ workflow, index }) => `${workflow.id} ${index}`));
    for (const row of db.all('SELECT workflow_id, trigger_index FROM trigger_state')) {
      if (wanted.has(`${row.workflow_id} ${row.trigger_index}`)) continue;
      db.run('DELETE FROM trigger_state WHERE workflow_id = ? AND trigger_index = ?', [
        /** @type {string} */ (row.workflow_id),
        /** @type {number} */ (row.trigger_index),
      ]);
    }
  }

  /**
   * Move a due trigger to its next time.
   * @param {string} workflowId @param {number} index @param {number} due @param {number} next
   * @returns {boolean} false when another process was faster
   */
  function advance(workflowId, index, due, next) {
    return db.run(
      `UPDATE trigger_state SET next_fire_at = ?, last_fired_at = ?
       WHERE workflow_id = ? AND trigger_index = ? AND next_fire_at = ?`,
      [next, clock.now(), workflowId, index, due],
    ).changes === 1;
  }

  /**
   * @param {WorkflowRecord} workflow
   * @param {Extract<WorkflowTrigger, { type: 'schedule' }>} trigger
   * @param {number} index
   * @returns {Run | null}
   */
  function fireIfDue(workflow, trigger, index) {
    const now = clock.now();
    const due = storedFireTime(workflow.id, index);
    if (due !== null && due > now) return null;
    const next = nextCronTime(trigger.cron, now);
    if (due === null) {
      db.run(
        `INSERT INTO trigger_state (workflow_id, trigger_index, next_fire_at) VALUES (?, ?, ?)
         ON CONFLICT (workflow_id, trigger_index) DO UPDATE SET next_fire_at = excluded.next_fire_at`,
        [workflow.id, index, next],
      );
      return null;
    }
    try {
      // Together, so that a crash in between neither loses the run nor starts it twice.
      return db.tx(() =>
        advance(workflow.id, index, due, next)
          ? workflows.start(workflow.id, trigger.input, { trigger: 'schedule' })
          : null,
      );
    } catch (err) {
      // An input that does not fit fails the same way at every tick, so wait for the next regular time. Database
      // trouble (not a ForgeError) passes: then the trigger stays due.
      if (err instanceof ForgeError) advance(workflow.id, index, due, next);
      throw err;
    }
  }

  /**
   * Whether the event was caused, directly or through any chain of child runs and event triggers, by a run of
   * this workflow. Starting it again would then repeat for ever.
   * @param {string} workflowId @param {Record<string, unknown>} payload
   */
  function isOwnEcho(workflowId, payload) {
    if (payload.workflowId === workflowId) return true;
    /** @type {unknown[]} */
    const pending = [payload.runId];
    /** @type {Set<unknown>} */
    const seen = new Set();
    for (let runId = pending.pop(); seen.size < MAX_CAUSES; runId = pending.pop()) {
      if (typeof runId === 'string' && !seen.has(runId)) {
        seen.add(runId);
        const row = db.get('SELECT workflow_id, parent_run_id, trigger, input FROM runs WHERE id = ?', [runId]);
        if (row?.workflow_id === workflowId) return true;
        pending.push(row?.parent_run_id);
        if (row?.trigger === 'event') {
          pending.push(getPath(safeJsonParse(/** @type {string} */ (row.input), null), 'input.payload.runId'));
        }
      }
      if (pending.length === 0) return false;
    }
    return true; // a chain this long is a loop in all but name
  }

  /** @param {string} topic @param {Record<string, unknown>} payload */
  function onEvent(topic, payload) {
    for (const { workflow, trigger } of enabledTriggers(workflows)) {
      if (trigger.type !== 'event' || !matchesTopic(trigger.event, topic)) continue;
      try {
        if (trigger.where !== undefined && !evaluateCondition(trigger.where, { payload })) continue;
        if (isOwnEcho(workflow.id, payload)) continue;
        workflows.start(workflow.id, { event: topic, payload }, { trigger: 'event' });
      } catch (err) {
        logger.warn(`Could not start the workflow "${workflow.id}" for the event ${topic}: ${errorMessage(err)}`);
      }
    }
  }

  /** @param {string} name @returns {string | undefined} */
  function readSecret(name) {
    try {
      const value = secrets.get(name);
      if (!value) {
        logger.warn(`A webhook was refused because its secret "${name}" is not stored. Add it in the settings.`);
      }
      return value;
    } catch (err) {
      logger.error(`A webhook was refused because its secret "${name}" cannot be read: ${errorMessage(err)}`);
      return undefined;
    }
  }

  return {
    tick() {
      const current = schedules();
      removeObsoleteState(current);
      /** @type {Run[]} */
      const started = [];
      for (const { workflow, trigger, index } of current) {
        try {
          const run = fireIfDue(workflow, trigger, index);
          if (run) started.push(run);
        } catch (err) {
          const what = `The schedule "${trigger.cron}" of the workflow "${workflow.id}"`;
          logger.warn(`${what} could not start a run: ${errorMessage(err)}`);
        }
      }
      return started;
    },

    handleWebhook(workflowId, path, request) {
      const workflow = workflows.get(workflowId);
      const wanted = path.replace(/^\/+|\/+$/g, '');
      const candidates = workflow?.enabled ? (workflow.definition.triggers ?? []) : [];
      const trigger = candidates.find((t) => t.type === 'webhook' && t.path.replace(/\/+$/, '') === wanted);
      if (trigger?.type !== 'webhook') throw new NotFoundError(`webhook ${workflowId}/${wanted}`);
      if (trigger.secretRef !== undefined) {
        const expected = readSecret(trigger.secretRef);
        const given = headerValue(request.headers, SECRET_HEADER);
        if (!expected || given === undefined || !sameSecret(given, expected)) {
          throw new AuthError(`The header ${SECRET_HEADER} is missing or wrong`);
        }
      }
      /** @type {Record<string, string>} */
      const headers = {};
      for (const name of FORWARDED_HEADERS) {
        const value = headerValue(request.headers, name);
        if (value !== undefined) headers[name] = value;
      }
      return workflows.start(workflowId, { body: request.body ?? null, headers }, { trigger: 'webhook' });
    },

    attach: () => bus.on('*', onEvent),

    upcoming(limit = 10) {
      const now = clock.now();
      return schedules()
        .flatMap(({ workflow, trigger, index }) => {
          try {
            const at = storedFireTime(workflow.id, index) ?? nextCronTime(trigger.cron, now);
            return [{ workflowId: workflow.id, name: workflow.name, at, cron: trigger.cron }];
          } catch {
            return []; // an expression that never fires; tick() reports it
          }
        })
        .sort((a, b) => a.at - b.at)
        .slice(0, Math.max(0, limit));
    },
  };
}

/**
 * @param {WorkflowStore} workflows
 * @returns {Array<{ workflow: WorkflowRecord, trigger: WorkflowTrigger, index: number }>}
 */
function enabledTriggers(workflows) {
  return workflows
    .list()
    .filter((workflow) => workflow.enabled)
    .flatMap((workflow) => {
      const triggers = workflow.definition.triggers ?? [];
      return triggers.map((trigger, index) => ({ workflow, trigger, index }));
    });
}

/** The pattern rules of EventBus.on. @param {string} pattern @param {string} topic */
function matchesTopic(pattern, topic) {
  if (pattern === '*') return true;
  return pattern.endsWith('.*') ? topic.startsWith(pattern.slice(0, -1)) : topic === pattern;
}

/** @param {Record<string, string | string[] | undefined>} headers @param {string} name lower case */
function headerValue(headers, name) {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return typeof entry?.[1] === 'string' ? entry[1] : undefined;
}

/**
 * Comparing digests takes the same time for every input and does not reveal the length.
 * @param {string} a @param {string} b
 */
function sameSecret(a, b) {
  /** @param {string} text */
  const digest = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}
