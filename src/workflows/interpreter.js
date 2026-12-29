// @ts-check
/**
 * Run kind "workflow": executes a WorkflowDefinition step by step.
 *
 * The engine calls the handler again from the top after every suspension, so the interpreter replays the workflow
 * each time. That is only correct if a replay takes exactly the same decisions, hence two rules:
 *  - everything that enters the template scope (inputs, `now`, step outputs, variables) comes from a durable step;
 *  - an error that `continueOnError` turns into data is stored as data too. Otherwise a step that failed before a
 *    human gate would run again afterwards, and could then succeed.
 *
 * Durable keys are `steps/<id>`, with `/then/`, `/else/` or `/<index>/` between the levels of nested bodies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { runAgent } from '../agent/loop.js';
import {
  CancelledError, CommandError, ConflictError, ForgeError, LlmUnavailableError, NotFoundError, PolicyError,
  TimeoutError, ValidationError, errorMessage, isCancelled, isSuspend, serializeError,
} from '../core/errors.js';
import { removeDir } from '../core/fsx.js';
import { assertSafeUrl } from '../core/netguard.js';
import { createPinnedFetch } from '../core/outbound.js';
import { runCommand } from '../core/proc.js';
import { SETTINGS, getSetting } from '../core/settings.js';
import { evaluateCondition, renderString, resolveTemplates } from '../core/template.js';
import { isPlainObject, truncateMiddle } from '../core/util.js';
import { assertCommandAllowed, getSafety } from '../tools/policy.js';
import { prepareInput } from './store.js';

/**
 * @typedef {import('../types.js').Engine} Engine
 * @typedef {import('../types.js').NewRun} NewRun
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').Services} Services
 * @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition
 * @typedef {import('../types.js').WorkflowStep} WorkflowStep
 * @typedef {import('../core/outbound.js').PinnedResponse} PinnedResponse
 */

/**
 * @template {WorkflowStep['type']} T
 * @typedef {Extract<WorkflowStep, { type: T }>} StepOf
 */

/**
 * @typedef {object} InterpreterDeps
 * @property {typeof runAgent} runAgent
 * @property {typeof assertCommandAllowed} assertCommandAllowed
 * @property {typeof runCommand} runCommand
 * @property {typeof fetch} [fetchImpl] default: connections whose address is checked (core/outbound.js)
 * @property {typeof assertSafeUrl} assertSafeUrl
 */

/**
 * What a finished step leaves behind; `ok: false` only exists where `continueOnError` applies.
 * @typedef {{ message: string, code: string, details: any }} Failure
 * @typedef {{ ok: true, output: unknown } | { ok: false, error: Failure }} Outcome
 */

/**
 * Where a step runs: loop variables, and whether errors are data because an enclosing step continues on error.
 * @typedef {{ locals: Record<string, unknown>, capture: boolean }} Env
 */

const START_KEY = 'workflow/start';
const DEFAULT_MAX_ITEMS = 50;
const DEFAULT_AGENT_STEPS = 12;
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
const MAX_TEXT_BYTES = 200_000;
const MAX_JSON_BYTES = 2_000_000;
/** Workflows may start workflows; without a limit two that start each other would never end. */
const MAX_WORKFLOW_ANCESTORS = 10;
const TEMP_PREFIX = 'workflow-';
const TEMP_KEEP_MS = 7 * 86_400_000;

/**
 * Register the run kind "workflow". Its input is `{ workflowId, input }`; use `WorkflowStore.start` to create runs.
 * @param {Engine} engine
 * @param {Partial<InterpreterDeps>} [deps] replacements for tests
 * @returns {void}
 */
export function registerWorkflowKind(engine, deps = {}) {
  /** @type {InterpreterDeps} */
  const all = { runAgent, assertCommandAllowed, runCommand, assertSafeUrl, ...deps };
  engine.registerKind('workflow', (ctx, input) => runWorkflow(ctx, input, all));
}

/** @param {RunContext} ctx @param {any} input @param {InterpreterDeps} deps @returns {Promise<unknown>} */
async function runWorkflow(ctx, input, deps) {
  // A snapshot: editing the workflow must not change a run that has already started.
  const start = await ctx.step(START_KEY, () => {
    assertNotNestedTooDeep(ctx);
    const workflowId = String(input?.workflowId ?? '');
    const record = ctx.services.workflows.get(workflowId);
    if (!record) throw new NotFoundError(`workflow ${workflowId}`);
    return {
      definition: record.definition,
      inputs: prepareInput(record.definition, input.input),
      now: new Date(ctx.services.clock.now()).toISOString(),
    };
  });
  const { definition } = start;
  const interpreter = createInterpreter(ctx, start, deps);
  for (const [index, step] of definition.steps.entries()) {
    ctx.progress({ phase: step.name ?? step.id, percent: Math.floor((index / definition.steps.length) * 100) });
    await interpreter.runStep(step, 'steps', { locals: {}, capture: false });
  }
  const output = interpreter.output();
  ctx.progress({ phase: 'done', percent: 100 });
  await discardWorkDir(ctx);
  return output;
}

/**
 * @param {RunContext} ctx
 * @param {{ definition: WorkflowDefinition, inputs: Record<string, unknown>, now: string }} start
 * @param {InterpreterDeps} deps
 */
function createInterpreter(ctx, start, deps) {
  const { services } = ctx;
  /** Outputs of the steps that ran so far. @type {Record<string, { output: unknown }>} */
  const results = {};
  /** @type {Record<string, unknown>} */
  let vars = {};
  /** Durable results from earlier entries: lets a settled step be reused without asking its child run again. */
  const recorded = new Map(
    services.engine.listSteps(ctx.runId).filter((s) => s.status === 'done').map((s) => [s.key, s.result]),
  );

  /** @param {Env} env */
  const scopeOf = (env) => ({
    ...env.locals, inputs: start.inputs, steps: results, vars, run: { id: ctx.runId }, now: start.now,
  });

  /**
   * @param {WorkflowStep[]} steps @param {string} parentKey @param {Env} env
   * @returns {Promise<unknown>} the last step's output
   */
  async function runBody(steps, parentKey, env) {
    /** @type {unknown} */
    let last = null;
    for (const step of steps) last = await runStep(step, parentKey, env);
    return last;
  }

  /**
   * @param {WorkflowStep} step @param {string} parentKey @param {Env} env
   * @returns {Promise<unknown>} the step's output
   */
  async function runStep(step, parentKey, env) {
    const key = `${parentKey}/${step.id}`;
    ctx.checkpoint();
    /** @type {unknown} */
    let output = null;
    if (step.if !== undefined && !evaluateCondition(step.if, scopeOf(env))) {
      await ctx.step(key, () => {
        announce(step, key, 'skipped');
        return { ok: true, output: null };
      });
    } else {
      const capture = env.capture || step.continueOnError === true;
      const outcome = await execute(step, key, { ...env, capture });
      if (outcome.ok) output = outcome.output;
      else if (step.continueOnError) output = { error: outcome.error.message };
      else throw new ForgeError(outcome.error.message, outcome.error);
      if (step.type === 'set' && outcome.ok) vars = { ...vars, .../** @type {Record<string, unknown>} */ (output) };
    }
    results[step.id] = { output };
    return output;
  }

  /** @param {WorkflowStep} step @param {string} key @param {Env} env @returns {Promise<Outcome>} */
  async function execute(step, key, env) {
    const scope = scopeOf(env);
    /** @param {string} text */
    const text = (text) => renderString(text, scope);
    switch (step.type) {
      case 'branch':
        return staged(step, key, env, () => (evaluateCondition(step.condition, scope) ? 'then' : 'else'), (side) =>
          runBody(step[side] ?? [], `${key}/${side}`, env));
      case 'foreach':
        return staged(step, key, env, () => loopItems(step, scope).length, () =>
          runLoop(step, key, env, loopItems(step, scope)));
      case 'human':
        return staged(step, key, env, () => humanRequest(step, text), (request) => ctx.human(key, request));
      case 'wait':
        return staged(step, key, env, () => null, () => ctx.sleep(key, step.ms).then(() => null));
      case 'build':
      case 'research':
      case 'workflow':
        return staged(step, key, env, () => childRun(step, scope, services), (child) => runChild(key, env, child));
      default:
        return settle(step, key, env, () => runAction(step, key, scope), true);
    }
  }

  /**
   * Store the final outcome of a step under its key.
   * @param {WorkflowStep} step @param {string} key @param {Env} env
   * @param {() => unknown} action @param {boolean} announceStart
   * @returns {Promise<Outcome>}
   */
  function settle(step, key, env, action, announceStart) {
    return ctx.step(key, async () => {
      if (announceStart) announce(step, key, 'started');
      try {
        const output = toJsonValue(await action());
        announce(step, key, 'finished');
        return { ok: true, output };
      } catch (err) {
        rethrowSignals(err);
        const failure = isCancelled(err) ? new ForgeError(errorMessage(err), { code: 'E_ABORTED', cause: err }) : err;
        announce(step, key, 'failed', errorMessage(failure));
        if (!env.capture) throw failure;
        const { message, code, details } = serializeError(failure);
        return { ok: false, error: { message, code, details } };
      }
    });
  }

  /**
   * Run a step that can suspend the run half-way. `ctx.human`, `ctx.sleep` and `ctx.child` must not be called inside
   * a durable step, so the step is split: `prepare` runs once, `proceed` on every entry until the outcome is stored.
   * @template P
   * @param {WorkflowStep} step @param {string} key @param {Env} env
   * @param {() => P} prepare its result is stored and handed to `proceed`
   * @param {(prepared: P) => Promise<unknown>} proceed
   * @returns {Promise<Outcome>}
   */
  async function staged(step, key, env, prepare, proceed) {
    const beginKey = `${key}:begin`;
    const nested = step.type === 'branch' || step.type === 'foreach';
    // Nested bodies are replayed even when settled, because they fill in step outputs and variables.
    if (recorded.has(key) && !(nested && recorded.has(beginKey))) return /** @type {Outcome} */ (recorded.get(key));
    /** @type {{ error: unknown } | undefined} */
    let failure;
    /** @type {unknown} */
    let output;
    try {
      const prepared = await ctx.step(beginKey, () => {
        announce(step, key, 'started');
        return prepare();
      });
      output = await proceed(prepared);
    } catch (err) {
      rethrowSignals(err);
      if (isCancelled(err)) throw err;
      failure = { error: err };
    }
    return settle(step, key, env, () => {
      if (failure) throw failure.error;
      return output;
    }, false);
  }

  /** @param {StepOf<'foreach'>} step @param {string} key @param {Env} env @param {unknown[]} items */
  async function runLoop(step, key, env, items) {
    const bodyIds = stepIds(step.steps);
    /** @type {unknown[]} */
    const outputs = [];
    for (const [index, item] of items.entries()) {
      // Otherwise a step that is not reached this time would still show its output from the previous item.
      for (const id of bodyIds) delete results[id];
      const locals = { ...env.locals, [step.as ?? 'item']: item, index };
      outputs.push(await runBody(step.steps, `${key}/${index}`, { ...env, locals }));
    }
    return outputs;
  }

  /**
   * The engine creates a child once per key, so after a failure a retry of this run would only meet the same failed
   * child again. Each failure therefore leaves a mark, and the entry after it retries the child, which then
   * continues from its own completed steps.
   * @param {string} key @param {Env} env @param {ReturnType<typeof childRun>} child
   */
  async function runChild(key, env, child) {
    const childId = recorded.get(`child:${key}`);
    let failures = 0;
    while (recorded.has(`${key}:failure-${failures + 1}`)) failures++;
    if (failures > 0 && typeof childId === 'string') {
      await ctx.step(`${key}:retry-${failures}`, () => {
        // A person may have retried the child already.
        const status = services.engine.findRun(childId)?.status;
        if (status === 'failed' || status === 'cancelled') services.engine.retryRun(childId);
      });
    }
    try {
      return await ctx.child(key, child);
    } catch (err) {
      rethrowSignals(err);
      if (!env.capture) await ctx.step(`${key}:failure-${failures + 1}`, () => null);
      throw err;
    }
  }

  /**
   * Steps that start and finish within one entry.
   * @param {WorkflowStep} step @param {string} key @param {any} scope
   */
  async function runAction(step, key, scope) {
    /** @param {string} text */
    const text = (text) => renderString(text, scope);
    switch (step.type) {
      case 'llm': {
        const request = {
          role: step.role ?? 'fast',
          messages: [
            ...(step.system ? [{ role: /** @type {const} */ ('system'), content: text(step.system) }] : []),
            { role: /** @type {const} */ ('user'), content: text(step.prompt) },
          ],
          purpose: `workflow.${step.id}`,
          runId: ctx.runId,
          signal: ctx.signal,
          // Resuming reuses the cached answer; the next run or loop item with the same prompt gets a fresh one.
          cacheSalt: `${ctx.runId}/${key}`,
        };
        if (!step.json) return (await services.llm.complete(request)).text;
        return (await services.llm.completeJson({ ...request, schema: step.json, schemaName: step.id })).value;
      }
      case 'agent':
        return runAgentStep(step, scope);
      case 'tool':
        return services.tools.invoke(step.tool, resolveTemplates(step.input ?? {}, scope), toolContext(step, scope));
      case 'shell':
        return runShell(step, text);
      case 'http':
        return runHttp(step, scope);
      case 'set':
        return resolveTemplates(step.values, scope);
      default:
        throw new ValidationError(`Unknown workflow step type "${step.type}"`);
    }
  }

  /** @param {StepOf<'tool'> | StepOf<'agent'>} step @param {any} scope */
  function toolContext(step, scope) {
    const workspace = step.workspace === undefined ? null : projectDir(services, renderString(step.workspace, scope));
    return {
      workspace,
      runId: ctx.runId,
      signal: ctx.signal,
      services,
      /** @param {string} message @param {Record<string, unknown>} [data] */
      log: (message, data) => ctx.log('info', message, data),
    };
  }

  /** @param {StepOf<'agent'>} step @param {any} scope */
  async function runAgentStep(step, scope) {
    const { status, result, steps } = await deps.runAgent({
      llm: services.llm,
      tools: services.tools,
      // Without an explicit list the agent may look but not touch.
      toolNames: step.tools ?? services.tools.list({ risk: ['safe'] }).map((tool) => tool.name),
      toolCtx: toolContext(step, scope),
      role: step.role ?? 'plan',
      goal: renderString(step.goal, scope),
      maxSteps: step.maxSteps ?? DEFAULT_AGENT_STEPS,
      signal: ctx.signal,
      runId: ctx.runId,
      onStep(taken, index) {
        const what = taken.tool === undefined ? 'final answer' : `${taken.tool}${taken.error ? ' (failed)' : ''}`;
        ctx.event('step', `Agent "${step.name ?? step.id}", step ${index + 1}: ${what}`, { stepId: step.id });
      },
    });
    if (status === 'done') return result;
    const why = status === 'max_steps'
      ? 'did not finish within its step limit (raise "maxSteps" or narrow the goal)'
      : 'gave up';
    const said = typeof result === 'string' && result !== '' ? `: ${truncateMiddle(result, 500)}` : '';
    throw new ForgeError(`The agent ${why}${said}`, {
      code: 'E_AGENT_FAILED',
      details: { status, steps: Array.isArray(steps) ? steps.length : steps },
    });
  }

  /** @param {StepOf<'shell'>} step @param {(text: string) => string} text */
  async function runShell(step, text) {
    const command = { cmd: text(step.cmd), args: (step.args ?? []).map(text) };
    const safety = getSafety(services.settings);
    const cwd = step.cwd === undefined ? ensureWorkDir(ctx) : projectDir(services, text(step.cwd));
    deps.assertCommandAllowed(command, safety, { cwd });
    const timeoutMs = step.timeoutMs ?? safety.commandTimeoutMs;
    const result = await deps.runCommand({
      ...command, cwd, timeoutMs, maxOutputBytes: safety.maxOutputBytes, signal: ctx.signal,
    });
    const { code, output } = result;
    const tail = output.trim() === '' ? '' : `\n${truncateMiddle(output.trim(), 2000, 'output')}`;
    if (result.spawnFailed) throw new CommandError(`Could not start "${command.cmd}".${tail}`, { code });
    if (result.timedOut) {
      throw new TimeoutError(`"${command.cmd}" was stopped after ${timeoutMs} ms.${tail}`, { timeoutMs });
    }
    if (code !== 0 && step.failOnNonZero !== false) {
      const how = code === null ? 'a signal' : `exit code ${code}`;
      throw new CommandError(`"${command.cmd}" ended with ${how}.${tail}`, { code });
    }
    return { code, output };
  }

  /** @param {StepOf<'http'>} step @param {any} scope */
  async function runHttp(step, scope) {
    const timeoutMs = step.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
    const url = renderString(step.url, scope);
    const headers = new Headers();
    for (const [name, value] of Object.entries(step.headers ?? {})) {
      setHeader(headers, name, renderString(value, scope));
    }
    /** @type {string | undefined} */
    let body;
    if (step.body !== undefined) {
      const value = resolveTemplates(step.body, scope) ?? '';
      body = typeof value === 'string' ? value : JSON.stringify(value);
      if (typeof value === 'object' && !headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    const method = (step.method ?? (body === undefined ? 'GET' : 'POST')).toUpperCase();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([ctx.signal, timeout]);
    const allowLocal = getSetting(services.settings, SETTINGS.RESEARCH).allowLocal === true;
    /** @type {PinnedResponse | undefined} */
    let response;
    try {
      response = await fetchFollowing({ url, method, headers, body, signal }, allowLocal, deps);
      const output = await readResponse(response);
      if (!response.ok && step.failOnHttpError !== false) {
        const text = typeof output.body === 'string' ? output.body : JSON.stringify(output.body);
        const detail = truncateMiddle(text, 500);
        throw new ForgeError(`${method} ${shownUrl(url)} answered ${response.status}: ${detail}`, {
          code: 'E_HTTP_STATUS',
          details: { status: response.status },
        });
      }
      return output;
    } catch (err) {
      if (err instanceof ForgeError || ctx.signal.aborted) throw err;
      if (timeout.aborted) {
        throw new TimeoutError(`${method} ${shownUrl(url)} did not answer within ${timeoutMs} ms`, { timeoutMs });
      }
      const reason = err instanceof Error && err.cause instanceof Error ? err.cause.message : errorMessage(err);
      if (response) {
        // The server has dealt with the request: sending an order again would place it twice.
        const { status } = response;
        throw new ForgeError(
          `${method} ${shownUrl(url)} was answered with status ${status}, but the answer cannot be read: ${reason}`,
          { code: 'E_HTTP', cause: err, retryable: !['POST', 'PATCH'].includes(method), details: { status } },
        );
      }
      throw new ForgeError(`${method} ${shownUrl(url)} failed: ${reason}`, {
        code: 'E_HTTP', cause: err, retryable: true,
      });
    }
  }

  /**
   * Suspend, cancel and "no model available" belong to the engine, whatever continueOnError says.
   * @param {unknown} err
   */
  function rethrowSignals(err) {
    if (isSuspend(err) || err instanceof CancelledError || err instanceof LlmUnavailableError) throw err;
    // Once the run is aborted, any error is most likely a consequence of that; it must not be recorded as a result.
    if (ctx.signal.aborted) throw new CancelledError();
  }

  /**
   * @param {WorkflowStep} step @param {string} key
   * @param {'started' | 'finished' | 'failed' | 'skipped'} state @param {string} [detail]
   */
  function announce(step, key, state, detail) {
    const message = `Step "${step.name ?? step.id}" ${state}${detail ? `: ${detail}` : ''}`;
    const data = { key, stepId: step.id, stepType: step.type, state };
    ctx.event('step', message, data, state === 'failed' ? 'warn' : 'info');
  }

  return {
    runStep,
    output() {
      if (start.definition.output !== undefined) {
        return resolveTemplates(start.definition.output, scopeOf({ locals: {}, capture: false }));
      }
      return Object.fromEntries(Object.entries(results).map(([id, result]) => [id, result.output]));
    },
  };
}

/** @param {StepOf<'foreach'>} step @param {any} scope @returns {unknown[]} */
function loopItems(step, scope) {
  const items = resolveTemplates(step.items, scope);
  const limit = step.maxItems ?? DEFAULT_MAX_ITEMS;
  if (!Array.isArray(items)) {
    const found = items == null ? 'nothing' : `a value of type ${typeof items}`;
    throw new ValidationError(`Step "${step.id}": "items" must be a list, but it is ${found}`);
  }
  if (items.length > limit) {
    throw new ValidationError(
      `Step "${step.id}": ${items.length} items are more than the limit of ${limit}; ` +
        'raise "maxItems" if this is intended',
    );
  }
  return items;
}

/** @param {WorkflowStep[]} steps @returns {string[]} ids of all steps, nested ones included */
function stepIds(steps) {
  return steps.flatMap((step) => {
    if (step.type === 'branch') return [step.id, ...stepIds(step.then), ...stepIds(step.else ?? [])];
    return step.type === 'foreach' ? [step.id, ...stepIds(step.steps)] : [step.id];
  });
}

/**
 * @param {StepOf<'human'>} step @param {(text: string) => string} text
 * @returns {import('../types.js').HumanTaskRequest}
 */
function humanRequest(step, text) {
  const options = step.options?.map((option) => ({ value: text(option.value), label: text(option.label) }));
  if (step.kind === 'choice') {
    const values = new Set(options?.map((option) => option.value));
    if (values.size === 0 || values.size !== options?.length || values.has('')) {
      throw new ValidationError(`Step "${step.id}": every option needs its own non-empty value`);
    }
  }
  return {
    kind: step.kind,
    title: text(step.title),
    ...(step.body === undefined ? {} : { body: text(step.body) }),
    ...(step.schema === undefined ? {} : { schema: step.schema }),
    ...(options ? { options } : {}),
  };
}

/**
 * @param {StepOf<'build'> | StepOf<'research'> | StepOf<'workflow'>} step
 * @param {any} scope
 * @param {Services} services
 * @returns {Pick<NewRun, 'kind' | 'title' | 'input' | 'workflowId'>}
 */
function childRun(step, scope, services) {
  /** @param {string} text */
  const text = (text) => renderString(text, scope);
  if (step.type === 'workflow') {
    // The same rules as WorkflowStore.start, which cannot be used here: it knows nothing about parent runs.
    const record = services.workflows.get(step.workflow);
    if (!record) throw new NotFoundError(`workflow ${step.workflow}`);
    if (!record.enabled) {
      throw new ConflictError(`The workflow "${record.id}" is disabled. Enable it to use it as a step.`);
    }
    const input = prepareInput(record.definition, resolveTemplates(step.input, scope));
    return { kind: 'workflow', title: record.name, input: { workflowId: record.id, input }, workflowId: record.id };
  }
  if (step.type === 'build') {
    const request = requireText(text(step.request), step.id, 'request');
    const { mode, kind, gates } = step;
    const blueprint = step.blueprint === undefined ? undefined : text(step.blueprint);
    return { kind: 'build', title: `Build: ${firstLine(request)}`, input: { request, mode, blueprint, kind, gates } };
  }
  const question = requireText(text(step.question), step.id, 'question');
  const collection = step.collection === undefined ? undefined : text(step.collection);
  const { depth, size } = step;
  const input = { question, depth, size, collection };
  return { kind: 'research', title: `Research: ${firstLine(question)}`, input };
}

/** @param {string} value @param {string} stepId @param {string} field */
function requireText(value, stepId, field) {
  if (value.trim() === '') {
    throw new ValidationError(`Step "${stepId}": "${field}" is empty after filling in the templates`);
  }
  return value;
}

/** @param {string} text */
function firstLine(text) {
  return text.trim().split(/\r?\n/, 1)[0].slice(0, 100);
}

/**
 * Directory of the project named by `project:<slug>`. Nothing else is accepted: a workflow never chooses a path.
 * @param {Services} services @param {string} reference @returns {string}
 */
function projectDir(services, reference) {
  const match = /^project:([a-z0-9][a-z0-9_-]*)$/.exec(reference.trim());
  if (!match) throw new PolicyError(`"${reference.slice(0, 200)}" is not a project reference; use "project:<slug>"`);
  const project = services.projects.getBySlug(match[1]);
  if (!project) throw new NotFoundError(`project ${match[1]}`);
  return project.dir;
}

/** @param {RunContext} ctx @returns {string} */
function workDir(ctx) {
  return path.join(ctx.services.paths.tmpDir, `${TEMP_PREFIX}${ctx.runId}`);
}

/**
 * The run's private directory. It survives suspensions, and failures too: a retry continues after the steps that
 * filled it. Leftovers of runs that nobody retried are removed when another run needs a directory.
 * @param {RunContext} ctx @returns {string}
 */
function ensureWorkDir(ctx) {
  const dir = workDir(ctx);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    removeStaleWorkDirs(ctx);
  }
  return dir;
}

/** @param {RunContext} ctx */
function removeStaleWorkDirs(ctx) {
  const { paths, engine, clock } = ctx.services;
  for (const name of fs.readdirSync(paths.tmpDir)) {
    if (!name.startsWith(`${TEMP_PREFIX}run_`)) continue;
    const run = engine.findRun(name.slice(TEMP_PREFIX.length));
    if (run && (run.finishedAt === null || run.finishedAt > clock.now() - TEMP_KEEP_MS)) continue;
    try {
      fs.rmSync(path.join(paths.tmpDir, name), { recursive: true, force: true });
    } catch (err) {
      ctx.log('debug', `Could not remove the old directory ${name}: ${errorMessage(err)}`);
    }
  }
}

/** @param {RunContext} ctx */
async function discardWorkDir(ctx) {
  try {
    await removeDir(workDir(ctx));
  } catch (err) {
    // The work itself is done; a file still locked by a virus scanner must not turn it into a failure.
    ctx.log('warn', `Could not remove the temporary directory of this run: ${errorMessage(err)}`);
  }
}

/** @param {RunContext} ctx */
function assertNotNestedTooDeep(ctx) {
  let parentId = ctx.getRun().parentRunId;
  for (let ancestors = 0; parentId; parentId = ctx.services.engine.findRun(parentId)?.parentRunId ?? null) {
    if (++ancestors > MAX_WORKFLOW_ANCESTORS) {
      throw new ConflictError(
        `Workflows are nested more than ${MAX_WORKFLOW_ANCESTORS} runs deep; check whether they start each other`,
      );
    }
  }
}

/** The value as it will come back from the database, so that a replay sees exactly the same. @param {unknown} value */
function toJsonValue(value) {
  let json;
  try {
    json = JSON.stringify(value);
  } catch (err) {
    throw new ForgeError(`The result cannot be stored as JSON: ${errorMessage(err)}`, { code: 'E_STEP_RESULT' });
  }
  return json === undefined ? null : JSON.parse(json);
}

/* ------------------------------------------------------------------------------------------------
 * HTTP
 * ---------------------------------------------------------------------------------------------- */

/**
 * @typedef {{ url: string, method: string, headers: Headers, body?: string, signal: AbortSignal }} HttpRequest
 */

/**
 * Send a request and follow redirects. The target of every hop is checked, and again when the connection is made.
 * @param {HttpRequest} request @param {boolean} allowLocal @param {InterpreterDeps} deps
 * @returns {Promise<PinnedResponse>}
 */
async function fetchFollowing(request, allowLocal, deps) {
  let { url, method, headers, body } = request;
  const send = deps.fetchImpl ?? createPinnedFetch({ allowLocal });
  for (let redirects = 0; ; redirects++) {
    const target = await deps.assertSafeUrl(url, { allowLocal });
    // Loopback written as `[::ffff:7f00:1]` passes that check; no public site is addressed through `::/16`.
    if (!allowLocal && target.hostname.startsWith('[::')) {
      throw new PolicyError(`Requests to private or local network addresses are blocked (${target.hostname})`);
    }
    const { signal } = request;
    const response = await send(target.href, { method, headers, body, signal, redirect: 'manual' });
    const location = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get('location') : null;
    if (location === null) return response;
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) {
      throw new ForgeError(`${shownUrl(request.url)} redirects more than ${MAX_REDIRECTS} times`, { code: 'E_HTTP' });
    }
    const next = URL.parse(location, target.href);
    if (!next) throw new ForgeError(`${shownUrl(request.url)} redirects to an invalid address`, { code: 'E_HTTP' });
    if ((response.status === 303 && method !== 'HEAD') || (response.status < 303 && method === 'POST')) {
      method = 'GET';
      body = undefined;
      headers.delete('content-type');
    }
    // API keys travel in many different headers; none of them is meant for another site.
    if (next.origin !== target.origin) {
      const contentType = headers.get('content-type');
      headers = new Headers(contentType === null ? {} : { 'content-type': contentType });
    }
    url = next.href;
  }
}

/** @param {PinnedResponse} response @returns {Promise<{ status: number, headers: Record<string, string>, body: unknown }>} */
async function readResponse(response) {
  const headers = Object.fromEntries(response.headers);
  delete headers['set-cookie']; // session credentials do not belong into the run history
  const isJson = /^application\/(?:[\w.+-]+\+)?json\b/i.test(headers['content-type'] ?? '');
  const bytes = await readBytes(response, isJson ? MAX_JSON_BYTES : MAX_TEXT_BYTES);
  // stream: true leaves out a character that was cut in half at the limit.
  const text = new TextDecoder().decode(bytes, { stream: true });
  /** @type {unknown} */
  let body = text;
  if (isJson) {
    try {
      body = JSON.parse(text);
    } catch {
      // Mislabelled, empty or too large: the text is the best we have.
      body = new TextDecoder().decode(bytes.subarray(0, MAX_TEXT_BYTES), { stream: true });
    }
  }
  return { status: response.status, headers, body };
}

/** @param {PinnedResponse} response @param {number} limit @returns {Promise<Uint8Array>} at most `limit` bytes */
async function readBytes(response, limit) {
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  // Leaving the loop early cancels the stream and closes the connection.
  for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {any} */ (response.body ?? []))) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= limit) break;
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

/** @param {Headers} headers @param {string} name @param {string} value */
function setHeader(headers, name, value) {
  try {
    headers.set(name, value);
  } catch {
    // The original message repeats the value, which may be an API key.
    throw new ValidationError(
      `The HTTP header "${name.slice(0, 100)}" has an invalid name or value (line breaks are not allowed)`,
    );
  }
}

/** Without the query string, where API keys often are. @param {string} url */
function shownUrl(url) {
  const parsed = URL.parse(url);
  return parsed ? `${parsed.origin}${parsed.pathname}` : 'the URL';
}
