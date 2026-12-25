// @ts-check
/**
 * Connect a model provider. The key goes to the daemon once, in the request that saves it, and is cleared from the
 * page at once; afterwards only the hint the daemon returns (`••••abcd`) is known here.
 */
import { append, h, replace } from '../dom.js';
import { button, checkbox, externalLink, field, input, notice } from './ui.js';

/** @param {any} provider */
export const keyText = (provider) => (provider.hasKey ? `Key saved ${provider.keyHint || '••••'}` : 'No key saved');

/**
 * @param {import('../context.js').Ctx} ctx
 * @param {{ preset?: any, provider?: any, onSaved?: (result: { provider: any, test: any }) => void }} options `provider` edits an existing one
 * @returns {HTMLElement}
 */
export function providerForm(ctx, { preset, provider, onSaved }) {
  const isCustom = !provider && preset?.id === 'custom';
  const needsKey = preset ? preset.needsKey === true : provider?.options?.auth !== 'none';
  let saved = provider ?? null;

  const label = input({ value: provider?.label ?? (isCustom ? '' : preset?.label ?? ''), required: true });
  const url = input({ type: 'url', value: provider?.baseUrl ?? preset?.baseUrl ?? '', inputmode: 'url', spellcheck: 'false', required: true, placeholder: 'http://localhost:3001/v1' });
  const key = input({
    type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', name: 'forge-provider-key',
    'data-1p-ignore': true, 'data-lpignore': 'true',
  });
  const reveal = button('Show', { small: true, label: 'Show the key', onClick: () => setVisible(key.type === 'password') });
  /** @param {boolean} visible */
  function setVisible(visible) {
    key.type = visible ? 'text' : 'password';
    const text = reveal.querySelector('span');
    if (text) text.textContent = visible ? 'Hide' : 'Show';
    reveal.setAttribute('aria-label', visible ? 'Hide the key' : 'Show the key');
  }
  const keyState = h('p', { class: 'key-state' });
  const labelField = field('Name', label, { hint: 'How this provider is called in AutoForge.' });
  const urlField = field('Address (URL)', url, { hint: preset?.id === 'freellmapi' || provider?.kind === 'freellmapi' ? 'The usual address is already filled in. Change it only if your FreeLLMAPI runs elsewhere.' : undefined });
  const keyField = field('API key', key, { optional: !needsKey, after: reveal, hint: keyHint(preset) });
  const removeKey = checkbox('Remove the saved key', false);
  const perMinute = input({ inputmode: 'numeric', value: provider?.options?.limits?.rpm ?? preset?.options?.limits?.rpm ?? '' });
  const perDay = input({ inputmode: 'numeric', value: provider?.options?.limits?.rpd ?? '' });
  const minuteField = field('Requests per minute', perMinute, { optional: true });
  const dayField = field('Requests per day', perDay, { optional: true, hint: 'AutoForge stays below these limits, so that a free account is not blocked.' });
  const result = h('div', { class: 'test-result', 'aria-live': 'polite' });

  function showKeyState() {
    replace(keyState, saved ? keyText(saved) : '');
    keyState.hidden = !saved;
    removeKey.hidden = !saved?.hasKey;
    key.placeholder = saved?.hasKey ? 'Leave empty to keep the saved key' : '';
  }

  async function save() {
    const problem = check();
    if (problem) return;
    replace(result, h('p', { class: 'meta' }, 'Saving, then testing the connection and the models. This can take a minute or two…'));
    /** @type {any} */
    const body = { baseUrl: url.value.trim(), label: label.value.trim() };
    if (saved) body.id = saved.id;
    else if (isCustom) body.preset = 'custom';
    else body.preset = preset.id;
    if (isCustom && !saved) body.id = label.value.trim();
    if (key.value !== '') body.apiKey = key.value;
    else if (removeKey.input.checked) body.apiKey = '';
    const limits = { rpm: wholeNumber(perMinute.value), rpd: wholeNumber(perDay.value) };
    body.options = { limits: Object.fromEntries(Object.entries(limits).filter(([, v]) => v !== undefined)) };
    if (Object.keys(body.options.limits).length === 0) delete body.options;
    try {
      const answer = await ctx.api.post('/api/providers', body);
      saved = answer.provider;
      // Kept only when saving failed, so that nobody has to look the key up again.
      key.value = '';
      removeKey.input.checked = false;
      setVisible(false);
      showKeyState();
      showTest(result, answer.test);
      onSaved?.(answer);
    } catch (err) {
      replace(result);
      throw err;
    } finally {
      delete body.apiKey;
    }
  }

  function check() {
    const problems = [
      { f: labelField, c: label, m: label.value.trim() === '' ? 'Give the provider a name.' : '' },
      { f: urlField, c: url, m: /^https?:\/\/[^\s]+$/i.test(url.value.trim()) ? '' : 'Enter a web address that starts with http:// or https://.' },
      { f: keyField, c: key, m: needsKey && !saved?.hasKey && key.value.trim() === '' ? 'Paste the key first.' : '' },
      { f: minuteField, c: perMinute, m: numberProblem(perMinute.value) },
      { f: dayField, c: perDay, m: numberProblem(perDay.value) },
    ];
    for (const p of problems) p.f.setError(p.m);
    const first = problems.find((p) => p.m);
    if (first) {
      first.c.closest('details')?.setAttribute('open', '');
      first.c.focus();
    }
    return Boolean(first);
  }

  showKeyState();
  const form = h(
    'form',
    { class: 'stack provider-form', autocomplete: 'off', novalidate: true, on: { submit: (/** @type {Event} */ e) => e.preventDefault() } },
    preset?.note && !provider ? h('p', null, preset.note) : null,
  );
  const more = h('details', null, h('summary', null, 'More options'), h('div', { class: 'stack' }, isCustom || provider ? null : labelField, h('div', { class: 'columns' }, minuteField, dayField)));
  append(form, [
    isCustom || provider ? labelField : null,
    urlField,
    needsKey || provider || isCustom ? [keyField, keyState, removeKey] : h('p', { class: 'hint' }, 'No key is needed, because the models run on this computer.'),
    more,
    h('div', { class: 'actions' }, button('Save and test connection', { variant: 'primary', type: 'submit', onClick: save })),
    result,
  ]);
  return form;
}

/** @param {any} preset */
function keyHint(preset) {
  const link = typeof preset?.keyUrl === 'string' && preset.keyUrl ? preset.keyUrl : null;
  return [
    link ? [externalLink(link, preset.id === 'freellmapi' ? 'Open the FreeLLMAPI dashboard to copy your unified key' : 'Get a free key'), '. '] : null,
    'It is stored encrypted on this computer and is not shown again.',
  ];
}

/**
 * What a test has to say. A connection without any model that answers is not "It works".
 * @param {any} test @returns {{ tone: 'ok' | 'warn' | 'bad', title: string, text: string, models: Array<{ ok: boolean, text: string }>, advice: string }}
 */
export function describeTest(test) {
  const tried = Array.isArray(test.probe?.models) ? test.probe.models : [];
  const models = tried.map((/** @type {any} */ m) => ({ ok: m.state === 'answers', text: String(m.text) }));
  const text = String(test.detail ?? (test.ok ? 'Connected.' : 'The connection does not work.'));
  if (!test.ok) return { tone: 'bad', title: 'It does not work yet.', text, models, advice: 'Your entries were saved. Correct them if needed, then test again.' };
  const isAnswered = !test.probe || test.probe.answered === true;
  return {
    tone: isAnswered ? 'ok' : 'warn',
    title: isAnswered ? 'It works.' : 'The connection works, the models do not answer yet.',
    text, models, advice: isAnswered ? '' : String(test.probe.summary ?? ''),
  };
}

/** @param {HTMLElement} container @param {any} test */
export function showTest(container, test) {
  if (!test) return replace(container);
  const { tone, title, text, models, advice } = describeTest(test);
  return replace(container, notice(tone, h('p', null, h('strong', null, `${title} `), text),
    models.length > 0 ? h('ul', null, models.map((m) => h('li', null, m.text))) : null,
    advice ? h('p', null, advice) : null));
}

/** @param {string} text */
const wholeNumber = (text) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : undefined);
/** @param {string} text */
const numberProblem = (text) => (text.trim() === '' || (wholeNumber(text) ?? 0) > 0 ? '' : 'Enter a whole number above 0, or leave it empty.');
