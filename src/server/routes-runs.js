// @ts-check
/**
 * Runs, the requests they make to people, and the backlog of builds to start later.
 */
import { answerWithoutSecrets } from '../builder/wish.js';
import { ConflictError, NotFoundError, ValidationError } from '../core/errors.js';
import { assertValid } from '../core/schema-validate.js';
import { RUN_STATUSES } from '../core/schema.js';
import { intParam, listParam, requireText, strictObject } from './http.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').HumanTask} HumanTask */
/** @typedef {import('../types.js').Run} Run */

const MAX_TITLE_CHARS = 80;
/** Limits of the build pipeline. Checked here as well, so that the person hears about it before the run fails. */
const MIN_REQUEST_CHARS = 5;
const MAX_REQUEST_CHARS = 20_000;
const MAX_QUESTION_CHARS = 4_000;

/** @type {JsonSchema} */
const PRIORITY = { type: 'integer', minimum: -1_000, maximum: 1_000 };
/** @type {JsonSchema} */
const TITLE = { type: 'string', maxLength: 200 };
/** @type {JsonSchema} */
const MODE = { type: 'string', enum: ['auto', 'blueprint', 'scratch'] };
/** @type {JsonSchema} */
const REQUEST = { type: 'string', maxLength: MAX_REQUEST_CHARS };

const RUN_SCHEMA = strictObject({
  kind: { type: 'string', enum: ['build', 'research'] },
  title: TITLE,
  input: { type: 'object' },
  priority: PRIORITY,
  ignoreWindow: { type: 'boolean' },
}, ['kind', 'input']);

const BUILD_SCHEMA = strictObject({
  request: REQUEST,
  name: { type: 'string', maxLength: 120 },
  mode: MODE,
  blueprint: { type: 'string', minLength: 1, maxLength: 200 },
  kind: { type: 'string', enum: ['app', 'capability', 'workflow'] },
  gates: strictObject({ spec: { type: 'boolean' }, plan: { type: 'boolean' }, release: { type: 'boolean' } }),
  research: { type: 'string', enum: ['auto', 'on', 'off'] },
  limits: strictObject({
    maxRepairRounds: { type: 'integer', minimum: 0, maximum: 50 },
    maxReviewRounds: { type: 'integer', minimum: 0, maximum: 20 },
    maxFiles: { type: 'integer', minimum: 1, maximum: 500 },
  }),
  config: { type: 'object' },
  install: { type: 'boolean' },
}, ['request']);

export const RESEARCH_SCHEMA = strictObject({
  question: { type: 'string', maxLength: MAX_QUESTION_CHARS },
  depth: { type: 'string', enum: ['quick', 'standard', 'deep'] },
  collection: { type: 'string', maxLength: 200 },
  urls: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 2_000 } },
}, ['question']);

const BACKLOG_SCHEMA = strictObject({ title: TITLE, request: REQUEST, mode: MODE, priority: PRIORITY }, ['request']);
const BACKLOG_PATCH_SCHEMA = strictObject({
  title: TITLE, priority: PRIORITY, status: { type: 'string', enum: ['pending', 'skipped'] },
});
const ANSWER_SCHEMA = strictObject({ answer: { type: 'object' } }, ['answer']);

/** @param {Router} router @param {RouteDeps} deps */
export function registerRunRoutes(router, { app }) {
  const { engine, projects, blueprints } = app.services;

  router.add('GET', '/api/runs', ({ query }) => ({
    runs: engine.listRuns({
      status: listParam(query, 'status', RUN_STATUSES),
      kind: query.get('kind') || undefined,
      projectId: query.get('projectId') || undefined,
      limit: intParam(query, 'limit', { min: 1, max: 500 }),
      offset: intParam(query, 'offset'),
    }).map(toRunView),
  }));

  router.add('POST', '/api/runs', async ({ json }) => {
    const { kind, title, input, priority, ignoreWindow } = await json(RUN_SCHEMA, 'run');
    const text = kind === 'build' ? checkBuild(input) : checkQuestion(input);
    const run = engine.createRun({ kind, title: title?.trim() || titleFrom(text), input, priority, ignoreWindow });
    return { run: toRunView(run) };
  });

  router.add('GET', '/api/runs/:id', ({ params }) => {
    const run = engine.getRun(params.id);
    return {
      run: toRunView(run),
      steps: engine.listSteps(run.id).map(({ key, status, attempt, startedAt, finishedAt }) => (
        { key, status, attempt, startedAt, finishedAt })),
      humanTasks: engine.listHumanTasks({ runId: run.id }),
      children: engine.listRuns({ parentRunId: run.id, limit: 500 }).map(toRunView),
      project: (run.projectId && projects.get(run.projectId)) || null,
    };
  });

  router.add('GET', '/api/runs/:id/events', ({ params, query }) => {
    const run = engine.getRun(params.id);
    const afterId = intParam(query, 'after');
    return { events: engine.listEvents(run.id, { afterId, limit: intParam(query, 'limit', { min: 1, max: 2_000 }) }) };
  });

  const actions = {
    cancel: engine.cancelRun, pause: engine.pauseRun, resume: engine.resumeRun, retry,
  };
  for (const [name, act] of Object.entries(actions)) {
    router.add('POST', `/api/runs/:id/${name}`, ({ params }) => ({ run: toRunView(act(params.id)) }));
  }

  /** The same refusals as for starting a step; that no other run works on the project is seen to by the engine. @param {string} id */
  function retry(id) {
    const { projectId, input } = engine.getRun(id);
    const project = projectId ? projects.get(projectId) : undefined;
    const { step, check, strike } = /** @type {Partial<import('../types.js').BuildInput>} */ (input);
    if ((step || check || strike) && project?.status === 'archived') throw new ConflictError(`"${project.name}" was deleted from the list of projects.`);
    return engine.retryRun(id);
  }

  /** @param {unknown} input @returns {string} the request */
  function checkBuild(input) {
    assertValid(BUILD_SCHEMA, input, 'build request');
    const { request, blueprint } = /** @type {import('../types.js').BuildInput} */ (input);
    checkRequest(request);
    if (blueprint !== undefined && !blueprints.get(blueprint)) {
      throw new ValidationError(`There is no blueprint "${blueprint}".`, [
        { path: 'blueprint', message: `must be one of ${blueprints.list().map((b) => b.manifest.name).join(', ')}` },
      ]);
    }
    return request;
  }

  /** @param {unknown} input @returns {string} the question */
  function checkQuestion(input) {
    assertValid(RESEARCH_SCHEMA, input, 'research request');
    return requireQuestion(/** @type {{ question: string }} */ (input).question);
  }
}

/** @param {Router} router @param {RouteDeps} deps */
export function registerHumanTaskRoutes(router, { app }) {
  const { engine } = app.services;

  router.add('GET', '/api/human-tasks', ({ query }) => {
    const statuses = listParam(query, 'status', /** @type {const} */ (['pending', 'answered', 'cancelled']));
    /** @type {HumanTask[]} */
    const tasks = statuses
      ? [...new Set(statuses)].flatMap((status) => engine.listHumanTasks({ status }))
      : engine.listHumanTasks();
    tasks.sort((a, b) => b.createdAt - a.createdAt);
    return { tasks: tasks.map((task) => ({ ...task, runTitle: engine.findRun(task.runId)?.title ?? '' })) };
  });

  router.add('POST', '/api/human-tasks/:id/answer', async ({ params, json }) => {
    const { answer } = await json(ANSWER_SCHEMA, 'answer');
    const { runId } = engine.getHumanTask(params.id);
    return { task: engine.answerHumanTask(params.id, answerWithoutSecrets(engine.getRun(runId), answer), 'dashboard') };
  });
}

/** @param {Router} router @param {RouteDeps} deps */
export function registerBacklogRoutes(router, { app }) {
  const { backlog } = app.services;

  router.add('GET', '/api/backlog', () => ({ items: backlog.list() }));

  router.add('POST', '/api/backlog', async ({ json }) => {
    const { title, request, mode, priority } = await json(BACKLOG_SCHEMA, 'backlog item');
    checkRequest(request);
    const input = mode === undefined ? { request } : { request, mode };
    return { item: backlog.add({ title: title?.trim() || titleFrom(request), kind: 'build', input, priority }) };
  });

  router.add('PATCH', '/api/backlog/:id', async ({ params, json }) => {
    const patch = await json(BACKLOG_PATCH_SCHEMA, 'change to the backlog item');
    const item = backlog.get(params.id);
    if (!item) throw new NotFoundError(`backlog item ${params.id}`);
    // Back to "pending" while its run is still going would build the same thing twice.
    if (patch.status !== undefined && item.status === 'started') {
      throw new ConflictError('This item is being built right now. Cancel its run first.', { runId: item.runId });
    }
    return { item: backlog.update(item.id, patch) };
  });

  router.add('DELETE', '/api/backlog/:id', ({ params }) => {
    backlog.remove(params.id);
    return { ok: true };
  });
}

/**
 * The stored error of a failed run contains a stack trace, which is for the log only.
 * @param {Run} run @returns {Run}
 */
export function toRunView(run) {
  if (!run.error) return run;
  const { stack: _, ...error } = run.error;
  return { ...run, error };
}

/** First words of a request or question. @param {string} text @returns {string} */
export function titleFrom(text) {
  const line = text.trim().split('\n', 1)[0].replace(/\s+/g, ' ').trim();
  const chars = [...line]; // not code units: cutting an emoji in half would leave garbage
  if (chars.length <= MAX_TITLE_CHARS) return line;
  const cut = chars.slice(0, MAX_TITLE_CHARS - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${space > MAX_TITLE_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}

/** @param {unknown} question @returns {string} */
export function requireQuestion(question) {
  return requireText(question, 'question', 'Write the question you want to have researched.');
}

/** @param {unknown} request */
function checkRequest(request) {
  const text = requireText(request, 'request', 'Describe what you want to have built.');
  if (text.length >= MIN_REQUEST_CHARS) return;
  throw new ValidationError('Describe in a few more words what you want to have built.', [
    { path: 'request', message: `must have at least ${MIN_REQUEST_CHARS} characters` },
  ]);
}
