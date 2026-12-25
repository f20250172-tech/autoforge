// @ts-check
/** One workflow: its steps in words, and an editor for its JSON definition with the server's validation. */
import { path } from '../api.js';
import { append, h, replace } from '../dom.js';
import { formatUntil } from '../format.js';
import { parseJson } from '../schema-form.js';
import { describeTriggers } from '../workflow-text.js';
import { askDialog } from '../components/dialog.js';
import { runRow } from '../components/run-row.js';
import { button, field, notice, pageHeader, section, skeleton, textarea, toggle } from '../components/ui.js';
import { startWorkflow, workflowSteps } from '../components/workflow-steps.js';

/** @param {import('../context.js').Ctx} ctx */
export function workflowView(ctx) {
  const id = ctx.params.id;
  const back = { href: '#/workflows', text: 'All workflows' };
  const loading = h('div');
  const header = h('div');
  const steps = h('div', { class: 'card' });
  const recent = h('div');
  const problems = h('div', { class: 'editor-problems', 'aria-live': 'polite' });
  const editor = textarea({ class: 'code', rows: 22, spellcheck: 'false', wrap: 'off' });
  const editorField = field('Definition (JSON)', editor, { hint: 'For exact changes. AutoForge checks the definition before it saves it.' });
  /** What the editor was filled with; tells whether it has unsaved changes. */
  let original = '';
  const revert = button('Undo my changes', { onClick: () => { editor.value = original; changed(); replace(problems); } });
  const content = h('div', { class: 'stack-large', hidden: true },
    section('Steps', {}, steps),
    recent,
    section('Edit', {}, h('div', { class: 'editor-grid card' }, editorField, problems),
      h('div', { class: 'actions' }, button('Save changes', { variant: 'primary', onClick: save }), revert)));
  append(ctx.root, [header, loading, content]);
  replace(header, pageHeader('Workflow', { back }));

  const changed = () => { revert.disabled = editor.value === original; };
  editor.addEventListener('input', changed);

  const live = ctx.live(loading, {
    skeleton: skeleton(5, 'text'),
    topics: ['run.status'],
    async load(signal) {
      const { workflows, upcoming } = await ctx.api.get('/api/workflows', signal);
      const { runs } = await ctx.api.get('/api/runs?kind=workflow&limit=100', signal);
      return {
        workflow: workflows.find((/** @type {any} */ w) => w.id === id) ?? null,
        next: upcoming.find((/** @type {any} */ u) => u.workflowId === id)?.at ?? null,
        runs: runs.filter((/** @type {any} */ r) => r.workflowId === id).slice(0, 5),
      };
    },
    update({ workflow, next, runs }) {
      if (!workflow) {
        content.hidden = true;
        replace(loading, notice('warn', 'This workflow does not exist any more.'));
        return;
      }
      replace(loading);
      content.hidden = false;
      ctx.setTitle(workflow.name);
      replace(header, pageHeader(workflow.name, {
        back,
        intro: [workflow.definition.description, h('br'), describeTriggers(workflow.definition), next && workflow.enabled ? ` · next run ${formatUntil(next)}` : ''],
        actions: [
          toggle(`${workflow.name} switched on`, workflow.enabled, (on) => setEnabled(workflow, on), 'toggle'),
          button('Run', { icon: 'play', variant: 'primary', key: 'run', disabled: !workflow.enabled, onClick: () => startWorkflow(ctx, workflow) }),
          button('Delete', { icon: 'trash', key: 'delete', onClick: () => remove(workflow) }),
        ],
      }));
      replace(steps, workflowSteps(workflow.definition));
      replace(recent, runs.length > 0 ? section('Latest runs', {}, h('ul', { class: 'rows' }, runs.map(runRow))) : null);
      const text = JSON.stringify(workflow.definition, null, 2);
      // Never overwrite what somebody is editing.
      if (editor.value === original) editor.value = text;
      original = text;
      changed();
    },
  });

  async function save() {
    const parsed = parseJson(editor.value);
    if (!parsed.ok) {
      editorField.setError(parsed.message);
      replace(problems);
      editor.focus();
      return;
    }
    editorField.setError('');
    try {
      const { workflow } = await ctx.api.put(path`/api/workflows/${id}`, { definition: parsed.value });
      replace(problems);
      original = editor.value;
      ctx.toast('The workflow was saved.');
      await live.refresh();
      if (workflow.id !== id) ctx.navigate('#/workflows');
    } catch (err) {
      const list = /** @type {any} */ (err)?.problems ?? [];
      if (list.length === 0) throw err;
      replace(problems, notice('bad', h('p', null, h('strong', null, 'Not saved. Please correct:')),
        h('ul', null, list.map((/** @type {any} */ p) => h('li', null, p.path ? h('code', null, p.path) : null, p.path ? ' ' : null, p.message)))));
    }
  }

  /** @param {any} workflow @param {boolean} on */
  async function setEnabled(workflow, on) {
    await ctx.api.put(path`/api/workflows/${id}`, { enabled: on });
    ctx.toast(on ? `"${workflow.name}" is on.` : `"${workflow.name}" is off.`);
    await live.refresh();
  }

  /** @param {any} workflow */
  async function remove(workflow) {
    const sure = await askDialog({
      title: `Delete "${workflow.name}"?`, confirm: 'Delete', danger: true,
      body: h('p', null, 'The workflow is removed and does not start any more. Its earlier runs stay in the list of runs.'),
      onConfirm: async () => Boolean(await ctx.attempt(() => ctx.api.del(path`/api/workflows/${id}`))),
    });
    if (!sure) return;
    ctx.toast('The workflow was deleted.');
    ctx.navigate('#/workflows');
  }
}
