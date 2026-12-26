// @ts-check
/**
 * What a project that is built in steps consists of, and how a person adds to it. Titles, statements, wishes, reasons
 * and quotes were written by models and people: they only ever become text nodes.
 */
import { h } from '../dom.js';
import { formatUntil, plural } from '../format.js';
import { href } from '../router.js';
import { featureState, isFinished } from '../status.js';
import { askDialog } from './dialog.js';
import { badge, button, field, section, textarea, time } from './ui.js';

/** The limit of POST /api/projects/:id/steps. */
export const MAX_WISH_CHARS = 2_000;
export const ONE_PIECE = 'Steps work on projects that were built in steps. This project was built in one piece, so nothing can be added to it this way.';

/**
 * `quote`: the wish that the page showed at this place. The server refuses when the list has changed since.
 * @typedef {{ wish: string } | { missing: true } | { unmet: number, quote: string }} StepRequest
 */

/** Ask before a wish of the request is taken off the list. @param {string} quote @returns {Promise<boolean>} */
export const askStrike = (quote) => askDialog({
  title: 'Take this wish off the list?', confirm: 'Not needed', cancel: 'Keep it',
  body: [h('blockquote', { class: 'request' }, quote), h('p', null, 'It no longer counts as missing. AutoForge then runs all checks of the project again, which can take some minutes, and brings its status up to date. Its code stays as it is.')],
});

/** @param {any[]} runs of the project, newest first @returns {any} the run that is working on it, or undefined */
export const liveRun = (runs) => runs.find((run) => !isFinished(run.status));

/** @param {any} suggestion @returns {string} its title and statements, as a person would have written the wish */
export function suggestionWish({ title, statements = [] }) {
  return [title, ...statements.map((/** @type {string} */ s) => `- ${s}`)].join('\n');
}

/**
 * What is happening with the project right now, and which question waits for the person. Only what is known is said: the
 * first question is announced until it was asked, and a run that stands still is not called working.
 * @param {any} run the one that is not finished
 * @param {{ scheduler?: any, questions?: any[], now?: number }} [about] `scheduler` of GET /api/status; `questions`: all
 *   that this run has asked, answered or not
 * @returns {string}
 */
export function workText(run, { scheduler, questions = [], now = Date.now() } = {}) {
  const { step, check, strike } = run.input ?? {};
  const [doing, work] = check ? ['AutoForge runs all checks of this project again.', 'The new check of this project']
    : strike ? ['AutoForge takes a wish off the list.', 'Taking a wish off the list']
      : step?.missing ? ['AutoForge builds what is missing.', 'The work on what is missing']
        : step ? ['AutoForge works on the step that you asked for.', 'The step that you asked for']
          : ['AutoForge is working on this project.', 'The work on this project'];
  if (run.cancelRequested) return `${work} is being cancelled.`;
  const open = questions.find((q) => q.status === 'pending');
  if (run.status === 'waiting_human') {
    const title = open?.title ?? run.waitReason;
    return `${work} waits for your answer. ${title ? `The question "${title}" is in the inbox.` : 'The question is in the inbox.'}`;
  }
  if (run.status === 'paused') return `${work} is paused. Open the run and press Resume to go on.`;
  const asks = !step ? ''
    : questions.length > 0 ? ' If it has another question, that appears in the inbox.'
      : step.missing ? ' If it has a question, the question appears in the inbox.'
        : ' It first shows you what it understood. That question appears in the inbox.';
  if (run.status === 'waiting_quota') {
    return `${work} waits for free model capacity. AutoForge asks again ${run.wakeAt > now ? `at about ${formatUntil(run.wakeAt, now)}` : 'by itself'}.${asks}`;
  }
  const hours = (/** @type {unknown} */ at) => (typeof at === 'number' && at > now ? ` (${formatUntil(at, now)})` : '');
  if (run.status === 'queued' || run.status === 'sleeping') {
    const closed = run.status === 'queued' ? scheduler?.withinWindow === false && !run.ignoreWindow : /production hours/.test(run.waitReason ?? '');
    const verb = run.startedAt ? 'goes on' : 'starts';
    if (closed) return `${work} ${verb} when the production hours begin${hours(run.status === 'queued' ? scheduler.nextWindowStart : run.wakeAt)}.${asks}`;
    if (run.status === 'queued') return `${work} waits for its turn and ${verb} by itself.${asks}`;
    return `${work} waits${run.wakeAt > now ? ` and goes on at ${formatUntil(run.wakeAt, now)}` : ' and goes on by itself'}.${asks}`;
  }
  return `${doing}${run.pauseRequested ? ' It pauses after the current step.' : ''}${asks}`;
}

/**
 * @param {any} growth `summary.growth`
 * @param {{ projectId: string, files: string[], busy: boolean, start: (request: StepRequest) => unknown,
 *   strike: (entry: { unmet: number, quote: string }) => unknown }} options
 *   `busy`: a run is working on the project, so nothing else can start; `strike`: the person does not need this wish any more
 * @returns {import('../dom.js').Child}
 */
export function growthSections(growth, { projectId, files, busy, start, strike }) {
  const { features = [], tried = [], suggestions = [], unmet = [], uncompared = [], notCompared } = growth;
  const open = features.some((/** @type {any} */ f) => f.state === 'missing' || f.state === 'skipped');
  /** @param {string} test */
  const testName = (test) => (files.includes(test)
    ? h('a', { href: href(['projects', projectId], { file: test }) }, h('code', null, test)) : h('code', null, test));

  /** @param {any} statement @param {boolean} kept */
  const statementItem = (statement, kept) => h('li', null, h('p', null, statement.text),
    kept ? h('p', { class: 'meta' }, statement.test ? ['Checked by ', testName(statement.test)] : 'No test stands for this',
      statement.alreadyTrue ? ' · was already true before this step' : null) : null);

  /** @param {any} feature */
  const featureItem = (feature) => {
    const kept = feature.state === 'kept';
    return h('li', { class: 'growth-item' },
      h('div', { class: 'card-head' }, h('h3', null, feature.title), badge(featureState(feature.state))),
      !kept && feature.why ? h('p', { class: 'growth-why' }, feature.why) : null,
      !kept && feature.attempts > 0 ? h('p', { class: 'meta' }, `Tried ${plural(feature.attempts, 'time')}`) : null,
      h('ol', { class: 'statements' }, (feature.statements ?? []).map((/** @type {any} */ s) => statementItem(s, kept))));
  };

  /** Only the newest names a folder: the next attempt that fails takes its place. @param {any} entry */
  const triedItem = (entry) => h('li', { class: 'growth-item' },
    h('h3', null, entry.title || 'A step without a title'),
    entry.wish ? h('blockquote', { class: 'request' }, entry.wish) : null,
    h('p', { class: 'growth-why' }, h('strong', null, 'Not kept, because: '), entry.why),
    (entry.statements ?? []).length > 0 ? h('ol', { class: 'statements' }, entry.statements.map((/** @type {string} */ s) => h('li', null, s))) : null,
    h('p', { class: 'meta' }, time(entry.at),
      entry.lastFailedDir ? [' · the attempt can be read in ', h('code', null, entry.lastFailedDir)] : null));

  /** @param {any} suggestion @param {number} i */
  const suggestionItem = (suggestion, i) => h('li', { class: 'growth-item' },
    h('h3', null, suggestion.title),
    suggestion.description ? h('p', null, suggestion.description) : null,
    h('ol', { class: 'statements' }, (suggestion.statements ?? []).map((/** @type {string} */ s) => h('li', null, s))),
    h('div', { class: 'actions' }, button('Add this', {
      icon: 'plus', small: true, key: `suggestion-${i}`, label: `Add this: ${suggestion.title}`, disabled: busy,
      onClick: () => start({ wish: suggestionWish(suggestion) }),
    })));

  /** Only a step that was started for it, or the person, takes a wish off this list. @param {any} entry @param {number} unmet */
  const unmetItem = ({ quote, why }, unmet) => h('li', { class: 'growth-item' },
    h('blockquote', { class: 'request' }, quote), why ? h('p', { class: 'growth-why' }, why) : null,
    h('div', { class: 'actions' },
      button('Build this', { icon: 'plus', small: true, key: `unmet-${unmet}`, label: `Build this: ${quote}`, disabled: busy, onClick: () => start({ unmet, quote }) }),
      button('Not needed', { icon: 'close', small: true, key: `strike-${unmet}`, label: `Not needed: ${quote}`, disabled: busy, onClick: () => strike({ unmet, quote }) })));

  return [
    section('Features', {
      actions: open ? button('Build what is missing', { icon: 'plus', key: 'missing', disabled: busy, onClick: () => start({ missing: true }) }) : null,
    }, features.length > 0 ? h('ol', { class: 'rows' }, features.map(featureItem)) : h('p', { class: 'hint' }, 'No features yet.'),
      notCompared ? h('p', { class: 'hint' }, `Nobody could compare these features with your request: ${notCompared}`) : null),
    unmet.length > 0 ? section('Wishes that were not built', { intro: 'These words of your request are not covered by any feature. Each stays here until it is built or you say that it is not needed. One that was cut or that you corrected stays also after its step was kept: only you can say whether the step covers it.' },
      h('ul', { class: 'rows' }, unmet.map(unmetItem))) : null,
    uncompared.length > 0 ? section('Could not be compared with your request', { intro: 'The reviewing model named these as missing, but the words are not in your request, so it may have invented them. Nothing depends on them. If one is a wish of yours, add it as a step.' },
      h('ul', { class: 'rows' }, uncompared.map((/** @type {string} */ quote) => h('li', { class: 'growth-item' }, h('blockquote', { class: 'request' }, quote))))) : null,
    suggestions.length > 0 ? section('Suggestions', { intro: 'Parts of a larger wish that were left for later. Each is one step.' },
      h('ul', { class: 'rows' }, suggestions.map(suggestionItem))) : null,
    tried.length > 0 ? section('Tried, not added', { intro: 'These steps did not pass every check. They changed nothing in the project.' },
      h('ul', { class: 'rows' }, tried.toReversed().map(triedItem))) : null,
  ];
}

/**
 * The field for a wish. It is made once and never drawn again, so that nothing typed gets lost when a run changes.
 * @param {(request: StepRequest) => Promise<any>} start resolves to undefined when nothing was started
 */
export function stepForm(start) {
  const wish = textarea({ rows: 3, maxlength: String(MAX_WISH_CHARS) });
  const control = field('What should be added?', wish, {
    hint: 'One thing that a person can do or see. AutoForge builds it in a copy and moves it into the project only when every check passes.',
  });
  const submit = async () => {
    const text = wish.value.trim();
    control.setError(text === '' ? 'Describe what should be added first.' : '');
    if (text === '') wish.focus();
    else if (await start({ wish: text })) wish.value = '';
  };
  const add = button('Add this step', { variant: 'primary', type: 'submit', onClick: submit });
  const reason = h('p', { class: 'hint', id: 'step-blocked', hidden: true }, 'A run is working on this project. The next step can be added when it is finished.');
  const form = h('form', { class: 'card stack', novalidate: true, on: { submit: (/** @type {Event} */ e) => e.preventDefault() } },
    control, reason, h('div', { class: 'actions' }, add));
  return {
    element: section('Add to this project', {}, form),
    /** @param {boolean} busy */
    setBusy(busy) {
      add.disabled = busy;
      reason.hidden = !busy;
      if (busy) add.setAttribute('aria-describedby', reason.id);
      else add.removeAttribute('aria-describedby');
    },
    /** Put a text that is too long for one step into the field, to be shortened. @param {string} text */
    shorten(text) {
      wish.value = text;
      control.setError(`This is longer than ${MAX_WISH_CHARS} characters. Shorten it, then add it.`);
      wish.focus();
    },
  };
}
