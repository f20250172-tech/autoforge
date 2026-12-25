// @ts-check
/** "What should I build?": the request, how to build it, and where a person wants to be asked. */
import { append, h, uid } from '../dom.js';
import { href } from '../router.js';
import { button, checkbox, field, input, select, textarea } from './ui.js';

const MODES = [
  { id: 'auto', label: 'Decide for me', hint: 'Uses a tested blueprint when one fits your request, and writes from scratch otherwise.' },
  { id: 'blueprint', label: 'Blueprint', hint: 'Adapts a complete, tested project. Fastest and most reliable.' },
  { id: 'scratch', label: 'From scratch', hint: 'Writes everything new. For anything the blueprints do not cover; takes longer.' },
];
const GATES = [
  { id: 'spec', label: 'Before planning', hint: 'You see what will be built and approve it.' },
  { id: 'plan', label: 'Before coding', hint: 'You see the list of files and approve it.' },
  { id: 'release', label: 'Before it is marked as finished', hint: 'You decide after all checks have passed.' },
];

/**
 * @param {import('../context.js').Ctx} ctx
 * @returns {HTMLElement}
 */
export function buildForm(ctx) {
  const request = textarea({ rows: 5, maxlength: '20000', placeholder: 'For example: a page where my customers can book a repair appointment, and where I can see all bookings of the week.' });
  const name = input({ maxlength: '80' });
  const group = uid('mode');
  const modes = MODES.map((m) => ({ ...m, node: checkbox(m.label, m.id === 'auto', { type: 'radio', name: group, value: m.id, hint: m.hint, onChange: showBlueprints }) }));
  const blueprint = select([{ value: '', label: 'The one that fits best' }], '');
  const blueprintField = field('Which blueprint?', blueprint);
  blueprintField.hidden = true;
  const kind = select([
    { value: 'app', label: 'An app or website' }, { value: 'capability', label: 'A tool that AutoForge can use itself' }, { value: 'workflow', label: 'An automation (workflow)' },
  ], 'app');
  const gates = GATES.map((g) => ({ id: g.id, node: checkbox(g.label, false, { hint: g.hint }) }));
  const now = checkbox('Start right away, although it is outside production hours', false);
  now.hidden = true;
  const requestField = field('What should I build?', request, { hint: 'Describe it as you would to a person: who uses it, what they can do, and what matters most.' });
  requestField.classList.add('build-request');

  const mode = () => modes.find((m) => m.node.input.checked)?.id ?? 'auto';
  function showBlueprints() {
    blueprintField.hidden = mode() !== 'blueprint';
  }

  const submit = async () => {
    const text = request.value.trim();
    requestField.setError(text === '' ? 'Describe what you want first.' : '');
    if (text === '') {
      request.focus();
      return;
    }
    /** @type {any} */
    const build = { request: text, mode: mode(), kind: kind.value, gates: Object.fromEntries(gates.map((g) => [g.id, g.node.input.checked])) };
    if (name.value.trim()) build.name = name.value.trim();
    if (build.mode === 'blueprint' && blueprint.value) build.blueprint = blueprint.value;
    const answer = await ctx.attempt(() => ctx.api.post('/api/runs', { kind: 'build', input: build, ...(!now.hidden && now.input.checked ? { ignoreWindow: true } : {}) }));
    if (!answer) return;
    ctx.toast('The build was added.');
    ctx.navigate(href(['runs', answer.run.id]));
  };

  // Defaults and blueprints only refine the form; it is usable before they arrive.
  ctx.attempt(async () => {
    const [{ settings }, { blueprints }] = await Promise.all([ctx.api.get('/api/settings', ctx.signal), ctx.api.get('/api/capabilities', ctx.signal)]);
    for (const g of gates) g.node.input.checked = settings['builder.defaults']?.gates?.[g.id] === true;
    append(blueprint, blueprints.map((/** @type {any} */ b) => h('option', { value: b.name }, b.title || b.name)));
  });
  ctx.watchStatus((status) => {
    now.hidden = status?.scheduler?.withinWindow !== false;
  });

  return h(
    'form',
    { class: 'card build-form', novalidate: true, on: { submit: (/** @type {Event} */ e) => e.preventDefault() } },
    requestField,
    h('details', { class: 'build-options' }, h('summary', null, 'Options'),
      h('div', { class: 'stack' },
        h('div', { class: 'columns' }, field('Name', name, { optional: true }), field('What is it?', kind)),
        h('fieldset', { class: 'plain' }, h('legend', null, 'How to build it'), h('div', { class: 'choices' }, modes.map((m) => m.node)), blueprintField),
        h('fieldset', { class: 'plain' }, h('legend', null, 'Ask me before going on'), h('div', { class: 'choices' }, gates.map((g) => g.node))))),
    now,
    h('div', { class: 'actions' }, button('Build', { variant: 'primary', type: 'submit', onClick: submit })),
  );
}
