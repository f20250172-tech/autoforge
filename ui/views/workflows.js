// @ts-check
/** List of workflows, and writing a new one from a description. */
import { path } from '../api.js';
import { append, h, replace } from '../dom.js';
import { formatUntil } from '../format.js';
import { renderMarkdown } from '../markdown.js';
import { href } from '../router.js';
import { describeTriggers, startsByItself } from '../workflow-text.js';
import { badge, button, checkbox, emptyState, field, linkButton, notice, pageHeader, section, skeleton, textarea, toggle } from '../components/ui.js';
import { icon } from '../components/icons.js';
import { startWorkflow, workflowSteps } from '../components/workflow-steps.js';

/** @param {import('../context.js').Ctx} ctx */
export function workflowsView(ctx) {
  const list = h('div', { class: 'min-list' });
  append(ctx.root, [
    pageHeader('Workflows', {
      intro: 'Automations made of steps. Some steps run by themselves, others ask you. They start when you press Run, or on a schedule.',
      actions: linkButton('#/new-workflow', 'Create a workflow', { variant: 'primary', icon: 'plus' }),
    }),
    list,
  ]);
  const live = ctx.live(list, {
    skeleton: skeleton(3, 'card'),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/workflows', signal),
    render({ workflows, upcoming }) {
      if (workflows.length === 0) {
        return emptyState('No workflows yet', 'Describe a routine, for example "every Monday, summarise the news about my industry and ask me before saving it".', linkButton('#/new-workflow', 'Create a workflow', { variant: 'primary' }));
      }
      return h('ul', { class: 'card-list' }, workflows.map((/** @type {any} */ w) => {
        const next = upcoming.find((/** @type {any} */ u) => u.workflowId === w.id);
        return h('li', null, h('article', { class: 'card workflow-card' },
          h('div', { class: 'card-head' }, h('h2', null, h('a', { href: href(['workflows', w.id]) }, w.name)), toggle(`${w.name} switched on`, w.enabled, (on) => setEnabled(w, on), `toggle-${w.id}`)),
          w.definition.description ? h('p', { class: 'card-text' }, w.definition.description) : null,
          h('p', { class: 'meta' }, icon('clock', 'icon icon-inline'), ' ', describeTriggers(w.definition), next && w.enabled ? ` · next run ${formatUntil(next.at)}` : ''),
          h('div', { class: 'actions' },
            button('Run', { icon: 'play', small: true, label: `Run ${w.name}`, key: `run-${w.id}`, disabled: !w.enabled, onClick: () => startWorkflow(ctx, w) }),
            linkButton(href(['workflows', w.id]), 'Steps and settings', { small: true, variant: 'quiet' }),
            w.enabled ? null : h('span', { class: 'hint' }, 'Switch it on to run it.')),
        ));
      }));
    },
  });

  /** @param {any} workflow @param {boolean} on */
  async function setEnabled(workflow, on) {
    await ctx.api.put(path`/api/workflows/${workflow.id}`, { enabled: on });
    ctx.toast(on ? `"${workflow.name}" is on.` : `"${workflow.name}" is off. It does not start until you switch it on again.`);
    await live.refresh();
  }
}

/** @param {import('../context.js').Ctx} ctx */
export function newWorkflowView(ctx) {
  const description = textarea({ rows: 4, maxlength: '4000', placeholder: 'For example: every weekday at 8, research what is new about electric cars and ask me before saving the summary.' });
  const descriptionField = field('What should happen, and when?', description, {
    hint: 'Say what starts it, what it should do, and where you want to be asked. A model writes the steps; nothing is saved until you press Save.',
  });
  const result = h('div', { class: 'stack', 'aria-live': 'polite' });
  append(ctx.root, [
    pageHeader('Create a workflow', { back: { href: '#/workflows', text: 'All workflows' } }),
    h('form', { class: 'card stack', novalidate: true, on: { submit: (/** @type {Event} */ e) => e.preventDefault() } }, descriptionField,
      h('div', { class: 'actions' }, button('Write the steps', { variant: 'primary', type: 'submit', onClick: generate }))),
    result,
  ]);

  async function generate() {
    const text = description.value.trim();
    descriptionField.setError(text === '' ? 'Describe the workflow first.' : '');
    if (text === '') {
      description.focus();
      return;
    }
    replace(result, h('div', { class: 'card' }, h('p', null, 'A model is writing the workflow. This can take a minute or two.'), skeleton(4, 'text')));
    const answer = await ctx.attempt(() => ctx.api.post('/api/workflows/generate', { description: text }));
    if (ctx.signal.aborted) return;
    if (answer) show(answer.definition, answer.notes);
    else replace(result, notice('bad', 'No workflow was written. Try again, or describe it in other words.'));
  }

  /** @param {any} definition @param {string} notes */
  function show(definition, notes) {
    const automatic = startsByItself(definition);
    const enable = checkbox('Switch it on right away', !automatic, {
      hint: automatic ? `It would then start by itself: ${describeTriggers(definition)}. Read the steps first.` : 'It only runs when you press Run.',
    });
    const save = () => ctx.attempt(async () => {
      const { workflow } = await ctx.api.post('/api/workflows', { definition, enabled: enable.input.checked });
      ctx.toast(`"${workflow.name}" was saved.`);
      ctx.navigate(href(['workflows', workflow.id]));
    });
    replace(result, section(String(definition.name ?? 'New workflow'), { actions: badge({ label: 'Not saved yet', tone: 'warn' }) },
      h('div', { class: 'card stack' },
        definition.description ? h('p', null, definition.description) : null,
        h('p', { class: 'meta' }, icon('clock', 'icon icon-inline'), ' ', describeTriggers(definition)),
        workflowSteps(definition),
        notes ? notice('info', h('strong', null, 'Notes from the model'), renderMarkdown(notes, { headingOffset: 3 })) : null,
        h('details', null, h('summary', null, 'Show as JSON'), h('pre', { class: 'code-block', tabindex: '0' }, JSON.stringify(definition, null, 2))),
        enable,
        h('div', { class: 'actions' }, button('Save', { variant: 'primary', onClick: save }), button('Discard', { onClick: () => { replace(result); description.focus(); } })))));
  }
}
