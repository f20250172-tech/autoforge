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
/** @typedef {import('../types.js').CapabilityRecord} CapabilityRecord */

/**
 * `activate` writes the definitions and switches them on, `upgrade` writes them but keeps each one on or off as it
 * was. `enable` and `load` (at startup) add only missing ones, so that edits made by the person survive; `enable` also
 * switches all of them on. "On" never applies to a workflow that starts by itself unless a person had switched it on.
 * @typedef {'activate' | 'upgrade' | 'enable' | 'load'} WorkflowMode
 */

/** Name of the entry in the install report that lists the workflows left switched off. */
export const SWITCHED_OFF_CHECK = 'automatic workflows';

/**
 * @param {WorkflowStore} workflows
 * @param {WorkflowDefinition[]} definitions
 * @param {{ capability: string, mode: WorkflowMode, startAgain?: string[] }} options `startAgain`: workflows that
 *   were on when the capability was switched off
 * @returns {string[]} for each workflow that was left switched off, a sentence for the person
 */
export function storeWorkflows(workflows, definitions, { capability, mode, startAgain = [] }) {
  /** @type {string[]} */
  const notices = [];
  for (const shipped of definitions) {
    const existing = workflows.get(shipped.id);
    if (existing && mode === 'load') continue;
    if (existing && existing.origin.capability !== capability) throw foreignWorkflow(shipped.id);
    const keepsEdits = existing !== undefined && mode === 'enable';
    const definition = keepsEdits ? existing.definition : shipped;
    const open = openWebhook(definition);
    const enabled = !open && isWanted(definition, existing, mode, startAgain);
    if (keepsEdits) workflows.setEnabled(definition.id, enabled);
    else workflows.save(definition, { origin: { capability }, enabled });

    const wasOff = mode === 'upgrade' && existing?.enabled === false;
    if (enabled || wasOff || !startsByItself(definition)) continue;
    notices.push(`The workflow "${definition.id}" starts by itself and is switched off until you switch it on under `
      + `Workflows.${open ? ` Its webhook "${open.path}" needs a secret first ("secretRef").` : ''}`);
  }
  return notices;
}

/**
 * @param {WorkflowDefinition} definition @param {WorkflowRecord | undefined} existing @param {WorkflowMode} mode
 * @param {string[]} startAgain
 */
function isWanted(definition, existing, mode, startAgain) {
  if (!startsByItself(definition)) return mode === 'upgrade' ? existing?.enabled ?? true : true;
  // A new version that adds the first automatic trigger was never agreed to either.
  if (!existing || !startsByItself(existing.definition)) return false;
  return existing.enabled || startAgain.includes(definition.id);
}

/** @param {string} id */
export function foreignWorkflow(id) {
  return new ConflictError(`A workflow with the id "${id}" already exists and would be overwritten.`, { id });
}
