// @ts-check
/**
 * Durable run engine.
 *
 * A run is a registered handler (plain async code) plus JSON input. The handler is re-entered from the top after
 * every suspension or restart; `ctx.step` memoises completed steps in SQLite so re-entry is cheap and safe.
 * Suspensions (human gate, exhausted LLM quota, timers, pause, end of the production hours, waiting for a child run)
 * are SuspendSignals, not failures. See docs/ARCHITECTURE.md §6.
 */
import {
  CancelledError,
  ConfigError,
  ConflictError,
  ForgeError,
  LlmUnavailableError,
  NotFoundError,
  SuspendSignal,
  ValidationError,
  isCancelled,
  isSuspend,
  serializeError,
} from '../core/errors.js';
import { validate } from '../core/schema-validate.js';
import { newId, safeJsonParse, sleep } from '../core/util.js';
import { newWorkerName, workerOf } from './worker.js';

/**
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').EventBus} EventBus
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('../types.js').Services} Services
 * @typedef {import('../types.js').Engine} Engine
 * @typedef {import('../types.js').Run} Run
 * @typedef {import('../types.js').NewRun} NewRun
 * @typedef {import('../types.js').RunStatus} RunStatus
 * @typedef {import('../types.js').RunStep} RunStep
 * @typedef {import('../types.js').RunEvent} RunEvent
 * @typedef {import('../types.js').RunEventType} RunEventType
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').RunHandler} RunHandler
 * @typedef {import('../types.js').RunFilter} RunFilter
 * @typedef {import('../types.js').HumanTask} HumanTask
 * @typedef {import('../types.js').HumanTaskRequest} HumanTaskRequest
 * @typedef {import('../types.js').LogLevel} LogLevel
 */

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
/** Why a run sleeps when its production window has closed; also how `tick` recognises such runs. */
const OUTSIDE_WINDOW = 'outside the production hours';
/** How long a parent parks while a child runs; the engine wakes it as soon as the child finishes. */
const CHILD_PARK_MS = 6 * 3600_000;

/** @param {any} row @returns {Run} */
function toRun(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    input: safeJsonParse(row.input, {}),
    output: row.output == null ? null : safeJsonParse(row.output, null),
    error: row.error == null ? null : safeJsonParse(row.error, null),
    priority: row.priority,
    parentRunId: row.parent_run_id ?? null,
    projectId: row.project_id ?? null,
    workflowId: row.workflow_id ?? null,
    backlogId: row.backlog_id ?? null,
    trigger: row.trigger,
    ignoreWindow: row.ignore_window === 1,
    progress: safeJsonParse(row.progress, {}),
    attempt: row.attempt,
    wakeAt: row.wake_at ?? null,
    waitReason: row.wait_reason ?? null,
    cancelRequested: row.cancel_requested === 1,
    pauseRequested: row.pause_requested === 1,
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
    updatedAt: row.updated_at,
  };
}

/** @param {any} row @returns {HumanTask} */
function toTask(row) {
  return {
    id: row.id,
    runId: row.run_id,
    stepKey: row.step_key,
    kind: row.kind,
    title: row.title,
    body: row.body ?? '',
    schema: row.schema ? safeJsonParse(row.schema, undefined) : undefined,
    options: row.options ? safeJsonParse(row.options, undefined) : undefined,
    status: row.status,
    answer: row.answer == null ? null : safeJsonParse(row.answer, null),
    answeredVia: row.answered_via ?? null,
    createdAt: row.created_at,
    answeredAt: row.answered_at ?? null,
  };
}

/**
 * @param {{ db: Db, bus: EventBus, clock: Clock, logger: Logger, getServices: () => Services,
 *   getConcurrency?: () => number, heartbeatMs?: number, orphanAfterMs?: number, sleepFn?: typeof sleep }} deps
 * @returns {Engine & { recoverOrphans(options?: { force?: boolean }): number }}
 */
export function createEngine(deps) {
  const { db, bus, clock, logger } = deps;
  const heartbeatMs = deps.heartbeatMs ?? 10_000;
  const orphanAfterMs = deps.orphanAfterMs ?? 60_000;
  const sleepFn = deps.sleepFn ?? sleep;
  const workerId = newWorkerName();
  /** @type {Map<string, RunHandler>} */
  const kinds = new Map();
  /** @type {Map<string, { controller: AbortController, promise: Promise<void> }>} */
  const active = new Map();
  let shuttingDown = false;

  /** @typedef {() => { at: number | null } | null} ClosedUntil see `Engine.tick` */

  /** @param {string} id @returns {Run | undefined} */
  function findRun(id) {
    const row = db.get('SELECT * FROM runs WHERE id = ?', [id]);
    return row ? toRun(row) : undefined;
  }

  /** @param {string} id @returns {Run} */
  function getRun(id) {
    const run = findRun(id);
    if (!run) throw new NotFoundError(`run ${id}`);
    return run;
  }

  /**
   * @param {string} runId @param {RunEventType} type @param {string} message
   * @param {Record<string, unknown>} [data] @param {LogLevel} [level]
   */
  function addEvent(runId, type, message, data = {}, level = 'info') {
    const ts = clock.now();
    let json = '{}';
    try {
      json = JSON.stringify(data) ?? '{}';
    } catch {
      json = '{}';
    }
    const { lastInsertRowid } = db.run('INSERT INTO run_events (run_id, ts, level, type, message, data) VALUES (?, ?, ?, ?, ?, ?)', [
      runId,
      ts,
      level,
      type,
      String(message).slice(0, 4000),
      json,
    ]);
    bus.emit('run.event', { id: lastInsertRowid, runId, ts, level, type, message, data });
  }

  /** @param {string} runId @param {RunStatus} status @param {string} [detail] */
  function announce(runId, status, detail) {
    addEvent(runId, 'status', detail ? `${status}: ${detail}` : status, { status });
    bus.emit('run.status', { runId, status });
  }

  /** @type {Engine['createRun']} */
  function createRun(spec) {
    if (!spec.kind || !spec.title) throw new ValidationError('A run needs a kind and a title');
    const id = newId('run', clock.now());
    const now = clock.now();
    let input = '{}';
    try {
      input = JSON.stringify(spec.input ?? {});
    } catch {
      throw new ValidationError('Run input must be JSON-serialisable');
    }
    db.run(
      `INSERT INTO runs (id, kind, title, status, input, priority, parent_run_id, project_id, workflow_id, backlog_id,
         trigger, ignore_window, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        spec.kind,
        String(spec.title).slice(0, 200),
        input,
        spec.priority ?? 0,
        spec.parentRunId ?? null,
        spec.projectId ?? null,
        spec.workflowId ?? null,
        spec.backlogId ?? null,
        spec.trigger ?? 'manual',
        spec.ignoreWindow ? 1 : 0,
        now,
        now,
      ],
    );
    announce(id, 'queued');
    return getRun(id);
  }

  /** @type {Engine['listRuns']} */
  function listRuns(filter = {}) {
    /** @type {string[]} */
    const where = [];
    /** @type {import('../types.js').SqlValue[]} */
    const params = [];
    if (filter.status?.length) {
      where.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
      params.push(...filter.status);
    }
    if (filter.kind) {
      where.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.projectId) {
      where.push('project_id = ?');
      params.push(filter.projectId);
    }
    if (filter.workflowId) {
      where.push('workflow_id = ?');
      params.push(filter.workflowId);
    }
    if (filter.parentRunId) {
      where.push('parent_run_id = ?');
      params.push(filter.parentRunId);
    }
    const limit = Math.max(1, Math.min(500, filter.limit ?? 100));
    const offset = Math.max(0, filter.offset ?? 0);
    const sql = `SELECT * FROM runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`;
    return db.all(sql, [...params, limit, offset]).map(toRun);
  }

  /** @type {Engine['listEvents']} */
  function listEvents(runId, options = {}) {
    const limit = Math.max(1, Math.min(2000, options.limit ?? 500));
    return db
      .all('SELECT * FROM run_events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?', [runId, options.afterId ?? 0, limit])
      .map((/** @type {any} */ r) => ({
        id: r.id,
        runId: r.run_id,
        ts: r.ts,
        level: r.level,
        type: r.type,
        message: r.message,
        data: safeJsonParse(r.data, {}),
      }));
  }

  /** @type {Engine['listSteps']} */
  function listSteps(runId) {
    return db.all('SELECT * FROM run_steps WHERE run_id = ? ORDER BY started_at, key', [runId]).map((/** @type {any} */ r) => ({
      runId: r.run_id,
      key: r.key,
      status: r.status,
      result: r.result == null ? null : safeJsonParse(r.result, null),
      error: r.error == null ? null : safeJsonParse(r.error, null),
      attempt: r.attempt,
      startedAt: r.started_at,
      finishedAt: r.finished_at ?? null,
    }));
  }

  /** Wake a parked parent as soon as its child reaches a terminal state. @param {Run} run */
  function wakeParent(run) {
    if (!run.parentRunId) return;
    db.run("UPDATE runs SET wake_at = ?, updated_at = ? WHERE id = ? AND status = 'sleeping'", [clock.now(), clock.now(), run.parentRunId]);
  }

  /**
   * Move a run that is not executing into a terminal or parked status.
   * @param {string} id @param {RunStatus} status @param {{ error?: unknown, output?: unknown, wakeAt?: number | null, reason?: string | null }} [info]
   */
  function settle(id, status, info = {}) {
    const now = clock.now();
    const terminal = TERMINAL.has(status);
    db.run(
      `UPDATE runs SET status = ?, output = COALESCE(?, output), error = ?, wake_at = ?, wait_reason = ?, locked_by = NULL,
         finished_at = ?, updated_at = ? WHERE id = ?`,
      [
        status,
        info.output === undefined ? null : JSON.stringify(info.output ?? null),
        info.error === undefined ? null : JSON.stringify(serializeError(info.error)),
        info.wakeAt ?? null,
        info.reason ?? null,
        terminal ? now : null,
        now,
        id,
      ],
    );
    announce(id, status, info.reason ?? (info.error instanceof Error ? info.error.message : undefined));
    if (terminal) {
      db.run("UPDATE human_tasks SET status = 'cancelled' WHERE run_id = ? AND status = 'pending'", [id]);
      const run = findRun(id);
      if (run) wakeParent(run);
    }
  }

  /**
   * @param {Run} run @param {AbortSignal} signal @param {ClosedUntil} [closedUntil]
   * @returns {RunContext}
   */
  function makeContext(run, signal, closedUntil) {
    const runId = run.id;

    /** @type {RunContext['checkpoint']} */
    function checkpoint() {
      const row = db.get('SELECT cancel_requested, pause_requested, ignore_window FROM runs WHERE id = ?', [runId]);
      if (signal.aborted || row?.cancel_requested === 1) throw new CancelledError(`Run ${runId} was cancelled`);
      if (row?.pause_requested === 1) throw new SuspendSignal('paused', { reason: 'paused by request' });
      const closed = row?.ignore_window === 1 ? null : closedUntil?.();
      if (closed) throw new SuspendSignal('sleeping', { wakeAt: closed.at ?? undefined, reason: OUTSIDE_WINDOW });
    }

    /** @type {RunContext['step']} */
    async function step(key, fn, options = {}) {
      checkpoint();
      const existing = db.get('SELECT status, result, attempt FROM run_steps WHERE run_id = ? AND key = ?', [runId, key]);
      if (existing?.status === 'done') return /** @type {any} */ (safeJsonParse(/** @type {string} */ (existing.result), null));
      const attemptNo = Number(existing?.attempt ?? 0) + 1;
      db.run(
        `INSERT INTO run_steps (run_id, key, status, attempt, started_at) VALUES (?, ?, 'running', ?, ?)
         ON CONFLICT (run_id, key) DO UPDATE SET status = 'running', attempt = excluded.attempt, started_at = excluded.started_at,
           error = NULL, finished_at = NULL`,
        [runId, key, attemptNo, clock.now()],
      );
      addEvent(runId, 'step', `start ${key}`, { key, attempt: attemptNo }, 'debug');
      const retries = Math.max(0, options.retries ?? 0);
      try {
        /** @type {unknown} */
        let result;
        for (let tries = 0; ; tries++) {
          try {
            result = await fn();
            break;
          } catch (err) {
            if (isSuspend(err) || isCancelled(err) || err instanceof LlmUnavailableError) throw err;
            if (err instanceof ForgeError && err.retryable && tries < retries) {
              addEvent(runId, 'step', `retry ${key}: ${err.message}`, { key, try: tries + 1 }, 'warn');
              continue;
            }
            throw err;
          }
        }
        let json;
        try {
          json = JSON.stringify(result === undefined ? null : result);
        } catch {
          throw new ForgeError(`Step "${key}" returned a value that cannot be stored as JSON`, { code: 'E_STEP_RESULT' });
        }
        db.run("UPDATE run_steps SET status = 'done', result = ?, finished_at = ? WHERE run_id = ? AND key = ?", [
          json,
          clock.now(),
          runId,
          key,
        ]);
        addEvent(runId, 'step', `done ${key}`, { key }, 'debug');
        return JSON.parse(json);
      } catch (err) {
        if (err instanceof LlmUnavailableError) {
          throw new SuspendSignal('waiting_quota', { wakeAt: err.retryAt, reason: err.message });
        }
        if (isSuspend(err) || isCancelled(err)) throw err;
        db.run("UPDATE run_steps SET status = 'failed', error = ?, finished_at = ? WHERE run_id = ? AND key = ?", [
          JSON.stringify(serializeError(err)),
          clock.now(),
          runId,
          key,
        ]);
        throw err;
      }
    }

    /** @type {RunContext['human']} */
    async function human(key, request) {
      checkpoint();
      const row = db.get('SELECT * FROM human_tasks WHERE run_id = ? AND step_key = ?', [runId, key]);
      if (row?.status === 'answered') return /** @type {any} */ (safeJsonParse(/** @type {string} */ (row.answer), null));
      if (row?.status === 'cancelled') throw new CancelledError(`The request "${row.title}" was cancelled`);
      let taskId = /** @type {string | undefined} */ (row?.id);
      if (!row) {
        if (!['approval', 'input', 'choice'].includes(request.kind)) throw new ValidationError(`Unknown human task kind "${request.kind}"`);
        if (request.kind === 'choice' && !(Array.isArray(request.options) && request.options.length > 0)) {
          throw new ValidationError('A choice task needs at least one option');
        }
        if (request.kind === 'input' && !request.schema) throw new ValidationError('An input task needs a schema');
        taskId = newId('task', clock.now());
        db.run(
          `INSERT INTO human_tasks (id, run_id, step_key, kind, title, body, schema, options, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          [
            taskId,
            runId,
            key,
            request.kind,
            String(request.title).slice(0, 200),
            request.body ?? '',
            request.schema ? JSON.stringify(request.schema) : null,
            request.options ? JSON.stringify(request.options) : null,
            clock.now(),
          ],
        );
        addEvent(runId, 'human', `Waiting for a person: ${request.title}`, { taskId, kind: request.kind });
        bus.emit('human.requested', { taskId, runId, title: request.title, kind: request.kind });
      }
      throw new SuspendSignal('waiting_human', { humanTaskId: taskId, reason: request.title });
    }

    /** @type {RunContext['sleepUntil']} */
    async function sleepUntil(key, epochMs) {
      const deadline = /** @type {number} */ (await step(`sleep:${key}`, () => epochMs));
      if (clock.now() >= deadline) return;
      throw new SuspendSignal('sleeping', { wakeAt: deadline, reason: `timer ${key}` });
    }

    /** @type {RunContext['sleep']} */
    async function sleepFor(key, ms) {
      const deadline = /** @type {number} */ (await step(`sleep:${key}`, () => clock.now() + Math.max(0, ms)));
      if (clock.now() >= deadline) return;
      throw new SuspendSignal('sleeping', { wakeAt: deadline, reason: `timer ${key}` });
    }

    /** @type {RunContext['child']} */
    async function child(key, spec) {
      const childId = /** @type {string} */ (
        await step(`child:${key}`, () => {
          const current = getRun(runId);
          return createRun({
            ...spec,
            parentRunId: runId,
            trigger: 'child',
            priority: current.priority,
            ignoreWindow: current.ignoreWindow,
            projectId: spec.projectId ?? current.projectId ?? undefined,
          }).id;
        })
      );
      // The child exists once per key, so after a retry of this run it would only be found failed again. The first time
      // it is asked for since then it is retried as well, and continues from its own completed steps.
      const { retries = 0 } = getRun(runId).progress;
      if (retries > 0) {
        await step(`child:${key}:retry-${retries}`, () => {
          const { status } = getRun(childId);
          if (status === 'failed' || status === 'cancelled') retryRun(childId);
        });
      }
      const childRun = getRun(childId);
      if (childRun.status === 'succeeded') return /** @type {any} */ (childRun.output);
      if (childRun.status === 'failed' || childRun.status === 'cancelled') {
        throw new ForgeError(
          `Child run "${childRun.title}" ${childRun.status}${childRun.error ? `: ${childRun.error.message}` : ''}`,
          { code: 'E_CHILD_FAILED', details: { childRunId: childId, error: childRun.error } },
        );
      }
      throw new SuspendSignal('sleeping', { wakeAt: clock.now() + CHILD_PARK_MS, reason: `waiting for child run ${childId}` });
    }

    return {
      runId,
      input: run.input,
      attempt: run.attempt,
      signal,
      get services() {
        return deps.getServices();
      },
      getRun: () => getRun(runId),
      log: (level, message, data) => addEvent(runId, 'log', message, data, level),
      event: (type, message, data, level) => addEvent(runId, type, message, data, level),
      progress(progress) {
        const merged = { ...getRun(runId).progress, ...progress };
        db.run('UPDATE runs SET progress = ?, updated_at = ? WHERE id = ?', [JSON.stringify(merged), clock.now(), runId]);
        bus.emit('run.progress', { runId, progress: merged });
      },
      step,
      human,
      sleep: sleepFor,
      sleepUntil,
      child,
      setProject(projectId) {
        db.run('UPDATE runs SET project_id = ?, updated_at = ? WHERE id = ?', [projectId, clock.now(), runId]);
      },
      checkpoint,
    };
  }

  /**
   * Claim and execute one run until it finishes or suspends. Resolves in every case.
   * @param {string} runId
   * @param {ClosedUntil} [closedUntil] only for runs that the scheduler starts; one started by a person goes on
   * @returns {Promise<void>}
   */
  async function execute(runId, closedUntil) {
    if (shuttingDown) return;
    const now = clock.now();
    const claimed = db.run(
      `UPDATE runs SET status = 'running', locked_by = ?, heartbeat_at = ?, attempt = attempt + 1,
         started_at = COALESCE(started_at, ?), wake_at = NULL, wait_reason = NULL, updated_at = ?
       WHERE id = ? AND (status = 'queued' OR (status IN ('sleeping', 'waiting_quota') AND (wake_at IS NULL OR wake_at <= ?)))`,
      [workerId, now, now, now, runId, now],
    );
    if (claimed.changes === 0) return;
    const run = getRun(runId);
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      try {
        db.run('UPDATE runs SET heartbeat_at = ? WHERE id = ? AND locked_by = ?', [clock.now(), runId, workerId]);
      } catch {
        /* a failed heartbeat is retried on the next interval */
      }
    }, heartbeatMs);
    heartbeat.unref();
    announce(runId, 'running', run.attempt > 1 ? `resumed (entry ${run.attempt})` : undefined);

    // Register the run as active BEFORE any handler code runs: a handler that fails synchronously must still
    // find (and remove) its own entry, otherwise the slot would leak and idle()/shutdown() would never finish.
    /** @type {() => void} */
    let finish = () => {};
    /** @type {Promise<void>} */
    const done = new Promise((resolve) => {
      finish = resolve;
    });
    active.set(runId, { controller, promise: done });
    try {
      const handler = kinds.get(run.kind);
      if (!handler) throw new ConfigError(`No handler is registered for run kind "${run.kind}"`);
      const ctx = makeContext(run, controller.signal, closedUntil);
      ctx.checkpoint();
      const output = await handler(ctx, run.input);
      settle(runId, 'succeeded', { output: output === undefined ? null : output });
    } catch (err) {
      try {
        if (isSuspend(err)) {
          settle(runId, err.status, { wakeAt: err.wakeAt ?? null, reason: err.reason ?? null });
        } else if (isCancelled(err)) {
          const row = db.get('SELECT cancel_requested FROM runs WHERE id = ?', [runId]);
          if (row?.cancel_requested === 1) settle(runId, 'cancelled', { reason: 'cancelled by request' });
          else settle(runId, 'queued', { reason: shuttingDown ? 'interrupted by shutdown' : 'interrupted' });
        } else {
          logger.warn('run failed', { runId, kind: run.kind, error: err instanceof Error ? err.message : String(err) });
          settle(runId, 'failed', { error: err });
        }
      } catch (settleErr) {
        logger.error('could not record the outcome of a run', { runId, error: String(settleErr) });
      }
    } finally {
      clearInterval(heartbeat);
      active.delete(runId);
      finish();
    }
  }

  /** @type {Engine['tick']} */
  function tick(options = {}) {
    if (shuttingDown) return 0;
    const concurrency = Math.max(1, deps.getConcurrency?.() ?? 1);
    const free = concurrency - active.size;
    if (free <= 0) return 0;
    const now = clock.now();
    // The hours may have been changed since these runs went to sleep: an open window counts, not the time they noted.
    if (options.withinWindow !== false) {
      db.run("UPDATE runs SET wake_at = ? WHERE status = 'sleeping' AND wait_reason = ? AND wake_at > ?", [now, OUTSIDE_WINDOW, now]);
    }
    const windowClause = options.withinWindow === false ? 'AND ignore_window = 1' : '';
    const rows = db.all(
      `SELECT id FROM runs WHERE (status = 'queued' OR (status IN ('sleeping', 'waiting_quota') AND (wake_at IS NULL OR wake_at <= ?)))
         ${windowClause} ORDER BY priority DESC, created_at ASC, id ASC LIMIT ?`,
      [now, free],
    );
    let started = 0;
    for (const row of rows) {
      const id = /** @type {string} */ (row.id);
      if (active.has(id)) continue;
      started++;
      execute(id, options.closedUntil).catch((err) => logger.error('engine.execute crashed', { runId: id, error: String(err) }));
    }
    return started;
  }

  /** @type {Engine['runToCompletion']} */
  async function runToCompletion(runId, options = {}) {
    const waitForTimers = options.waitForTimers ?? true;
    const deadline = options.maxWaitMs === undefined ? Infinity : clock.now() + options.maxWaitMs;
    for (;;) {
      const run = getRun(runId);
      if (TERMINAL.has(run.status) || run.status === 'waiting_human' || run.status === 'paused') return run;
      // After shutdown() an interrupted run is back in the queue for the next process; do not start it again here.
      if (shuttingDown) return run;
      if (run.status === 'running') {
        const mine = active.get(runId);
        if (!mine) return run; // another worker owns it
        await mine.promise;
        continue;
      }
      if (run.status === 'sleeping' || run.status === 'waiting_quota') {
        const children = listRuns({ parentRunId: runId, limit: 500 }).filter((c) => !TERMINAL.has(c.status));
        if (children.length > 0) {
          for (const c of children) await runToCompletion(c.id, options);
          const stillOpen = listRuns({ parentRunId: runId, limit: 500 }).some((c) => !TERMINAL.has(c.status));
          if (stillOpen) return getRun(runId);
          continue; // children finished: wakeParent() made the parent due
        }
        const wait = (run.wakeAt ?? 0) - clock.now();
        if (wait > 0) {
          if (!waitForTimers || clock.now() + wait > deadline) return run;
          await sleepFn(wait);
          continue;
        }
      }
      await execute(runId);
    }
  }

  /** @type {Engine['cancelRun']} */
  function cancelRun(id) {
    const run = getRun(id);
    if (TERMINAL.has(run.status)) return run;
    db.run('UPDATE runs SET cancel_requested = 1, updated_at = ? WHERE id = ?', [clock.now(), id]);
    for (const c of listRuns({ parentRunId: id, limit: 500 })) if (!TERMINAL.has(c.status)) cancelRun(c.id);
    const mine = active.get(id);
    if (mine) mine.controller.abort();
    else if (run.status !== 'running') settle(id, 'cancelled', { reason: 'cancelled by request' });
    return getRun(id);
  }

  /** @type {Engine['pauseRun']} */
  function pauseRun(id) {
    const run = getRun(id);
    if (TERMINAL.has(run.status)) throw new ConflictError(`Run ${id} already ${run.status}`);
    if (run.status === 'waiting_human') throw new ConflictError('This run is waiting for a person; answer or cancel it instead');
    if (run.status === 'paused') return run;
    if (run.status === 'running') {
      db.run('UPDATE runs SET pause_requested = 1, updated_at = ? WHERE id = ?', [clock.now(), id]);
      addEvent(id, 'status', 'pause requested (takes effect at the next step)', {});
    } else {
      db.run('UPDATE runs SET pause_requested = 0 WHERE id = ?', [id]);
      settle(id, 'paused', { reason: 'paused by request' });
    }
    return getRun(id);
  }

  /** @type {Engine['resumeRun']} */
  function resumeRun(id, { now = false } = {}) {
    const run = getRun(id);
    if (run.status !== 'paused') {
      if (run.pauseRequested) db.run('UPDATE runs SET pause_requested = 0 WHERE id = ?', [id]);
      // A run that waits for model capacity is asked again now: the person may have added a provider or a model.
      // If nothing answers yet, it waits again. Timers and production hours are not touched.
      if (now && run.status === 'waiting_quota') {
        db.run('UPDATE runs SET wake_at = ?, updated_at = ? WHERE id = ?', [clock.now(), clock.now(), id]);
        announce(id, 'waiting_quota', 'asked again now');
      }
      return getRun(id);
    }
    db.run("UPDATE runs SET status = 'queued', pause_requested = 0, wait_reason = NULL, updated_at = ? WHERE id = ?", [clock.now(), id]);
    announce(id, 'queued', 'resumed');
    return getRun(id);
  }

  /**
   * One run at a time works on a project. A run and its child runs are one piece of work and do not count as two.
   * @param {Run} run @returns {Run | undefined} another run that is not over
   */
  function otherOnProject(run) {
    if (!run.projectId) return undefined;
    /** @param {Run} from @param {string} above */
    const isBelow = (from, above) => {
      for (let parent = from.parentRunId; parent; parent = findRun(parent)?.parentRunId ?? null) if (parent === above) return true;
      return false;
    };
    return db.all('SELECT * FROM runs WHERE project_id = ? AND id != ? ORDER BY created_at', [run.projectId, run.id]).map(toRun)
      .find((other) => !TERMINAL.has(other.status) && !isBelow(run, other.id) && !isBelow(other, run.id));
  }

  /** @type {Engine['retryRun']} */
  function retryRun(id) {
    const run = getRun(id);
    if (run.status !== 'failed' && run.status !== 'cancelled') throw new ConflictError(`Only failed or cancelled runs can be retried (run is ${run.status})`);
    db.tx(() => {
      const other = otherOnProject(run);
      if (other) throw new ConflictError('Another run is working on this project. Wait until it is finished, or cancel it first.', { runId: other.id });
      db.run("DELETE FROM run_steps WHERE run_id = ? AND status != 'done'", [id]);
      db.run("DELETE FROM human_tasks WHERE run_id = ? AND status != 'answered'", [id]);
      db.run(
        `UPDATE runs SET status = 'queued', error = NULL, cancel_requested = 0, pause_requested = 0, finished_at = NULL,
           wake_at = NULL, wait_reason = NULL, progress = ?, updated_at = ? WHERE id = ?`,
        [JSON.stringify({ ...run.progress, retries: (run.progress.retries ?? 0) + 1 }), clock.now(), id],
      );
    });
    announce(id, 'queued', 'retry');
    return getRun(id);
  }

  /** @type {Engine['listHumanTasks']} */
  function listHumanTasks(filter = {}) {
    /** @type {string[]} */
    const where = [];
    /** @type {import('../types.js').SqlValue[]} */
    const params = [];
    if (filter.status) {
      where.push('status = ?');
      params.push(filter.status);
    }
    if (filter.runId) {
      where.push('run_id = ?');
      params.push(filter.runId);
    }
    return db
      .all(`SELECT * FROM human_tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 500`, params)
      .map(toTask);
  }

  /** @type {Engine['getHumanTask']} */
  function getHumanTask(id) {
    const row = db.get('SELECT * FROM human_tasks WHERE id = ?', [id]);
    if (!row) throw new NotFoundError(`human task ${id}`);
    return toTask(row);
  }

  /** @type {Engine['answerHumanTask']} */
  function answerHumanTask(id, answer, via) {
    const task = getHumanTask(id);
    if (task.status !== 'pending') throw new ConflictError(`This request was already ${task.status}`);
    /** @type {any} */
    const a = answer;
    if (task.kind === 'approval') {
      if (!a || typeof a !== 'object' || typeof a.approved !== 'boolean') {
        throw new ValidationError('An approval answer must look like { "approved": true | false, "comment": "…" }');
      }
    } else if (task.kind === 'choice') {
      const allowed = (task.options ?? []).map((o) => o.value);
      if (!a || typeof a !== 'object' || !allowed.includes(a.value)) {
        throw new ValidationError(`Choose one of: ${allowed.join(', ')}`);
      }
    } else {
      const check = validate(task.schema ?? {}, answer);
      if (!check.ok) throw new ValidationError(`The answer is not valid: ${check.errors.map((e) => `${e.path || '(root)'} ${e.message}`).join('; ')}`, check.errors);
    }
    const now = clock.now();
    db.tx(() => {
      db.run("UPDATE human_tasks SET status = 'answered', answer = ?, answered_via = ?, answered_at = ? WHERE id = ?", [
        JSON.stringify(answer),
        via,
        now,
        id,
      ]);
      db.run("UPDATE runs SET status = 'queued', wait_reason = NULL, updated_at = ? WHERE id = ? AND status = 'waiting_human'", [now, task.runId]);
    });
    addEvent(task.runId, 'human', `Answered: ${task.title}`, { taskId: id, via });
    bus.emit('human.answered', { taskId: id, runId: task.runId });
    bus.emit('run.status', { runId: task.runId, status: 'queued' });
    return getHumanTask(id);
  }

  const notWorkedOnHere = () => db.all("SELECT id, heartbeat_at, locked_by FROM runs WHERE status = 'running'")
    .filter(({ id }) => !active.has(String(id)));

  /** @type {Engine['listInterrupted']} */
  function listInterrupted() {
    const oldest = clock.now() - orphanAfterMs;
    return notWorkedOnHere()
      .filter((row) => Number(row.heartbeat_at ?? 0) < oldest || workerOf(row.locked_by)?.isAlive === false)
      .map(({ id }) => String(id));
  }

  /** @param {{ force?: boolean }} [options] `force` re-queues every run this process is not executing (use when holding the daemon lock) */
  function recoverOrphans(options = {}) {
    const now = clock.now();
    let count = 0;
    for (const id of options.force ? notWorkedOnHere().map((row) => String(row.id)) : listInterrupted()) {
      db.run("UPDATE runs SET status = 'queued', locked_by = NULL, updated_at = ? WHERE id = ? AND status = 'running'", [now, id]);
      announce(id, 'queued', 'recovered after an interrupted worker');
      count++;
    }
    return count;
  }

  return {
    registerKind(kind, handler) {
      kinds.set(kind, handler);
    },
    hasKind: (kind) => kinds.has(kind),
    createRun,
    getRun,
    findRun,
    listRuns,
    listEvents,
    listSteps,
    cancelRun,
    pauseRun,
    resumeRun,
    retryRun,
    listHumanTasks,
    getHumanTask,
    answerHumanTask,
    listInterrupted,
    recoverOrphans,
    tick,
    activeCount: () => active.size,
    runToCompletion,
    async idle() {
      while (active.size > 0) await Promise.allSettled([...active.values()].map((a) => a.promise));
    },
    async shutdown() {
      shuttingDown = true;
      for (const a of active.values()) a.controller.abort();
      while (active.size > 0) await Promise.allSettled([...active.values()].map((a) => a.promise));
    },
  };
}
