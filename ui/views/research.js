// @ts-check
/** The research base: search it, add to it, and have questions researched. */
import { path, query } from '../api.js';
import { append, h, replace } from '../dom.js';
import { formatBytes, highlightParts, plural } from '../format.js';
import { safeHref } from '../markdown.js';
import { href } from '../router.js';
import { answerView } from '../components/citations.js';
import { askDialog } from '../components/dialog.js';
import { researchHref, researchRun } from '../components/research-run.js';
import { researchTools } from '../components/research-tools.js';
import { runRow } from '../components/run-row.js';
import { button, emptyState, errorPanel, externalLink, field, input, notice, pageHeader, section, select, skeleton, textarea, time } from '../components/ui.js';

/** Sources on one page of the list. */
export const SOURCES_PAGE = 100;

/** @param {number} total @returns {number} how many sources stand before the last page */
export const lastPageStart = (total) => Math.max(0, Math.ceil(total / SOURCES_PAGE) - 1) * SOURCES_PAGE;

const WORKING = ['queued', 'running', 'waiting_human', 'waiting_quota', 'sleeping', 'paused'];
const DEPTHS = [
  { value: 'quick', label: 'Quick: a short look' },
  { value: 'standard', label: 'Normal: a few pages' },
  { value: 'deep', label: 'Deep: every statement checked' },
];
const SIZES = [
  { value: 'small', label: 'Small: at most 15' },
  { value: 'medium', label: 'Medium: at most 40' },
  { value: 'large', label: 'Large: at most 100' },
];

/** The page with everything, or with `?run=` one research. @param {import('../context.js').Ctx} ctx */
export function researchView(ctx) {
  if (ctx.query.run) return researchRun(ctx, ctx.query.run);
  const results = h('div', { 'aria-live': 'polite' });
  const notes = h('div', { class: 'min-list' });
  const tools = h('div', { class: 'min-list' });
  const sources = h('div', { class: 'min-list' });
  const working = h('div', null);
  const noSubmit = { submit: (/** @type {Event} */ e) => e.preventDefault() };

  // ── Search ──
  const search = input({ type: 'search', value: ctx.query.q ?? '' });
  const searchField = field('Search what is already known', search, { after: button('Search', { type: 'submit', onClick: () => runSearch() }) });
  /** Only the answer to the last question is shown. */
  let turn = 0;
  async function runSearch() {
    const q = search.value.trim();
    history.replaceState(null, '', href(['research'], { q }));
    const mine = ++turn;
    if (q === '') {
      replace(results);
      return;
    }
    replace(results, skeleton(3));
    try {
      const { hits } = await ctx.api.get('/api/research/search' + query({ q, limit: 20 }), ctx.signal);
      if (mine !== turn) return;
      replace(results, hits.length === 0
        ? emptyState('Nothing found', 'Try other words, or let AutoForge research the question below.')
        : [h('p', { class: 'meta' }, plural(hits.length, 'passage')), h('ul', { class: 'hits' }, hits.map((/** @type {any} */ hit) => hitItem(hit, q)))]);
    } catch (err) {
      if (mine === turn && !ctx.signal.aborted) replace(results, errorPanel(err, runSearch));
    }
  }

  // ── Ask ──
  const question = textarea({ rows: 3, maxlength: '2000' });
  const questionField = field('Ask a research question', question, { hint: 'AutoForge searches the web and the research base, and writes an answer with sources.' });
  const size = select(SIZES, 'medium');
  const sizeField = field('How many questions to the language model?', size, {
    hint: 'Many free models answer only about 20 questions a day. '
      + 'A large research can then take several days: it waits and goes on by itself.',
  });
  const showSize = () => { sizeField.hidden = depth.value !== 'deep'; };
  const depth = select(DEPTHS, 'standard', { on: { change: showSize } });
  showSize();
  // Without it the question would be taken and then fail.
  const noModel = h('div', { hidden: true }, notice('warn', h('p', null, 'No language model is set up yet, and a research needs one. ',
    h('a', { href: '#/setup' }, 'Set one up'), '.')));
  ctx.watchStatus((status) => { noModel.hidden = status?.llm?.configured !== false; });
  const ask = async () => {
    const text = question.value.trim();
    questionField.setError(text === '' ? 'Write the question first.' : '');
    if (text === '') {
      question.focus();
      return;
    }
    const isDeep = depth.value === 'deep';
    const body = { question: text, depth: depth.value, ...(isDeep ? { size: size.value } : {}) };
    const answer = await ctx.attempt(() => ctx.api.post('/api/research/ask', body));
    if (!answer) return;
    ctx.toast('The research was added.');
    ctx.navigate(isDeep ? researchHref(answer.run.id) : href(['runs', answer.run.id]));
  };

  // ── Add ──
  const url = input({ type: 'url', inputmode: 'url', placeholder: 'https://' });
  const urlField = field('Address of the web page', url);
  const title = input({ maxlength: '200' });
  const titleField = field('Title', title);
  const text = textarea({ rows: 5 });
  const textField = field('Text', text);
  /** @param {any} body @param {() => void} clear */
  const add = (body, clear) => ctx.attempt(async () => {
    const { source } = await ctx.api.post('/api/research/sources', body);
    clear();
    ctx.toast(`"${source.title}" was added to the research base.`);
    await sourcesLive.refresh();
  });
  const addUrl = async () => {
    const value = url.value.trim();
    const ok = safeHref(value) !== null;
    urlField.setError(ok ? '' : 'Enter a web address that starts with http:// or https://.');
    if (!ok) url.focus();
    else await add({ url: value }, () => { url.value = ''; });
  };
  const addText = async () => {
    titleField.setError(title.value.trim() ? '' : 'Give the note a title.');
    textField.setError(text.value.trim() ? '' : 'Write or paste the text.');
    const missing = [title, text].find((c) => !c.value.trim());
    if (missing) missing.focus();
    else await add({ title: title.value.trim(), text: text.value }, () => { title.value = ''; text.value = ''; });
  };

  append(ctx.root, [
    pageHeader('Research', { intro: 'Knowledge that AutoForge collected or that you gave it. Builds use it when it fits.' }),
    h('form', { class: 'card stack', role: 'search', on: noSubmit }, searchField, results),
    h('form', { class: 'card stack', novalidate: true, on: noSubmit }, noModel, questionField, field('How thorough?', depth), sizeField, h('div', { class: 'actions' }, button('Start research', { variant: 'primary', type: 'submit', onClick: ask }))),
    working,
    section('Answers', {}, notes),
    section('Where a deep research searches', {
      intro: 'A source that fails several times rests for a while. A research then goes on without it and says so in its report.',
    }, tools),
    section('Your research base', { intro: 'Pages that AutoForge has read for you, and what you add yourself.' },
      h('details', { class: 'card add-source' }, h('summary', null, 'Add a web page or a note'),
        h('div', { class: 'two-columns' },
          h('form', { class: 'stack', novalidate: true, on: noSubmit }, urlField, h('div', { class: 'actions' }, button('Add the page', { type: 'submit', onClick: addUrl }))),
          h('form', { class: 'stack', novalidate: true, on: noSubmit }, titleField, textField, h('div', { class: 'actions' }, button('Add the note', { type: 'submit', onClick: addText }))))),
      sources),
  ]);
  if (search.value) runSearch();

  ctx.live(working, {
    topics: ['run.status', 'run.progress'],
    load: (signal) => ctx.api.get('/api/runs' + query({ kind: 'research', status: WORKING.join(','), limit: 20 }), signal),
    render: ({ runs }) => (runs.length === 0 ? null
      : section('Being worked on', {}, h('ul', { class: 'rows' }, runs.map(researchRow)))),
  });
  researchTools(ctx, tools);

  ctx.live(notes, {
    skeleton: skeleton(2),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/research/notes', signal),
    render: ({ notes: list }) => list.length === 0
      ? emptyState('No answers yet', 'Ask a question above. The answers are kept here with their sources.')
      : h('ul', { class: 'card-list' }, list.map((/** @type {any} */ n) => h('li', null, h('details', { class: 'card note', dataset: { key: n.id } },
          h('summary', null, h('span', { class: 'note-title' }, n.question || n.topic), h('span', { class: 'meta' }, time(n.createdAt))),
          answerView(n, n.id),
          n.runId ? h('p', { class: 'meta' }, h('a', { href: href(['runs', n.runId]) }, 'Open the run that wrote this')) : null)))),
  });

  let offset = 0;
  const sourcesLive = ctx.live(sources, {
    skeleton: skeleton(3),
    topics: ['run.status'],
    async load(signal) {
      const page = () => ctx.api.get('/api/research/sources' + query({ limit: SOURCES_PAGE, offset }), signal);
      const found = await page();
      if (found.sources.length > 0 || offset === 0) return { ...found, offset };
      // The last source of the last page was removed.
      offset = lastPageStart(found.stats.sources);
      return { ...await page(), offset };
    },
    render: ({ sources: list, stats, offset: from }) => [
      list.length === 0 ? emptyState('No sources yet', 'Pages that AutoForge reads for you are kept here, and you can add your own.') : null,
      stats.sources > list.length ? h('p', { class: 'meta', role: 'status' }, `Sources ${from + 1} to ${from + list.length} of ${stats.sources}, the newest first.`) : null,
      list.length > 0 ? h('ul', { class: 'rows' }, list.map(sourceRow)) : null,
      stats.sources > SOURCES_PAGE ? h('div', { class: 'actions centered' },
        from > 0 ? button('Newer sources', { key: 'newer', onClick: () => turnTo(from - SOURCES_PAGE) }) : null,
        from + list.length < stats.sources ? button('Older sources', { key: 'older', onClick: () => turnTo(from + SOURCES_PAGE) }) : null) : null,
      stats.lessons > 0 ? h('p', { class: 'meta' }, `${plural(stats.lessons, 'lesson')} ${stats.lessons === 1 ? 'is' : 'are'} also searchable: see `, h('a', { href: '#/lessons' }, 'Lessons'), '.') : null,
    ],
  });

  /** @param {number} next */
  async function turnTo(next) {
    offset = Math.max(0, next);
    await sourcesLive.refresh();
    sources.scrollIntoView({ block: 'start' });
  }

  /** @param {any} s */
  function sourceRow(s) {
    const link = safeHref(s.uri);
    return h('li', { class: 'row' },
      h('div', { class: 'row-main' }, h('span', { class: 'row-title' }, link ? externalLink(link, s.title) : s.title), h('span', { class: 'meta' }, s.collection, ' · ', formatBytes(s.bytes), ' · ', time(s.createdAt))),
      button('Remove', { small: true, variant: 'quiet', icon: 'trash', iconOnly: true, label: `Remove ${s.title}`, key: `remove-${s.id}`, onClick: () => remove(s) }));
  }

  /** @param {any} s */
  async function remove(s) {
    const sure = await askDialog({
      title: 'Remove this source?', confirm: 'Remove', danger: true, body: h('p', null, `"${s.title}" is no longer used for answers and builds.`),
      onConfirm: async () => Boolean(await ctx.attempt(() => ctx.api.del(path`/api/research/sources/${s.id}`))),
    });
    if (sure) await sourcesLive.refresh();
  }
}

/** @param {any} run */
function researchRow(run) {
  const row = runRow(run);
  // The page of the run knows nothing about pages and points.
  if (run.input?.depth === 'deep') row.querySelector('a').setAttribute('href', researchHref(run.id));
  return row;
}

/** @param {any} hit @param {string} q */
function hitItem(hit, q) {
  const url = safeHref(hit.uri);
  return h('li', null,
    h('p', { class: 'hit-title' }, url ? externalLink(url, hit.title) : hit.title),
    h('p', { class: 'snippet' }, highlightParts(hit.snippet, q).map((p) => (p.match ? h('mark', null, p.text) : p.text))),
    hit.text ? h('details', null, h('summary', null, 'Show the whole passage'), h('p', { class: 'passage' }, hit.text)) : null);
}
