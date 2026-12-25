// @ts-check
/** A workflow definition as readable, nested steps, and the form that starts a workflow. */
import { path } from '../api.js';
import { h } from '../dom.js';
import { href } from '../router.js';
import { describeSteps } from '../workflow-text.js';
import { askDialog } from './dialog.js';
import { schemaFields } from './schema-fields.js';

/** @param {any} definition */
export function workflowSteps(definition) {
  return stepList(describeSteps(definition));
}

/** @param {import('../workflow-text.js').StepText[]} steps @returns {HTMLElement} */
function stepList(steps) {
  if (steps.length === 0) return h('p', { class: 'hint' }, 'No steps.');
  return h('ol', { class: 'steps' }, steps.map((s) =>
    h(
      'li',
      { class: 'step' },
      h('p', { class: 'step-title' }, s.title, h('span', { class: 'chip' }, s.kind)),
      h('p', { class: 'step-text' }, s.text),
      s.groups.map((g) => h('div', { class: 'step-group' }, h('p', { class: 'step-label' }, g.label), stepList(g.steps))),
    )));
}

/** Ask for the inputs a workflow declares, start it and open the run. @param {import('../context.js').Ctx} ctx @param {any} workflow */
export async function startWorkflow(ctx, workflow) {
  const inputs = workflow.definition?.inputs;
  const hasInputs = inputs && Object.keys(inputs.properties ?? {}).length > 0;
  /** @param {unknown} value */
  const start = async (value) => {
    const answer = await ctx.attempt(() => ctx.api.post(path`/api/workflows/${workflow.id}/run`, value === undefined ? {} : { input: value }));
    if (!answer) return false;
    ctx.toast(`"${workflow.name}" was started.`);
    ctx.navigate(href(['runs', answer.run.id]));
    return true;
  };
  if (!hasInputs) {
    await start(undefined);
    return;
  }
  const fields = schemaFields(inputs);
  await askDialog({
    title: `Run "${workflow.name}"`,
    body: [h('p', null, 'This workflow needs some information first.'), fields.element],
    confirm: 'Run',
    async onConfirm() {
      const { ok, value } = fields.read();
      return ok ? start(value) : false;
    },
  });
}
