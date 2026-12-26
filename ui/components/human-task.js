// @ts-check
/** A question to the person, answerable in place. Used by the inbox, the home page and the run page. */
import { path } from '../api.js';
import { append, h, uid } from '../dom.js';
import { renderMarkdown } from '../markdown.js';
import { href } from '../router.js';
import { schemaFields } from './schema-fields.js';
import { button, checkbox, field, textarea, time } from './ui.js';

const KINDS = /** @type {Record<string, string>} */ ({ approval: 'Approval', choice: 'Choice', input: 'Question' });
/** Stream topics after which the list of open questions may have changed. */
export const HUMAN_TOPICS = ['human.requested', 'human.answered', 'run.status'];

/**
 * @param {import('../context.js').Ctx} ctx
 * @param {any} task a HumanTask, with `runTitle` when it comes from the inbox
 * @param {{ showRun?: boolean, onAnswered?: () => void, compact?: boolean }} [options]
 * @returns {HTMLElement}
 */
export function humanTaskCard(ctx, task, options = {}) {
  const titleId = uid('task');
  const card = h('article', { class: 'card task', 'aria-labelledby': titleId });
  append(card, [
    h(
      'div',
      { class: 'task-head' },
      h('h3', { id: titleId }, task.title),
      h(
        'p',
        { class: 'meta' },
        KINDS[task.kind] ?? 'Question',
        ' · asked ',
        time(task.createdAt),
        options.showRun ? [' · ', h('a', { href: href(['runs', task.runId]) }, task.runTitle || 'Open the run')] : null,
      ),
    ),
    task.body ? h('div', options.compact ? { class: 'task-body clamp', tabindex: '0', role: 'group', 'aria-label': 'Details' } : { class: 'task-body' }, renderMarkdown(task.body, { headingOffset: 3 })) : null,
  ]);

  /** @param {any} answer @param {string} done */
  const send = async (answer, done) => {
    const result = await ctx.attempt(() => ctx.api.post(path`/api/human-tasks/${task.id}/answer`, { answer }));
    if (!result) {
      // Somebody may have answered it elsewhere; the list shows the current state either way.
      options.onAnswered?.();
      return;
    }
    ctx.toast(done);
    ctx.refreshStatus();
    options.onAnswered?.();
  };

  const step = /^step:(statements|after-failure)(:\w+)?$/.exec(task.stepKey ?? '');
  if (task.kind === 'approval' && step?.[1] === 'statements') append(card, [stepApproval(send, step[2] === undefined)]);
  else if (task.kind === 'approval') append(card, [approval(send)]);
  else if (task.kind === 'choice') append(card, [choice(task, send, step === null)]);
  else append(card, [questionForm(task, send)]);
  return card;
}

/** @param {(answer: any, done: string) => Promise<void>} send */
function approval(send) {
  const comment = textarea({ rows: 2 });
  /** @param {boolean} approved */
  const answer = (approved) => ({ approved, ...(comment.value.trim() ? { comment: comment.value.trim() } : {}) });
  return h(
    'div',
    { class: 'task-form' },
    field('Comment', comment, { optional: true, hint: 'If you reject, say what should change.' }),
    h(
      'div',
      { class: 'actions' },
      button('Approve', { variant: 'primary', icon: 'check', onClick: () => send(answer(true), 'Approved. Work continues.') }),
      button('Reject', { icon: 'close', onClick: () => send(answer(false), 'Rejected. Your answer was sent.') }),
    ),
  );
}

/**
 * "Add this to <project>?": yes, a correction, or stop. A correction is applied once, so the second time it is asked
 * there is no field that would be ignored.
 * @param {(answer: any, done: string) => Promise<void>} send @param {boolean} canCorrect
 */
function stepApproval(send, canCorrect) {
  const text = textarea({ rows: 3 });
  const correction = field('Correction', text, { optional: true, hint: 'Is something wrong or missing in the list? Write it here. You see the corrected list before anything is built.' });
  /** @param {string} message @returns {undefined} */
  const complain = (message) => {
    correction.setError(message);
    text.focus();
    return undefined;
  };
  const yes = () => (text.value.trim() ? complain('You wrote a correction. Send it, or empty this field to add the step as it is listed.')
    : send({ approved: true }, 'The step is being built.'));
  const correct = () => (text.value.trim() ? send({ approved: false, comment: text.value.trim() }, 'Your correction was sent. You will be asked again.')
    : complain('Write what should be different first.'));
  return h(
    'div',
    { class: 'task-form' },
    canCorrect ? correction : h('p', { class: 'hint' }, 'Your correction is included. If the list is still wrong, stop and describe the step again.'),
    h(
      'div',
      { class: 'actions' },
      button('Yes, add this', { variant: 'primary', icon: 'check', onClick: yes }),
      canCorrect ? button('Send the correction', { icon: 'edit', onClick: correct }) : null,
      button('Stop', { icon: 'close', onClick: () => send({ approved: false }, 'Stopped. Nothing was added.') }),
    ),
  );
}

/**
 * @param {any} task @param {(answer: any, done: string) => Promise<void>} send
 * @param {boolean} canComment false where nobody would read the comment
 */
function choice(task, send, canComment) {
  const name = uid('choice');
  const options = Array.isArray(task.options) ? task.options : [];
  const boxes = options.map((/** @type {any} */ o) => {
    const label = String(o?.label ?? o?.value);
    const value = String(o?.value ?? '');
    return checkbox(label, false, { type: 'radio', name, value, hint: value !== label && value.length > 40 ? value : undefined });
  });
  const error = h('p', { class: 'field-error', role: 'alert', hidden: true }, 'Choose one of the options first.');
  const comment = textarea({ rows: 2 });
  return h(
    'form',
    {
      class: 'task-form',
      novalidate: true,
      on: { submit: (/** @type {Event} */ event) => event.preventDefault() },
    },
    h('fieldset', null, h('legend', null, 'Your choice'), boxes),
    error,
    canComment ? field('Comment', comment, { optional: true }) : null,
    h('div', { class: 'actions' }, button('Send choice', {
      variant: 'primary',
      type: 'submit',
      onClick: () => {
        const index = boxes.findIndex((/** @type {any} */ b) => b.input.checked);
        error.hidden = index >= 0;
        if (index < 0) {
          boxes[0]?.input.focus();
          return undefined;
        }
        return send({ value: options[index].value, ...(comment.value.trim() ? { comment: comment.value.trim() } : {}) }, 'Your choice was sent. Work continues.');
      },
    })),
  );
}

/** @param {any} task @param {(answer: any, done: string) => Promise<void>} send */
function questionForm(task, send) {
  const fields = schemaFields(task.schema);
  return h(
    'form',
    { class: 'task-form', novalidate: true, on: { submit: (/** @type {Event} */ event) => event.preventDefault() } },
    fields.element,
    h('div', { class: 'actions' }, button('Send answer', {
      variant: 'primary',
      type: 'submit',
      onClick: () => {
        const { ok, value } = fields.read();
        return ok ? send(value, 'Your answer was sent. Work continues.') : undefined;
      },
    })),
  );
}
