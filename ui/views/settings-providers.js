// @ts-check
/** Settings → Models: providers, which model does what, and daily limits. */
import { path } from '../api.js';
import { h, replace } from '../dom.js';
import { formatDateTime, plural } from '../format.js';
import { askDialog } from '../components/dialog.js';
import { keyText, providerForm, showTest } from '../components/provider-form.js';
import { routesEditor } from '../components/routes-editor.js';
import { badge, button, checkbox, emptyState, field, input, notice, section, select, skeleton } from '../components/ui.js';

/**
 * The models of a provider that are not used at the moment, each once, with the reason in the provider's words.
 * @param {any} status answer of GET /api/status @param {string} provider @returns {string[]}
 */
export function restingModels(status, provider) {
  const routes = Array.isArray(status?.llm?.routes) ? status.llm.routes : [];
  return [...new Set(routes.filter((/** @type {any} */ r) => r.provider === provider && r.note)
    .map((/** @type {any} */ r) => `${r.model}: ${r.note.text}${r.lastError ? ` (${r.lastError})` : ''}`))];
}

/** @param {import('../context.js').Ctx} ctx @param {HTMLElement} body */
export function providersSection(ctx, body) {
  const list = h('div', { class: 'stack' });
  const adding = h('div');
  /** What the test of a provider that was just added has found; its form is gone by then. */
  const report = h('div', { 'aria-live': 'polite' });
  const routes = h('div', { class: 'min-list' });
  const limits = h('div', { class: 'card stack' });
  replace(body,
    section('Providers', { intro: 'Where the models come from. Add more than one, so that AutoForge can go on when one of them reaches its free limit.' }, list, report, adding),
    section('Which model does what', { intro: 'AutoForge tries the models of a task from top to bottom until one answers.' }, routes),
    section('Daily limits', {}, limits));

  /** The saved routes that the editor shows. */
  let shown = '';
  /** @param {any[]} providers @param {any} byRole */
  const drawRoutes = (providers, byRole) => {
    shown = JSON.stringify(byRole);
    replace(routes, routesEditor(ctx, providers, byRole));
  };
  /** A test can change the routes. Unsaved entries in the editor are only given up when it did. */
  const refreshRoutes = async () => {
    await ctx.refreshStatus();
    const answer = await ctx.attempt(() => ctx.api.get('/api/providers'));
    if (!answer || JSON.stringify(answer.routes) === shown) return;
    drawRoutes(answer.providers, answer.routes);
    ctx.toast('The models that AutoForge uses were adjusted to the result of the test.');
  };

  const live = ctx.live(list, {
    skeleton: skeleton(2, 'card'),
    load: (signal) => ctx.api.get('/api/providers', signal),
    render({ providers, presets, routes: byRole }) {
      drawRoutes(providers, byRole);
      drawAdd(presets, providers);
      return providers.length === 0
        ? emptyState('No provider yet', 'AutoForge needs at least one to write software.')
        : providers.map(providerCard);
    },
  });

  /** @param {any} p */
  function providerCard(p) {
    const editing = h('div', { hidden: true });
    const result = h('div', { 'aria-live': 'polite' });
    const count = p.options?.models?.length ?? 0;
    const resting = h('div');
    const showResting = () => {
      const models = restingModels(ctx.status(), p.id);
      replace(resting, models.length === 0 ? null : notice('warn',
        h('p', null, 'Not used at the moment:'), h('ul', null, models.map((text) => h('li', null, text))),
        h('p', null, 'They stay in your list and are used again as soon as they answer. "Test" asks them now.')));
    };
    showResting();
    const test = async () => {
      replace(result, h('p', { class: 'meta' }, 'Testing the connection and the models. This can take a minute or two…'));
      const answer = await ctx.attempt(() => ctx.api.post(path`/api/providers/${p.id}/test`));
      showTest(result, answer);
      if (answer) await refreshRoutes();
      showResting();
    };
    const edit = () => {
      editing.hidden = !editing.hidden;
      if (editing.hidden) replace(editing);
      else {
        replace(editing, providerForm(ctx, { provider: p, onSaved: () => void refreshRoutes() }), h('div', { class: 'actions' }, button('Close', { onClick: () => live.refresh().then(() => { edit(); }) })));
        /** @type {HTMLElement | null} */ (editing.querySelector('input'))?.focus();
      }
    };
    const setEnabled = async () => {
      await ctx.api.post('/api/providers', { id: p.id, enabled: !p.enabled });
      ctx.toast(p.enabled ? `${p.label} is off.` : `${p.label} is on.`);
      ctx.refreshStatus();
      await live.refresh();
    };
    return h('article', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', null, p.label), badge(p.enabled ? { label: 'On', tone: 'ok' } : { label: 'Off', tone: 'neutral' })),
      h('p', { class: 'meta' }, h('code', null, p.baseUrl), ' · ', p.options?.auth === 'none' ? 'No key needed' : keyText(p), ' · ', plural(count, 'model'), p.options?.modelsFetchedAt ? ` (checked ${formatDateTime(p.options.modelsFetchedAt)})` : ''),
      h('div', { class: 'actions' },
        button('Test', { small: true, label: `Test ${p.label}`, key: `test-${p.id}`, onClick: test }),
        button('Edit', { small: true, icon: 'edit', label: `Edit ${p.label}`, key: `edit-${p.id}`, onClick: edit }),
        button(p.enabled ? 'Switch off' : 'Switch on', { small: true, label: `${p.enabled ? 'Switch off' : 'Switch on'} ${p.label}`, key: `power-${p.id}`, onClick: setEnabled }),
        button('Remove', { small: true, variant: 'quiet', icon: 'trash', label: `Remove ${p.label}`, key: `remove-${p.id}`, onClick: () => remove(p) })),
      resting, result, editing);
  }

  /** @param {any[]} presets @param {any[]} providers */
  function drawAdd(presets, providers) {
    const free = presets.filter((p) => p.id === 'custom' || !providers.some((x) => x.id === p.id));
    const form = h('div');
    const choice = select([{ value: '', label: 'Choose a provider…' }, ...free.map((p) => ({ value: p.id, label: p.label }))], '');
    choice.addEventListener('change', () => {
      const preset = free.find((p) => p.id === choice.value);
      replace(form, preset ? providerForm(ctx, {
        preset,
        onSaved: ({ test }) => {
          replace(report);
          ctx.refreshStatus();
          // A failed test keeps the form open, with its message, so that the entries can be corrected.
          // So does one in which no model answered, because the person has to read what was found.
          if (test?.ok && test.probe?.answered === false) refreshRoutes();
          else if (test?.ok) {
            ctx.toast(test.detail ?? 'Connected.');
            showTest(report, test);
            live.refresh();
          }
        },
      }) : null);
    });
    replace(adding, h('div', { class: 'card stack' }, field('Add a provider', choice), form));
  }

  /** @param {any} p */
  async function remove(p) {
    const sure = await askDialog({
      title: `Remove ${p.label}?`, confirm: 'Remove', danger: true,
      body: h('p', null, 'Its saved key is deleted, and AutoForge stops using its models. You can add it again at any time.'),
      onConfirm: async () => Boolean(await ctx.attempt(() => ctx.api.del(path`/api/providers/${p.id}`))),
    });
    if (!sure) return;
    ctx.toast(`${p.label} was removed.`);
    ctx.refreshStatus();
    await live.refresh();
  }

  ctx.live(limits, {
    skeleton: skeleton(3, 'text'),
    load: async (signal) => (await ctx.api.get('/api/settings', signal)).settings['llm.defaults'],
    render(value) {
      const calls = input({ inputmode: 'numeric', value: value.dailyCallCap ?? '' });
      const tokens = input({ inputmode: 'numeric', value: value.dailyTokenCap ?? '' });
      const fields = [
        { control: calls, key: 'dailyCallCap', node: field('Most requests per day', calls, { optional: true, hint: 'Empty means no limit of your own.' }) },
        { control: tokens, key: 'dailyTokenCap', node: field('Most tokens per day', tokens, { optional: true, hint: 'A token is about three quarters of a word.' }) },
      ];
      const cache = checkbox('Reuse earlier answers for identical requests', value.cacheEnabled, { hint: 'Saves your limits when a run is repeated.' });
      const save = async () => {
        /** @type {any} */
        const next = { ...value, cacheEnabled: cache.input.checked };
        for (const f of fields) {
          const text = f.control.value.trim();
          const ok = text === '' || (/^\d+$/.test(text) && Number(text) > 0);
          f.node.setError(ok ? '' : 'Enter a whole number above 0, or leave it empty.');
          if (!ok) {
            f.control.focus();
            return;
          }
          next[f.key] = text === '' ? null : Number(text);
        }
        await ctx.api.put('/api/settings/llm.defaults', { value: next });
        ctx.toast('Saved.');
      };
      return [h('div', { class: 'columns' }, fields.map((f) => f.node)), cache, h('div', { class: 'actions' }, button('Save limits', { variant: 'primary', onClick: save }))];
    },
  });
}
