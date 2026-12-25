// @ts-check
/** What AutoForge learned from earlier software: proposals to decide about, all lessons, and trying out a request. */
import { ApiError, errorText, path, query } from '../api.js';
import { append, h, replace } from '../dom.js';
import { plural } from '../format.js';
import { href } from '../router.js';
import { askDialog } from '../components/dialog.js';
import { badge, button, emptyState, errorPanel, field, input, notice, pageHeader, section, select, skeleton, textarea, toggle } from '../components/ui.js';

const TAGS = [
  'admin', 'auth', 'capabilities', 'chat', 'cli', 'customer-data', 'deletion', 'dependencies', 'deployment', 'email',
  'exports', 'files', 'forms', 'http', 'messaging', 'model-output', 'model-routing', 'notifications', 'orders',
  'phone-numbers', 'privacy', 'rate-limits', 'scheduling', 'search', 'secrets', 'sessions', 'testing', 'ui', 'uploads', 'verification',
  'web-content', 'webhooks', 'whatsapp', 'workflows',
];
const KINDS = /** @type {Record<string, string>} */ ({
  web: 'Websites and web applications', cli: 'Command-line tools', capability: 'Tools for AutoForge itself', workflow: 'Workflows', any: 'Any software',
});
const SEVERITIES = /** @type {Record<string, { label: string, tone: import('../status.js').StatusLabel['tone'] }>} */ ({
  high: { label: 'High', tone: 'bad' }, medium: { label: 'Medium', tone: 'warn' }, low: { label: 'Low', tone: 'neutral' },
});
const STATUSES = /** @type {Record<string, import('../status.js').StatusLabel>} */ ({
  proposed: { label: 'Waiting for you', tone: 'warn' }, active: { label: 'In use', tone: 'ok' }, off: { label: 'Switched off', tone: 'neutral' },
});

/** Shown in the empty form. Id and title are left out on purpose, so that the example itself cannot be added. */
export const LESSON_TEMPLATE = `---
id:
title:
applies: [forms, email]
kinds: [web]
severity: medium
source: where you learned it
---
## Mistake
What went wrong, in two to four sentences with one example.

## Rule
- What to do so that it does not happen again.

## Counter-case
Which honest person a too strict rule would hurt, and what must keep working.

## Check
- Given the situation, when something happens, then this is the result.
`;

const SWITCHES = /** @type {const} */ ([
  ['enabled', 'Use lessons in builds', 'Every build gets the lessons that fit its request. They guide the models; they do not guarantee that a mistake is avoided.'],
  ['proposeAfterBuilds', 'Let builds propose lessons', 'After a build, a model may write down what went wrong. This takes a little of your model limits, and nothing is used until you approve it, unless you allow that below.'],
  ['autoApprove', 'Use proposed lessons without asking me', 'Lessons from builds are followed at once, although nobody has read them. A model may have copied wrong or harmful advice from a web page, so leave this off if you are unsure.'],
]);

/** A whole emoji, which may contain joiners, or a character that nobody sees; as in src/lessons/characters.js. */
const PICTURE = '\\p{Extended_Pictographic}(?:\\ufe0f|\\p{Emoji_Modifier})?';
const HIDDEN = new RegExp(`(${PICTURE}(?:\\u200d${PICTURE})*)|[\\p{Cc}\\p{Default_Ignorable_Code_Point}\\ufff9-\\ufffb]`, 'gu');

/**
 * A person approves what they read, so a character that cannot be seen is written out: `[U+200B]`. The server refuses
 * such lessons; this is for what was stored before and for names of builds.
 * @param {unknown} text @returns {string}
 */
export function visibleText(text) {
  return String(text ?? '').replace(HIDDEN, (char, emoji) => (emoji || /[\n\r\t]/.test(char) ? char
    : `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`));
}

/** @param {any} origin */
export function originText(origin) {
  if (origin?.type === 'builtin') return 'Comes with AutoForge';
  if (origin?.type === 'person') return 'Written by you';
  if (origin?.type === 'program') return 'Sent by a program';
  return `Proposed by the build "${visibleText(origin?.runTitle ?? origin?.projectName ?? origin?.runId ?? 'unknown')}"`;
}

/** @param {any} origin the build as a link, while it still exists */
function originNode(origin) {
  if (origin?.type !== 'build' || !origin.runId || origin.runTitle === null) return originText(origin);
  return ['Proposed by the build ', h('a', { href: href(['runs', origin.runId]) }, visibleText(origin.runTitle))];
}

/** @param {any} lesson @param {2 | 3} level of the headings */
function lessonText(lesson, level) {
  /** @param {string} title @param {any} content */
  const part = (title, content) => h('div', null, h(`h${level}`, null, title), Array.isArray(content) ? h('ul', null, content.map((text) => h('li', null, visibleText(text)))) : h('p', null, visibleText(content)));
  return h('div', { class: 'lesson-text' },
    part('What went wrong', lesson.mistake), part('What to do', lesson.rule),
    part('Who a too strict rule hurts', lesson.counterCase), part('How to check it', lesson.check));
}

/** @param {any} lesson */
const severityBadge = (lesson) => badge({ label: `${SEVERITIES[lesson.severity]?.label ?? lesson.severity} severity`, tone: SEVERITIES[lesson.severity]?.tone ?? 'neutral' });

/**
 * What a person can do with a lesson; used by the list and by the page of one lesson. The page may be older than what is
 * stored, so every action says what was shown, and the server refuses it when that is no longer true. Whether it worked
 * or not, the caller loads the page again.
 * @param {import('../context.js').Ctx} ctx
 */
function lessonActions(ctx) {
  /** @param {any} lesson */
  const shown = (lesson) => ({ shownHash: lesson.hash, shownStatus: lesson.status });
  /** Rejects when it failed. @param {any} lesson @param {'active' | 'off'} status */
  const setStatus = (lesson, status) => ctx.api.post(path`/api/lessons/${lesson.id}/status`, { status, ...shown(lesson) });
  return {
    setStatus,
    /** @param {any} lesson @returns {Promise<boolean>} */
    async approve(lesson) {
      const done = Boolean(await ctx.attempt(() => setStatus(lesson, 'active')));
      if (done) ctx.toast('Approved. Builds that it fits get this lesson from now on.');
      return done;
    },
    /** @param {any} lesson @returns {Promise<'done' | 'failed' | 'cancelled'>} */
    async remove(lesson) {
      const isProposal = lesson.status === 'proposed';
      const word = isProposal ? 'Discard' : 'Delete';
      let done = false;
      const sure = await askDialog({
        title: `${word} this lesson?`, confirm: word, danger: true,
        body: [h('p', null, visibleText(lesson.title)), h('p', null, isProposal ? 'It is deleted and not used. Only its title is kept, for the reports of builds.' : 'Its text is deleted, and that cannot be undone; you can also just switch it off. Only its title is kept, for the reports of builds that used it.')],
        // Closed in any case: when it failed, the question may be about something that is no longer there.
        onConfirm: async () => {
          done = Boolean(await ctx.attempt(() => ctx.api.del(path`/api/lessons/${lesson.id}` + query(shown(lesson)))));
          return true;
        },
      });
      if (done) ctx.toast(isProposal ? 'The proposal was discarded.' : 'The lesson was deleted.');
      return !sure ? 'cancelled' : done ? 'done' : 'failed';
    },
  };
}

/** @param {import('../context.js').Ctx} ctx */
export function lessonsView(ctx) {
  const actions = lessonActions(ctx);
  const noSubmit = { submit: (/** @type {Event} */ e) => e.preventDefault() };
  const proposals = h('div', { class: 'stack' });
  const damaged = h('div', { class: 'stack' });
  const list = h('div', { class: 'min-list' });
  const switches = h('div', { class: 'min-text' });

  // ── Filters ──
  const all = (/** @type {string} */ label) => ({ value: '', label });
  const search = input({ type: 'search', value: ctx.query.q ?? '', maxlength: '200' });
  const status = select([all('In use or off'), { value: 'active', label: 'In use' }, { value: 'off', label: 'Switched off' }], ctx.query.status ?? '');
  const tag = select([all('All topics'), ...TAGS.map((value) => ({ value, label: value }))], ctx.query.tag ?? '');
  const kind = select([all('All software'), ...Object.entries(KINDS).map(([value, label]) => ({ value, label }))], ctx.query.kind ?? '');
  const severity = select([all('Any severity'), ...Object.entries(SEVERITIES).map(([value, { label }]) => ({ value, label }))], ctx.query.severity ?? '');
  const filters = () => ({ q: search.value.trim(), status: status.value, tag: tag.value, kind: kind.value, severity: severity.value });
  const filter = () => {
    history.replaceState(null, '', href(['lessons'], filters()));
    live.refresh();
  };
  for (const control of [status, tag, kind, severity]) control.addEventListener('change', filter);
  let timer = 0;
  search.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(filter, 250);
  });
  ctx.onLeave(() => window.clearTimeout(timer));

  append(ctx.root, [
    pageHeader('Lessons', { intro: 'Short notes about mistakes that were made in earlier software. AutoForge gives the ones that fit to the models that plan, write and review your next build.' }),
    damaged,
    proposals,
    trySection(ctx, noSubmit),
    section('Settings', {}, switches),
    section('All lessons', {},
      h('form', { class: 'card lesson-filters', role: 'search', on: noSubmit },
        h('div', { class: 'wide' }, field('Search', search)), field('State', status), field('Topic', tag), field('For', kind), field('Severity', severity)),
      addForm(ctx, noSubmit, () => live.refresh()),
      list),
  ]);

  const live = ctx.live(list, {
    skeleton: skeleton(6),
    topics: ['run.status'],
    async load(signal) {
      const { severity: wanted, ...rest } = filters();
      const [waiting, found] = await Promise.all([
        ctx.api.get('/api/lessons?status=proposed', signal),
        ctx.api.get('/api/lessons' + query({ ...rest, status: rest.status || 'active,off' }), signal),
      ]);
      return {
        waiting: waiting.lessons, skipped: waiting.skipped, settings: waiting.settings,
        lessons: found.lessons.filter((/** @type {any} */ l) => wanted === '' || l.severity === wanted),
      };
    },
    render({ waiting, skipped, settings, lessons }) {
      replace(proposals, waiting.length === 0 ? null : section('Waiting for your decision', { intro: 'Builds or programs proposed these lessons. None of them is used until you approve it: read it first, because later builds will follow it.' },
        h('ul', { class: 'card-list' }, waiting.map((/** @type {any} */ l) => h('li', null, proposalCard(l))))));
      replace(damaged, skipped.length === 0 ? null : notice('warn', h('p', null, `${plural(skipped.length, 'lesson')} could not be read and ${skipped.length === 1 ? 'is' : 'are'} not used:`),
        h('ul', null, skipped.map((/** @type {any} */ s) => h('li', null, visibleText(s.message), ' ', s.id ? button('Delete it', { small: true, label: `Delete the damaged lesson ${s.id}`, onClick: () => removeDamaged(s.id) }) : null)))));
      replace(switches, settingSwitches(settings));
      if (lessons.length === 0) return emptyState('No lesson fits these filters', 'Choose other filters, or search for another word.');
      return [h('p', { class: 'meta' }, plural(lessons.length, 'lesson')), h('ul', { class: 'rows' }, lessons.map(lessonRow))];
    },
  });

  /** @param {string} id */
  async function removeDamaged(id) {
    await ctx.attempt(() => ctx.api.del(path`/api/lessons/${id}`));
    await live.refresh();
  }

  /** @param {any} lesson */
  function proposalCard(lesson) {
    const after = async (/** @type {Promise<unknown>} */ work) => {
      await work;
      await live.refresh();
    };
    return h('article', { class: 'card proposal' },
      h('div', { class: 'card-head' }, h('h3', null, h('a', { href: href(['lessons', lesson.id]) }, visibleText(lesson.title))), severityBadge(lesson)),
      h('p', { class: 'meta' }, originNode(lesson.origin), ` · ${lesson.applies.join(', ')}`),
      lessonText(lesson, 3),
      h('div', { class: 'actions' },
        button('Approve', { variant: 'primary', label: `Approve: ${lesson.title}`, key: `approve-${lesson.id}`, onClick: () => after(actions.approve(lesson)) }),
        button('Discard', { label: `Discard: ${lesson.title}`, key: `discard-${lesson.id}`, onClick: () => after(actions.remove(lesson)) })));
  }

  /** @param {any} lesson */
  function lessonRow(lesson) {
    return h('li', { class: 'row' },
      h('a', { class: 'row-main', href: href(['lessons', lesson.id]), dataset: { key: `open-${lesson.id}` } },
        h('span', { class: 'row-title' }, visibleText(lesson.title)),
        h('span', { class: 'meta' }, `${lesson.applies.join(', ')} · ${originText(lesson.origin)}`)),
      h('div', { class: 'row-actions' }, severityBadge(lesson),
        // Switched off before anybody accepted it: the text has to be read before it is used.
        lesson.status === 'off' && !lesson.accepted
          ? h('a', { href: href(['lessons', lesson.id]) }, 'Read and decide')
          : toggle(`Use the lesson: ${visibleText(lesson.title)}`, lesson.status === 'active', async (on) => {
            try {
              await actions.setStatus(lesson, on ? 'active' : 'off');
            } finally {
              await live.refresh();
            }
          }, `use-${lesson.id}`)));
  }

  /** @param {any} settings */
  function settingSwitches(settings) {
    return h('ul', { class: 'rows' }, SWITCHES.map(([key, label, text]) => h('li', { class: 'row' },
      h('div', { class: 'row-main' }, h('span', { class: 'row-title' }, label), h('span', { class: 'meta' }, text)),
      toggle(label, settings[key] === true, async (on) => {
        await ctx.api.put('/api/lessons/settings', { value: { [key]: on } });
        ctx.toast('Saved.');
        await live.refresh();
      }, `setting-${key}`))));
  }
}

/** Type a request, see the lessons. @param {import('../context.js').Ctx} ctx @param {any} on */
function trySection(ctx, on) {
  const text = textarea({ rows: 2, maxlength: '20000' });
  const textField = field('What would you like to have built?', text);
  const kind = select(Object.entries(KINDS).filter(([value]) => value !== 'any').map(([value, label]) => ({ value, label })), 'web');
  const results = h('div', { 'aria-live': 'polite' });
  /** Only the answer to the last question is shown. */
  let turn = 0;
  async function run() {
    const request = text.value.trim();
    textField.setError(request === '' ? 'Describe it in a sentence first.' : '');
    if (request === '') {
      text.focus();
      return;
    }
    const mine = ++turn;
    try {
      const { enabled, matches } = await ctx.api.post('/api/lessons/match', { text: request, kind: kind.value });
      if (mine !== turn || ctx.signal.aborted) return;
      replace(results,
        enabled ? null : notice('info', 'Lessons are switched off in the settings, so at the moment a build gets none of these.'),
        matches.length === 0
          ? emptyState('No lesson fits this request', 'A build of it would work without lessons.')
          : h('ol', { class: 'rows' }, matches.map((/** @type {any} */ m) => h('li', { class: 'row' }, h('div', { class: 'row-main' },
              h('a', { class: 'row-title', href: href(['lessons', m.id]) }, visibleText(m.title)),
              h('ul', { class: 'reasons' }, m.why.map((/** @type {string} */ reason) => h('li', null, reason))))))));
    } catch (err) {
      if (mine === turn && !ctx.signal.aborted) replace(results, errorPanel(err, run));
    }
  }
  return section('Try a request', { intro: 'See which lessons a build would get, and why. Nothing is built.' },
    h('form', { class: 'card stack', novalidate: true, on }, textField, field('Kind of software', kind),
      h('div', { class: 'actions' }, button('Show the lessons', { type: 'submit', onClick: run })), results));
}

/** @param {import('../context.js').Ctx} ctx @param {any} on @param {() => Promise<void>} onAdded */
function addForm(ctx, on, onAdded) {
  const text = textarea({ rows: 22, class: 'code', spellcheck: 'false', value: LESSON_TEMPLATE });
  const textField = field('The lesson', text, { hint: 'Fill in the id (lower-case words joined by hyphens), the title and the four parts. The topics after "applies" are those in the filter above; "kinds" is web, cli, capability, workflow or any.' });
  const problems = h('div', { role: 'alert' });
  async function add() {
    replace(problems);
    textField.setError('');
    try {
      const { lesson } = await ctx.api.post('/api/lessons', { markdown: text.value });
      text.value = LESSON_TEMPLATE;
      ctx.toast(`"${lesson.title}" was added. Builds that it fits get it from now on.`);
      await onAdded();
    } catch (err) {
      const found = err instanceof ApiError ? err.problems : [];
      text.setAttribute('aria-invalid', 'true');
      replace(problems, notice('bad', h('p', null, found.length > 0 ? 'The lesson was not added. Please correct:' : errorText(err)),
        found.length > 0 ? h('ul', null, found.map((p) => h('li', null, `${p.path} ${p.message}`))) : null));
      text.focus();
    }
  }
  return h('details', { class: 'card add-source' }, h('summary', null, 'Add a lesson'),
    h('form', { class: 'stack', novalidate: true, on }, textField, problems, h('div', { class: 'actions' }, button('Add the lesson', { variant: 'primary', type: 'submit', onClick: add }))));
}

/** One lesson in full. @param {import('../context.js').Ctx} ctx */
export function lessonView(ctx) {
  const actions = lessonActions(ctx);
  const body = h('div', { class: 'stack-large' });
  append(ctx.root, [body]);
  /** A lesson that somebody deleted in the meantime has no page any more. */
  async function reload() {
    try {
      await ctx.api.get(path`/api/lessons/${ctx.params.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return ctx.navigate('#/lessons');
    }
    return live.refresh();
  }
  const live = ctx.live(body, {
    skeleton: skeleton(6, 'text'),
    load: (signal) => ctx.api.get(path`/api/lessons/${ctx.params.id}`, signal),
    render({ lesson }) {
      ctx.setTitle(visibleText(lesson.title));
      const isStored = lesson.origin.type !== 'builtin';
      const isProposal = lesson.status === 'proposed';
      const leave = async () => {
        const result = await actions.remove(lesson);
        if (result === 'done') ctx.navigate('#/lessons');
        else if (result === 'failed') await reload();
      };
      return [
        pageHeader(visibleText(lesson.title), { back: { href: '#/lessons', text: 'Lessons' }, badge: badge(STATUSES[lesson.status] ?? STATUSES.off) }),
        isProposal ? notice('warn', h('p', null, 'This lesson is a proposal. It is not used until you approve it: read it first, because later builds will follow it.')) : null,
        h('article', { class: 'card stack' },
          h('p', { class: 'card-badges' }, severityBadge(lesson), lesson.applies.map((/** @type {string} */ t) => h('span', { class: 'chip' }, t))),
          lessonText(lesson, 2),
          h('p', { class: 'meta' }, originNode(lesson.origin), ` · For: ${lesson.kinds.map((/** @type {string} */ k) => KINDS[k] ?? k).join(', ')} · Learned from: ${visibleText(lesson.source)}`)),
        h('div', { class: 'actions' },
          isProposal ? button('Approve', { variant: 'primary', onClick: async () => { await actions.approve(lesson); await reload(); } }) : null,
          isProposal ? null : button(lesson.status === 'active' ? 'Switch off' : 'Switch on', { key: 'power', onClick: async () => {
            await ctx.attempt(() => actions.setStatus(lesson, lesson.status === 'active' ? 'off' : 'active'));
            await reload();
          } }),
          isStored ? button(isProposal ? 'Discard' : 'Delete', { variant: 'quiet', icon: 'trash', onClick: leave }) : null),
        h('details', { class: 'card' }, h('summary', null, 'The file (Markdown)'), h('pre', { class: 'code-block', tabindex: '0' }, h('code', null, visibleText(lesson.markdown)))),
      ];
    },
  });
}
