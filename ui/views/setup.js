// @ts-check
/** First-run setup: connect a model provider, then choose production hours. */
import { append, h, replace } from '../dom.js';
import { button, errorPanel, linkButton, notice, pageHeader, skeleton } from '../components/ui.js';
import { hoursEditor } from '../components/hours-editor.js';
import { providerForm } from '../components/provider-form.js';

/** Groups of presets, in the order they are recommended. */
const GROUPS = [
  { title: 'Recommended', text: 'One key for many free models.', test: (/** @type {any} */ p) => p.kind === 'freellmapi' },
  { title: 'On this computer', text: 'Private and without limits, but slower. Needs a strong computer.', test: (/** @type {any} */ p) => p.options?.auth === 'none' },
  { title: 'Directly from a provider', text: 'Free accounts with daily limits. Needs a key from their website.', test: (/** @type {any} */ p) => p.id !== 'custom' },
  { title: 'Something else', text: '', test: () => true },
];

/** @param {any[]} presets */
export function groupPresets(presets) {
  const left = [...presets];
  return GROUPS.map((g) => ({ ...g, presets: left.filter(g.test).map((p) => left.splice(left.indexOf(p), 1)[0]) })).filter((g) => g.presets.length > 0);
}

/** @param {number} current */
function stepIndicator(current) {
  return h('ol', { class: 'stepper', 'aria-label': 'Setup steps' }, ['Connect models', 'Working hours'].map((text, i) =>
    h('li', { 'aria-current': i + 1 === current ? 'step' : undefined, class: i + 1 < current ? 'is-done' : '' }, h('span', { class: 'step-number', 'aria-hidden': 'true' }, String(i + 1)), text)));
}

/** @param {import('../context.js').Ctx} ctx */
export function setupView(ctx) {
  const intro =
    'AutoForge writes software with the help of language models, and it needs access to at least one. ' +
    'Choose where the models come from; every option below has a free way to start.';
  const body = h('div', { class: 'stack' }, skeleton(4, 'card'));
  append(ctx.root, [h('div', { class: 'narrow' }, stepIndicator(1), pageHeader('Set up AutoForge', { intro }), body)]);

  const load = async () => {
    replace(body, skeleton(4, 'card'));
    try {
      const { presets, providers } = await ctx.api.get('/api/providers', ctx.signal);
      draw(presets, providers);
    } catch (err) {
      if (!ctx.signal.aborted) replace(body, errorPanel(err, load));
    }
  };
  load();

  /** @param {any[]} presets @param {any[]} providers */
  function draw(presets, providers) {
    const next = h('div', { class: 'actions setup-next' });
    const formArea = h('div', { class: 'card preset-form' });
    /** @param {boolean} works */
    const showNext = (works) => {
      replace(
        next,
        works
          ? linkButton('#/setup/hours', 'Continue', { variant: 'primary' })
          : button('Skip for now', {
              variant: 'quiet',
              onClick: () => {
                ctx.skipSetup();
                ctx.navigate('#/');
              },
            }),
      );
    };
    /** @param {any} preset */
    const choose = (preset) => {
      const existing = providers.find((p) => p.id === preset.id);
      replace(
        formArea,
        h('h2', null, preset.label),
        providerForm(ctx, {
          preset,
          provider: existing,
          onSaved({ provider, test }) {
            providers = [...providers.filter((p) => p.id !== provider.id), provider];
            ctx.refreshStatus();
            showNext(test?.ok === true);
          },
        }),
      );
    };
    const groups = groupPresets(presets).map((g) =>
      h(
        'fieldset',
        { class: 'preset-group' },
        h('legend', null, g.title),
        g.text ? h('p', { class: 'hint' }, g.text) : null,
        g.presets.map((p) => {
          const id = `preset-${p.id}`;
          return h(
            'div',
            { class: 'preset' },
            h('input', { type: 'radio', name: 'preset', id, value: p.id, checked: p.id === presets[0]?.id, on: { change: () => {
              choose(p);
              // On a phone the form is below the list, out of sight.
              formArea.scrollIntoView({ block: 'nearest' });
            } } }),
            h('label', { for: id }, p.label),
          );
        }),
      ));
    if (presets.length === 0) {
      replace(body, notice('bad', 'AutoForge offered no providers to choose from. Restart it and reload this page.'));
      return;
    }
    replace(body, h('div', { class: 'setup-grid' }, h('div', { class: 'preset-list' }, groups), h('div', null, formArea, next)));
    choose(presets[0]);
    showNext(ctx.status()?.llm?.configured === true && providers.length > 0);
  }
}

/** @param {import('../context.js').Ctx} ctx */
export function setupHoursView(ctx) {
  const body = h('div', { class: 'card' });
  append(ctx.root, [
    h(
      'div',
      { class: 'narrow' },
      stepIndicator(2),
      pageHeader('When may AutoForge work?', {
        intro: 'Building uses this computer and your free model limits. You can change the hours at any time in Settings.',
        back: { href: '#/setup', text: 'Back to models' },
      }),
      body,
    ),
  ]);
  ctx.live(body, {
    skeleton: skeleton(3, 'text'),
    load: (signal) => ctx.api.get('/api/settings', signal),
    render({ settings }) {
      const editor = hoursEditor(settings.production);
      return [
        editor.element,
        h('div', { class: 'actions' }, button('Save and finish', {
          variant: 'primary',
          onClick: () => ctx.attempt(async () => {
            const value = editor.read();
            if (!value) return;
            await ctx.api.put('/api/settings/production', { value });
            await ctx.refreshStatus();
            ctx.toast('Setup is complete. Tell AutoForge what to build.');
            ctx.navigate('#/');
          }),
        })),
      ];
    },
  });
}
