// @ts-check
/**
 * How the workflow definitions of a capability get into the workflow store, and which of them are switched on.
 *
 * A workflow with a schedule, webhook or event trigger starts without anybody asking for it. Installing a capability
 * is not consent to that: such a workflow stays off until a person switches it on.
 */
import { ConflictError } from '../core/errors.js';
import { openWebhook, startsByItself } from '../workflows/store.js';

/** @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition */
/** @typedef {import('../types.js').WorkflowRecord} WorkflowRecord */
/** @typedef {import('../types.js').WorkflowStore} WorkflowStore */

/**
 * `install` writes the definitions of the version that is put into use. `enable` and `load` (at startup) add only
 * missing ones, so that edits made by the person survive.
 * @typedef {'install' | 'enable' | 'load'} WorkflowMode
 */
/**
 * What is known about which workflows a person wants on.
 * @typedef {object} KnownStates
 * @property {boolean} continues the version before is of the same origin, so what the person decided about its
 *   workflows holds for those of the same name. What was agreed to for somebody else's workflow does not
 * @property {string[]} [pausedOn] when that version is switched off: which of its workflows were on before
 * @property {string[]} [lastOn] which workflows of the version that comes (back) into use were on when it was last in use
 */

/** Name of the entry in the install report that lists the workflows left switched off. */
export const SWITCHED_OFF_CHECK = 'automatic workflows';

/**
 * @param {WorkflowStore} workflows
 * @param {WorkflowDefinition[]} definitions
 * @param {{ capability: string, mode: WorkflowMode } & KnownStates} options
 * @returns {string[]} for each workflow that is off although somebody could expect it to be on, a sentence for the person
 */
export function storeWorkflows(workflows, definitions, { capability, mode, ...known }) {
  /** @type {string[]} */
  const notices = [];
  for (const shipped of definitions) {
    const existing = workflows.get(shipped.id);
    if (existing && mode === 'load') continue;
    if (existing && existing.origin.capability !== capability) throw foreignWorkflow(shipped.id);
    const keepsEdits = existing !== undefined && mode === 'enable';
    const definition = keepsEdits ? existing.definition : shipped;
    const open = openWebhook(definition);
    const { isWanted, notice } = decide(definition, known.continues ? existing : undefined, known);
    const enabled = isWanted && !open;
    if (keepsEdits) workflows.setEnabled(definition.id, enabled);
    else workflows.save(definition, { origin: { capability }, enabled });

    if (enabled) continue;
    if (open && (isWanted || notice)) {
      notices.push(`${STARTS_BY_ITSELF(definition.id)} Its webhook "${open.path}" needs a secret first ("secretRef").`);
    } else if (notice) notices.push(notice);
  }
  return notices;
}

const STARTS_BY_ITSELF = (/** @type {string} */ id) => `The workflow "${id}" starts by itself and is switched off until `
  + 'you switch it on under Workflows.';

/**
 * The last word of the person about a workflow counts. When it has none that still applies, the workflow is as it was
 * when this version was last in use; and when that is not known either, it is new: on, unless it starts by itself.
 * @param {WorkflowDefinition} definition @param {WorkflowRecord | undefined} existing @param {KnownStates} known
 * @returns {{ isWanted: boolean, notice?: string }}
 */
function decide(definition, existing, { pausedOn, lastOn }) {
  const { id } = definition;
  const wasOn = lastOn?.includes(id);
  const isAutomatic = startsByItself(definition);
  if (existing) {
    const before = existing.definition;
    if (existing.enabled || pausedOn?.includes(id)) {
      // A new version that adds the first automatic trigger was never agreed to.
      if (!isAutomatic || startsByItself(before) || wasOn) return { isWanted: true };
      return { isWanted: false, notice: STARTS_BY_ITSELF(id) };
    }
    // AutoForge itself keeps such a workflow off, so that it is off says nothing about what the person wants.
    const isHeldBack = openWebhook(before) !== undefined || (startsByItself(before) && !isAutomatic);
    if (!wasOn || !isHeldBack) {
      return { isWanted: false, ...(wasOn ? { notice: `The workflow "${id}" was on when this version was last in use. It `
        + 'stays off, because it was switched off after that. You can switch it on under Workflows.' } : {}) };
    }
  }
  if (lastOn) return { isWanted: wasOn === true };
  return isAutomatic ? { isWanted: false, notice: STARTS_BY_ITSELF(id) } : { isWanted: true };
}

/** @param {string} id */
export function foreignWorkflow(id) {
  return new ConflictError(`A workflow with the id "${id}" already exists and would be overwritten.`, { id });
}
