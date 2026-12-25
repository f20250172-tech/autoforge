// @ts-check
/**
 * Workflows, and the webhooks that start them.
 */
import { ConflictError, NotFoundError, ValidationError } from '../core/errors.js';
import { safeJsonParse } from '../core/util.js';
import { generateWorkflow } from '../workflows/generate.js';
import { requireText, strictObject } from './http.js';
import { toRunView } from './routes-runs.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition */

const UPCOMING = 20;

// The definition itself is validated by the store, which has better messages.
const CREATE_SCHEMA = strictObject({ definition: { type: 'object' }, enabled: { type: 'boolean' } }, ['definition']);
const UPDATE_SCHEMA = strictObject({ definition: { type: 'object' }, enabled: { type: 'boolean' } });
const GENERATE_SCHEMA = strictObject({ description: { type: 'string', maxLength: 20_000 } }, ['description']);
const RUN_SCHEMA = strictObject({ input: { type: ['object', 'null'] } });

/** @param {Router} router @param {RouteDeps} deps */
export function registerWorkflowRoutes(router, { app }) {
  const { workflows, triggers, tools, llm } = app.services;

  /** @param {string} id */
  function need(id) {
    const workflow = workflows.get(id);
    if (!workflow) throw new NotFoundError(`workflow ${id}`);
    return workflow;
  }

  router.add('GET', '/api/workflows', () => ({
    workflows: workflows.list(),
    upcoming: triggers.upcoming(UPCOMING),
  }));

  router.add('POST', '/api/workflows', async ({ json }) => {
    const body = await json(CREATE_SCHEMA, 'workflow');
    const definition = /** @type {WorkflowDefinition} */ (body.definition);
    if (typeof definition.id === 'string' && workflows.get(definition.id)) {
      throw new ConflictError(`There is already a workflow with the id "${definition.id}". Choose another id.`, {
        workflowId: definition.id,
      });
    }
    // A workflow that starts by itself has to be switched on by a person, not by leaving something out.
    const enabled = body.enabled ?? !startsByItself(definition);
    return { workflow: workflows.save(definition, { enabled }) };
  });

  router.add('POST', '/api/workflows/generate', async ({ json, signal }) => {
    const { description } = await json(GENERATE_SCHEMA, 'description of a workflow');
    requireText(description, 'description', 'Describe what the workflow should do.');
    const ids = workflows.list().map((workflow) => workflow.id);
    const { definition, notes } = await generateWorkflow({
      llm, description, tools: tools.list(), workflows: ids, signal,
    });
    return { definition, notes };
  });

  router.add('PUT', '/api/workflows/:id', async ({ params, json }) => {
    const { id } = need(params.id);
    const { definition, enabled } = await json(UPDATE_SCHEMA, 'change to the workflow');
    if (definition !== undefined) {
      if (definition.id !== id) {
        const message = `must stay "${id}"`;
        throw new ValidationError(`The id of a workflow cannot be changed; it ${message}.`, [
          { path: 'definition.id', message },
        ]);
      }
      workflows.save(/** @type {WorkflowDefinition} */ (definition), { enabled });
    } else if (enabled !== undefined) {
      workflows.setEnabled(id, enabled);
    } else {
      throw new ValidationError('Nothing to change: send "definition", "enabled" or both.');
    }
    return { workflow: need(id) };
  });

  router.add('DELETE', '/api/workflows/:id', ({ params }) => {
    workflows.remove(params.id);
    return { ok: true };
  });

  router.add('POST', '/api/workflows/:id/run', async ({ params, json }) => {
    const { input } = await json(RUN_SCHEMA, 'start of the workflow');
    return { run: toRunView(workflows.start(params.id, input, { trigger: 'manual' })) };
  });

  // No session here: the sender is another program, and the trigger checks its own secret.
  router.add('POST', '/hooks/:workflowId/*', async (ctx) => {
    const rawBody = (await ctx.raw()).toString('utf8');
    // Some services send forms or plain text; the workflow then gets the text as it is.
    const body = rawBody === '' ? null : safeJsonParse(rawBody, /** @type {unknown} */ (rawBody));
    const { headers } = ctx.req;
    const run = triggers.handleWebhook(ctx.params.workflowId, ctx.rest, { headers, body, rawBody });
    ctx.status = 202;
    return { runId: run.id };
  });
}

/** @param {WorkflowDefinition} definition not validated yet */
function startsByItself(definition) {
  return Array.isArray(definition.triggers) && definition.triggers.some((trigger) => trigger?.type !== 'manual');
}
