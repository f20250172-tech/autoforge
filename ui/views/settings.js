// @ts-check
import { append, h } from '../dom.js';
import { button, checkbox, field, input, notice, pageHeader, section, select, skeleton, textarea } from '../components/ui.js';
import { hoursEditor } from '../components/hours-editor.js';
import { providersSection } from './settings-providers.js';

const SECTIONS = [
  { id: 'providers', label: 'Models', draw: providersSection },
  { id: 'hours', label: 'Production hours', draw: hoursSection },
  { id: 'builder', label: 'Building', draw: builderSection },
  { id: 'safety', label: 'Safety', draw: safetySection },
  { id: 'research', label: 'Research', draw: researchSection },
];

/** @param {import('../context.js').Ctx} ctx */
export function settingsView(ctx) {
  const current = SECTIONS.find((s) => s.id === ctx.params.section) ?? SECTIONS[0];
  const body = h('div', { class: 'stack-large' });
  append(ctx.root, [
    pageHeader('Settings'),
    h('nav', { class: 'tabs', 'aria-label': 'Settings' }, SECTIONS.map((s) => h('a', { href: `#/settings/${s.id}`, 'aria-current': s.id === current.id ? 'page' : undefined }, s.label))),
    body,
  ]);
  current.draw(ctx, body);
}

/**
 * A settings form for one key: loads it, and saves the complete value.
 * @param {import('../context.js').Ctx} ctx @param {HTMLElement} body @param {string} key
 * @param {(value: any, defaults: any) => { title: string, intro?: string, content: import('../dom.js').Child, read: () => any }} build
 *   `read` returns the new value, or null after it showed what is wrong
 */
function settingForm(ctx, body, key, build) {
  ctx.live(body, {
    skeleton: skeleton(5, 'text'),
    load: (signal) => ctx.api.get('/api/settings', signal),
    render({ settings, defaults }) {
      const form = build(settings[key], defaults[key]);
      const save = async () => {
        const value = form.read();
        if (value === null) return;
        // The server merges over the defaults, so everything this page does not show is sent along.
        await ctx.api.put(`/api/settings/${key}`, { value: { ...settings[key], ...value } });
        settings[key] = { ...settings[key], ...value };
        ctx.toast('Saved.');
        ctx.refreshStatus();
      };
      return section(form.title, { intro: form.intro }, h('form', { class: 'card stack', novalidate: true, on: { submit: (/** @type {Event} */ e) => e.preventDefault() } }, form.content,
        h('div', { class: 'actions' }, button('Save', { variant: 'primary', type: 'submit', onClick: save }))));
    },
  });
}

/** @param {any} value @param {number} min @param {number} max @param {string} label @param {string} hint */
function numberField(value, min, max, label, hint) {
  const control = input({ inputmode: 'numeric', value: String(value), class: 'short' });
  const node = field(label, control, { hint });
  return {
    node,
    /** @returns {number | null} */
    read() {
      const text = control.value.trim();
      const n = /^\d+$/.test(text) ? Number(text) : NaN;
      const ok = n >= min && n <= max;
      node.setError(ok ? '' : `Enter a whole number from ${min} to ${max}.`);
      if (!ok) control.focus();
      return ok ? n : null;
    },
  };
}

/** @param {import('../context.js').Ctx} ctx @param {HTMLElement} body */
function hoursSection(ctx, body) {
  settingForm(ctx, body, 'production', (value) => {
    const editor = hoursEditor(value);
    const parallel = numberField(value.concurrency, 1, 8, 'Runs at the same time', '1 is best for free limits and ordinary computers.');
    return {
      title: 'Production hours',
      intro: 'When AutoForge may start work by itself. Runs that you start "right away" ignore the hours.',
      content: [editor.element, parallel.node],
      read() {
        const concurrency = parallel.read();
        const hours = concurrency === null ? null : editor.read();
        return hours && { ...hours, concurrency };
      },
    };
  });
}

/** @param {import('../context.js').Ctx} ctx @param {HTMLElement} body */
function builderSection(ctx, body) {
  settingForm(ctx, body, 'builder.defaults', (value) => {
    const gates = [['spec', 'Before planning'], ['plan', 'Before coding'], ['release', 'Before a project is marked as finished']].map(([id, label]) => ({ id, node: checkbox(label, value.gates?.[id] === true) }));
    const repair = numberField(value.maxRepairRounds, 0, 30, 'Repair rounds', 'How often AutoForge tries to fix failing checks before it gives up.');
    const review = numberField(value.maxReviewRounds, 0, 10, 'Review rounds', 'How often a model reviews the finished code. Every round uses some of your model limits.');
    const files = numberField(value.maxFiles, 1, 500, 'Most files per project', 'Larger projects take longer and fail more often with free models.');
    const research = select([{ value: 'auto', label: 'Only when something is unclear' }, { value: 'on', label: 'Always' }, { value: 'off', label: 'Never' }], value.research);
    return {
      title: 'Building', intro: 'Used for every new build, unless you choose something else when you start it.',
      content: [h('fieldset', { class: 'plain' }, h('legend', null, 'Ask me before going on'), gates.map((g) => g.node)), h('div', { class: 'columns' }, repair.node, review.node, files.node), field('Research before building', research)],
      read() {
        const [maxRepairRounds, maxReviewRounds, maxFiles] = [repair.read(), review.read(), files.read()];
        if (maxRepairRounds === null || maxReviewRounds === null || maxFiles === null) return null;
        return { gates: Object.fromEntries(gates.map((g) => [g.id, g.node.input.checked])), maxRepairRounds, maxReviewRounds, maxFiles, research: research.value };
      },
    };
  });
}

/** @param {string} text @returns {string[]} */
const linesOf = (text) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];

/** @param {import('../context.js').Ctx} ctx @param {HTMLElement} body */
function safetySection(ctx, body) {
  settingForm(ctx, body, 'safety', (value, defaults) => {
    const commands = textarea({ rows: 9, class: 'code', spellcheck: 'false', value: value.allowedCommands.join('\n') });
    const commandsField = field('Programs that may be started', commands, { hint: 'One per line. Everything else is refused.' });
    const denied = textarea({ rows: 3, class: 'code', spellcheck: 'false', value: value.deniedPatterns.join('\n') });
    const deniedField = field('Extra patterns to refuse', denied, { optional: true, hint: 'One regular expression per line. Dangerous commands are always refused, with or without this list.' });
    const install = checkbox('Allow package installs from the internet', value.allowNetworkInstall, { hint: 'For example "npm install". Without it, projects can only use what is already on this computer.' });
    const minutes = numberField(Math.round(value.commandTimeoutMs / 60_000), 1, 240, 'Minutes until a command is stopped', 'Protects against programs that never end.');
    return {
      title: 'Safety', intro: 'What the software that AutoForge writes may do on this computer while it is built and tested.',
      content: [
        notice('warn', 'Projects run with your own user rights. Only build things you would also be willing to run if somebody else had written them.'),
        commandsField, button('Fill in the standard list', { small: true, onClick: () => { commands.value = defaults.allowedCommands.join('\n'); } }),
        install, minutes.node, deniedField,
      ],
      read() {
        const allowedCommands = linesOf(commands.value);
        const wrong = allowedCommands.find((c) => /[\s/\\]/.test(c));
        commandsField.setError(allowedCommands.length === 0 ? 'Keep at least one program, for example node.' : wrong ? `"${wrong}" is not a program name. Write only the name, without a folder or options.` : '');
        if (allowedCommands.length === 0 || wrong) {
          commands.focus();
          return null;
        }
        const deniedPatterns = linesOf(denied.value);
        const broken = deniedPatterns.find((p) => !isPattern(p));
        deniedField.setError(broken ? `"${broken}" is not a valid regular expression.` : '');
        if (broken) denied.focus();
        const time = minutes.read();
        return broken || time === null ? null : { allowedCommands, deniedPatterns, allowNetworkInstall: install.input.checked, commandTimeoutMs: time * 60_000 };
      },
    };
  });
}

/** @param {string} source */
function isPattern(source) {
  try {
    return new RegExp(source) instanceof RegExp;
  } catch {
    return false;
  }
}

/** Brave and Tavily work too, with a key stored on the command line; they are shown only when already chosen. */
const ENGINES = [
  { id: 'freellmapi', label: 'FreeLLMAPI', hint: 'Uses the search of your FreeLLMAPI server.' },
  { id: 'duckduckgo', label: 'DuckDuckGo', hint: 'Needs no account.' },
  { id: 'searxng', label: 'SearXNG', hint: 'Your own search server. Fill in its address below.' },
];

/** @param {import('../context.js').Ctx} ctx @param {HTMLElement} body */
function researchSection(ctx, body) {
  settingForm(ctx, body, 'research', (value) => {
    const web = checkbox('Search the web', value.webEnabled, { hint: 'Without it, research only uses what is already in the research base.' });
    const chosen = Array.isArray(value.engines) ? value.engines : [];
    const known = [...ENGINES].sort((a, b) => rank(chosen, a.id) - rank(chosen, b.id));
    const others = chosen.filter((/** @type {string} */ id) => !ENGINES.some((e) => e.id === id)).map((/** @type {string} */ id) => ({ id, label: id, hint: '' }));
    const engines = [...known, ...others].map((e) => ({ id: e.id, node: checkbox(e.label, chosen.includes(e.id), { hint: e.hint || undefined }) }));
    const searxng = input({ type: 'url', value: value.searxngUrl ?? '', placeholder: 'http://localhost:8080' });
    const searxngField = field('Address of your SearXNG server', searxng, { optional: true });
    const pages = numberField(value.maxPagesPerQuestion, 1, 30, 'Pages to read per question', 'More pages give better answers and take longer. This is for quick and standard answers. How many pages a deep research reads depends on the size you choose for it.');
    const local = checkbox('Allow pages from this computer and the local network', value.allowLocal, { hint: 'Leave this off unless you need it. Web pages could otherwise lead AutoForge to devices in your network.' });
    return {
      title: 'Research', intro: 'How AutoForge finds information.',
      content: [web, h('fieldset', { class: 'plain' }, h('legend', null, 'Search engines'), h('p', { class: 'hint' }, 'They are tried from top to bottom until one answers.'), engines.map((e) => e.node)), searxngField, pages.node, local],
      read() {
        const list = engines.filter((e) => e.node.input.checked).map((e) => e.id);
        const url = searxng.value.trim();
        const problem = url !== '' && !/^https?:\/\/[^\s]+$/i.test(url) ? 'Enter an address that starts with http:// or https://.' : list.includes('searxng') && url === '' ? 'SearXNG is switched on, so its address is needed.' : '';
        searxngField.setError(problem);
        if (problem) searxng.focus();
        const maxPagesPerQuestion = pages.read();
        if (problem || maxPagesPerQuestion === null) return null;
        return { webEnabled: web.input.checked, engines: list, searxngUrl: url || null, maxPagesPerQuestion, allowLocal: local.input.checked };
      },
    };
  });
}

/** @param {string[]} chosen @param {string} id position in the chosen order; the rest keeps its order after them */
function rank(chosen, id) {
  const at = chosen.indexOf(id);
  return at < 0 ? 100 + ENGINES.findIndex((e) => e.id === id) : at;
}
