// @ts-check
import { append, h, replace, syncList } from '../dom.js';
import { HUMAN_TOPICS, humanTaskCard } from '../components/human-task.js';
import { emptyState, linkButton, pageHeader, skeleton } from '../components/ui.js';

/** @param {import('../context.js').Ctx} ctx */
export function inboxView(ctx) {
  const list = h('div', { class: 'stack' });
  const empty = h('div');
  append(ctx.root, [pageHeader('Inbox', { intro: 'Questions from AutoForge. The work behind each of them waits until you answer.' }), list, empty]);
  const live = ctx.live(list, {
    skeleton: skeleton(2, 'card'),
    topics: HUMAN_TOPICS,
    load: (signal) => ctx.api.get('/api/human-tasks?status=pending', signal),
    update({ tasks }) {
      const hadFocus = list.contains(document.activeElement);
      // A question that is still open keeps its card, and with it everything already typed.
      syncList(list, tasks.toSorted((/** @type {any} */ a, /** @type {any} */ b) => a.createdAt - b.createdAt), {
        key: (t) => t.id,
        signature: (t) => t.status,
        render: (t) => humanTaskCard(ctx, t, { showRun: true, onAnswered: () => live.refresh() }),
      });
      replace(empty, tasks.length === 0
        ? emptyState('Nothing is waiting for you', 'When a build or a workflow needs a decision, it appears here.', linkButton('#/', 'Go to Home'))
        : null);
      if (hadFocus && !list.contains(document.activeElement)) /** @type {HTMLElement | null} */ (list.querySelector('textarea, input, button') ?? ctx.root.querySelector('h1'))?.focus();
    },
  });
}
