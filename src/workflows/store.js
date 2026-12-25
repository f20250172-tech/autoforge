// @ts-check
/**
 * Workflow definitions in the `workflows` table, and the import of the definitions shipped with AutoForge.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConflictError, NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { applyDefaults, assertValid } from '../core/schema-validate.js';
import { isPlainObject, stableStringify } from '../core/util.js';
import { validateWorkflow } from './validate.js';

/**
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').Engine} Engine
 * @typedef {import('../types.js').ToolDefinition} ToolDefinition
 * @typedef {import('../types.js').ToolRegistry} ToolRegistry
 * @typedef {import('../types.js').ValidationResult} ValidationResult
 * @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition
 * @typedef {import('../types.js').WorkflowRecord} WorkflowRecord
 * @typedef {import('../types.js').WorkflowStore} WorkflowStore
 */

/** Steps through which a stranger who can start the workflow could run programs, or spend model quota on a build. */
const POWERFUL_STEPS = new Set(['shell', 'tool', 'agent', 'build', 'workflow']);

/** @typedef {Array<string | Pick<ToolDefinition, 'name'>>} ToolList names or definitions */

/**
 * Workflow store.
 *
 * References to other workflows are not checked on save: definitions may refer to each other and must be storable
 * in any order. A missing one is reported when the step runs.
 *
 * A workflow that anybody could start through a webhook without a secret cannot be switched on when its steps run
 * programs, tools, agents, builds or other workflows, whoever asks for it (see `openWebhook`).
 * @param {{ db: Db, clock: Clock, engine: Pick<Engine, 'createRun'>,
 *   getTools?: () => ToolList | Pick<ToolRegistry, 'list'> }} deps `getTools` returns the tool registry or a list of
 *   tools; it is called on every validation because capabilities add tools at run time. Without it, tool names are
 *   not checked.
 * @returns {WorkflowStore}
 */
export function createWorkflowStore({ db, clock, engine, getTools }) {
  /** @param {unknown} definition @returns {ValidationResult} */
  function validateDefinition(definition) {
    return validateWorkflow(definition, { knownTools: getTools ? toolNames(getTools()) : undefined });
  }

  /** @param {string} id @returns {WorkflowRecord | undefined} */
  function get(id) {
    const row = db.get('SELECT * FROM workflows WHERE id = ?', [id]);
    return row && toRecord(row);
  }

  /** @param {string} id @returns {WorkflowRecord} */
  function need(id) {
    const record = get(id);
    if (!record) throw new NotFoundError(`workflow ${id}`);
    return record;
  }

  /**
   * The next tick computes fresh fire times, so an edited or re-enabled schedule never fires for the past.
   * @param {string} id
   */
  function resetSchedule(id) {
    db.run('DELETE FROM trigger_state WHERE workflow_id = ?', [id]);
  }

  return {
    save(definition, options = {}) {
      const { ok, errors } = validateDefinition(definition);
      if (!ok) {
        const lines = errors.slice(0, 5).map((e) => (e.path === '' ? e.message : `${e.path}: ${e.message}`));
        const more = errors.length > 5 ? ` (and ${errors.length - 5} more)` : '';
        throw new ValidationError(`The workflow definition is not valid: ${lines.join('; ')}${more}`, errors);
      }
      return db.tx(() => {
        const existing = get(definition.id);
        const triggers = definition.triggers ?? [];
        const enabled = options.enabled ?? existing?.enabled ?? true;
        if (enabled) refuseOpenWebhook(definition);
        const origin = options.origin ?? existing?.origin ?? {};
        const now = clock.now();
        db.run(
          `INSERT INTO workflows (id, name, definition, enabled, origin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET name = excluded.name, definition = excluded.definition,
             enabled = excluded.enabled, origin = excluded.origin, updated_at = excluded.updated_at`,
          [
            definition.id,
            definition.name,
            JSON.stringify(definition),
            enabled ? 1 : 0,
            JSON.stringify(origin),
            now,
            now,
          ],
        );
        const isSame =
          existing?.enabled === enabled &&
          stableStringify(existing.definition.triggers ?? []) === stableStringify(triggers);
        if (!isSame) resetSchedule(definition.id);
        return need(definition.id);
      });
    },
    get,
    list: () => db.all('SELECT * FROM workflows ORDER BY name COLLATE NOCASE, id').map(toRecord),
    setEnabled(id, enabled) {
      db.tx(() => {
        const record = need(id);
        if (record.enabled === enabled) return;
        if (enabled) refuseOpenWebhook(record.definition);
        db.run('UPDATE workflows SET enabled = ?, updated_at = ? WHERE id = ?', [enabled ? 1 : 0, clock.now(), id]);
        resetSchedule(id);
      });
    },
    remove(id) {
      need(id);
      db.run('DELETE FROM workflows WHERE id = ?', [id]); // trigger_state rows go with it (ON DELETE CASCADE)
    },
    validate: validateDefinition,
    start(id, input, options = {}) {
      const { definition, enabled, name } = need(id);
      if (!enabled) {
        throw new ConflictError(`The workflow "${id}" is disabled. Enable it before starting it.`, { workflowId: id });
      }
      return engine.createRun({
        kind: 'workflow',
        title: name,
        input: { workflowId: id, input: prepareInput(definition, input) },
        workflowId: id,
        trigger: options.trigger,
        ignoreWindow: options.ignoreWindow,
        priority: options.priority,
      });
    },
  };
}

/** Whether a schedule, a webhook or an event starts the workflow. @param {WorkflowDefinition} definition */
export function startsByItself(definition) {
  return Array.isArray(definition?.triggers) && definition.triggers.some((trigger) => trigger?.type !== 'manual');
}

/**
 * The webhook that would let anybody who can reach AutoForge run programs through this workflow.
 * @param {WorkflowDefinition} definition a valid definition
 * @returns {{ index: number, path: string, step: string } | undefined} `step` is the type of the step in question
 */
export function openWebhook(definition) {
  const triggers = definition.triggers ?? [];
  const index = triggers.findIndex((trigger) => trigger.type === 'webhook' && !trigger.secretRef);
  const trigger = triggers[index];
  if (trigger?.type !== 'webhook') return undefined;
  const step = powerfulStep(definition.steps);
  return step ? { index, path: trigger.path, step } : undefined;
}

/** @param {WorkflowDefinition['steps']} steps @returns {string | undefined} */
function powerfulStep(steps) {
  for (const step of steps) {
    if (POWERFUL_STEPS.has(step.type)) return step.type;
    const inner = step.type === 'branch' ? [...step.then, ...(step.else ?? [])]
      : step.type === 'foreach' ? step.steps : [];
    const found = powerfulStep(inner);
    if (found) return found;
  }
  return undefined;
}

/** @param {WorkflowDefinition} definition @throws {ValidationError} */
function refuseOpenWebhook(definition) {
  const open = openWebhook(definition);
  if (!open) return;
  const path = `triggers.${open.index}.secretRef`;
  throw new ValidationError(
    `The workflow "${definition.id}" cannot be switched on: its webhook "${open.path}" has no secret, so any program `
      + `that reaches AutoForge could run its "${open.step}" step. Store a secret (forge secrets set <name>), put its `
      + 'name into the webhook as "secretRef", and switch the workflow on again. It can be saved switched off until '
      + 'then.',
    [{ path, message: `is needed because the workflow has a "${open.step}" step` }],
  );
}

/**
 * Fill in defaults and check the run input of a workflow.
 * @param {WorkflowDefinition} definition
 * @param {unknown} input `undefined` and `null` mean "no input"
 * @returns {Record<string, unknown>}
 * @throws {ValidationError}
 */
export function prepareInput(definition, input) {
  const schema = definition.inputs ?? {};
  const value = applyDefaults(schema, input ?? {});
  if (!isPlainObject(value)) {
    throw new ValidationError(`The input of the workflow "${definition.id}" must be an object with named values`);
  }
  assertValid(schema, value, `input for the workflow "${definition.id}"`);
  return value;
}

/**
 * Save every `*.json` definition in `dir` that is not stored yet. Existing rows are never touched, so edits
 * survive. A definition that could start by itself is saved disabled: a person has to switch it on. One bad file
 * does not keep the others from being imported.
 * @param {WorkflowStore} store
 * @param {string} dir a missing directory counts as empty
 * @returns {{ imported: string[], skipped: string[], failed: Array<{ file: string, message: string }> }} workflow ids
 */
export function importBuiltinWorkflows(store, dir) {
  /** @type {{ imported: string[], skipped: string[], failed: Array<{ file: string, message: string }> }} */
  const report = { imported: [], skipped: [], failed: [] };
  /** @type {string[]} */
  let files;
  try {
    files = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.json')).sort();
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return report;
    throw err;
  }
  for (const file of files) {
    try {
      /** @type {WorkflowDefinition} */
      const definition = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, ''));
      if (typeof definition?.id === 'string' && store.get(definition.id)) {
        report.skipped.push(definition.id);
        continue;
      }
      store.save(definition, { origin: { builtIn: true }, enabled: !startsByItself(definition) });
      report.imported.push(definition.id);
    } catch (err) {
      report.failed.push({ file, message: errorMessage(err) });
    }
  }
  return report;
}

/** @param {ToolList | Pick<ToolRegistry, 'list'>} tools */
function toolNames(tools) {
  const list = Array.isArray(tools) ? tools : tools.list();
  return list.map((tool) => (typeof tool === 'string' ? tool : tool.name));
}

/** @param {any} row @returns {WorkflowRecord} */
function toRecord(row) {
  return {
    id: row.id,
    name: row.name,
    definition: JSON.parse(row.definition),
    enabled: row.enabled === 1,
    origin: JSON.parse(row.origin),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
