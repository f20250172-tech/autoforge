// @ts-check
/** Which models are used for what: one ordered list per role. AutoForge tries them from top to bottom. */
import { h, replace, uid } from '../dom.js';
import { goneText } from '../status.js';
import { button, input, notice, select } from './ui.js';

const ROLES = [
  { id: 'plan', label: 'Planning', hint: 'Specifications and plans. Use your strongest model.' },
  { id: 'code', label: 'Writing code', hint: 'Writes and repairs files. Use your strongest model.' },
  { id: 'review', label: 'Reviewing', hint: 'Checks the work. A different model than the writer finds more mistakes.' },
  { id: 'fast', label: 'Small tasks', hint: 'Sorting and summaries. A small, fast model saves your limits.' },
  { id: 'chat', label: 'Answers', hint: 'Conversational answers in workflows.' },
];

/**
 * @param {import('../context.js').Ctx} ctx @param {any[]} providers @param {any} routes RoutesByRole
 * @returns {HTMLElement}
 */
export function routesEditor(ctx, providers, routes) {
  if (providers.length === 0) return notice('info', 'Add a provider first. AutoForge then fills in sensible models by itself.');
  const lists = Object.fromEntries(ROLES.map((r) => [r.id, structuredClone(routes?.[r.id] ?? [])]));
  // One list of suggestions per provider; they can have hundreds of models.
  const suggestions = new Map(providers.map((p) => [p.id, h('datalist', { id: uid('models') }, (p.options?.models ?? []).map((/** @type {string} */ m) => h('option', { value: m })))]));

  const blocks = ROLES.map((role) => {
    const list = lists[role.id];
    const body = h('div', { class: 'route-list' });
    const draw = () =>
      replace(body,
        list.length === 0 ? h('p', { class: 'hint' }, 'No model of its own. It uses the models of another task.') : null,
        list.map((/** @type {any} */ route, /** @type {number} */ i) => {
          const known = providers.some((p) => p.id === route.provider);
          const provider = select([...providers.map((p) => ({ value: p.id, label: p.label })), ...(known ? [] : [{ value: route.provider, label: `${route.provider} (removed)` }])], route.provider, { 'aria-label': `${role.label}, choice ${i + 1}: provider` });
          const model = input({ value: route.model, list: suggestions.get(route.provider)?.id, spellcheck: 'false', 'aria-label': `${role.label}, choice ${i + 1}: model`, placeholder: 'Model name' });
          provider.addEventListener('change', () => {
            route.provider = provider.value;
            route.model = providers.find((p) => p.id === provider.value)?.options?.models?.[0] ?? '';
            draw();
          });
          const gone = h('p', { class: 'field-error route-gone' });
          const showGone = () => {
            gone.textContent = goneText(ctx.status(), route.provider, route.model.trim());
            gone.hidden = gone.textContent === '';
          };
          showGone();
          model.addEventListener('input', () => {
            route.model = model.value;
            showGone();
          });
          /** @param {number} by */
          const move = (by) => {
            [list[i], list[i + by]] = [list[i + by], list[i]];
            draw();
          };
          return h('div', { class: 'route' }, h('span', { class: 'queue-number', 'aria-hidden': 'true' }, String(i + 1)), provider, model,
            h('div', { class: 'row-actions' },
              button('Earlier', { small: true, variant: 'quiet', icon: 'up', iconOnly: true, label: `${role.label}: try choice ${i + 1} earlier`, disabled: i === 0, onClick: () => move(-1) }),
              button('Later', { small: true, variant: 'quiet', icon: 'down', iconOnly: true, label: `${role.label}: try choice ${i + 1} later`, disabled: i === list.length - 1, onClick: () => move(1) }),
              button('Remove', { small: true, variant: 'quiet', icon: 'close', iconOnly: true, label: `${role.label}: remove choice ${i + 1}`, onClick: () => { list.splice(i, 1); draw(); } })), gone);
        }),
        button('Add a model', { small: true, variant: 'quiet', icon: 'plus', label: `Add a model for ${role.label.toLowerCase()}`, onClick: () => {
          list.push({ provider: providers[0].id, model: providers[0].options?.models?.[0] ?? '' });
          draw();
          /** @type {HTMLElement | null} */ (body.querySelector('.route:last-of-type input'))?.focus();
        } }));
    draw();
    return h('fieldset', { class: 'role' }, h('legend', null, role.label), h('p', { class: 'hint' }, role.hint), body);
  });

  const problem = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const save = async () => {
    const empty = ROLES.find((r) => lists[r.id].some((/** @type {any} */ x) => String(x.model).trim() === ''));
    problem.hidden = !empty;
    problem.textContent = empty ? `"${empty.label}" has a line without a model. Choose one, or remove the line.` : '';
    if (empty) return;
    const cleaned = Object.fromEntries(Object.entries(lists).map(([role, list]) => [role, list.map((/** @type {any} */ r) => ({ ...r, model: r.model.trim() }))]));
    await ctx.api.put('/api/routes', { routes: cleaned });
    ctx.toast('The models were saved.');
    ctx.refreshStatus();
  };
  return h('div', { class: 'stack' }, [...suggestions.values()], h('div', { class: 'roles' }, blocks), problem, h('div', { class: 'actions' }, button('Save models', { variant: 'primary', onClick: save })));
}

