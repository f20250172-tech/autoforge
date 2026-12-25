// @ts-check
/** Knowledge base: questions and answers the assistant uses. */
import { api, get, post, withQuery } from '../api.js';
import { debounce, fill, h, icon } from '../dom.js';
import { plural } from '../format.js';
import { button, confirmDialog, dialog, empty, field, form, pill, report, toast } from '../ui.js';

const PAGE = 100;

/** @param {any | null} article null = a new one @param {() => Promise<void>} onSaved */
function editor(article, onSaved) {
  const fields = {
    question: field('Question', {
      value: article?.question, maxlength: 300, required: true, hint: 'As a customer would ask it.',
    }),
    answer: field('Answer', { type: 'textarea', rows: 6, value: article?.answer, maxlength: 4000, required: true }),
    tags: field('Other words people use (optional)', {
      value: article?.tags, maxlength: 300, hint: 'Separated by commas, for example: shipping, delivery, courier',
    }),
  };
  dialog(article ? 'Edit entry' : 'New entry', (close) => form(fields, {
    submit: 'Save',
    extra: button('Cancel', { onClick: close }),
    async onSubmit() {
      const body = Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, item.value()]));
      if (article) await api('PATCH', `kb/${article.id}`, { body });
      else await post('kb', body);
      close();
      toast('Saved. The assistant uses it from now on.');
      await onSaved();
    },
  }));
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function kbView({ signal }) {
  let offset = 0;
  let run = 0;
  const items = h('ul', { class: 'articles' });
  const foot = h('div', {});
  const summary = h('p', { class: 'list-count', role: 'status' });
  const search = h('input', {
    type: 'search', placeholder: 'Search questions and answers', 'aria-label': 'Search questions and answers',
    on: { input: debounce(() => {
      offset = 0;
      void load();
    }, 250, signal) },
  });

  /** @param {any} article */
  const entry = (article) => {
    const own = article.source === 'admin';
    const toggle = field('Used by the assistant', { type: 'switch', value: article.enabled === 1 });
    toggle.input.setAttribute('aria-label', `Used by the assistant: ${article.question}`);
    toggle.input.addEventListener('change', () => {
      const enabled = toggle.value();
      api('PATCH', `kb/${article.id}`, { body: { enabled } }).then(() => {
        article.enabled = enabled ? 1 : 0;
        li.classList.toggle('off', !enabled);
      }, (err) => {
        toggle.input.checked = !enabled;
        report(err);
      });
    });
    const li = h('li', { class: `article${article.enabled ? '' : ' off'}` },
      h('div', { class: 'article-text' }, h('h2', {}, article.question), h('p', {}, article.answer),
        article.tags ? h('p', { class: 'muted' }, `Also found by: ${article.tags}`) : null),
      h('div', { class: 'article-foot' }, toggle.el,
        own ? h('div', { class: 'form-actions' },
          button('Edit', { small: true, onClick: () => editor(article, load) }),
          button('Delete', { small: true, kind: 'danger', onClick: () => confirmDialog({
            title: 'Delete this entry?', text: h('p', {}, article.question), confirm: 'Delete', danger: true,
            async action() {
              await api('DELETE', `kb/${article.id}`);
              toast('Deleted.');
              await load();
            },
          }) })) : pill('received', 'From site.config.json')));
    return li;
  };

  const load = async () => {
    const mine = ++run;
    try {
      const data = await get(withQuery('kb', { q: search.value.trim(), limit: PAGE, offset }), { signal });
      if (mine !== run) return;
      if (data.items.length === 0 && offset > 0) {
        offset = Math.max(0, offset - PAGE);
        await load();
        return;
      }
      summary.textContent = data.total ? plural(data.total, 'entry', 'entries') : '';
      fill(items, data.items.map(entry));
      /** @param {string} text @param {number} to @param {boolean} possible */
      const page = (text, to, possible) => {
        const element = button(text, { small: true, onClick: () => {
          offset = to;
          void load();
        } });
        element.disabled = !possible;
        return element;
      };
      fill(foot, data.total === 0 ? (search.value ? empty('Nothing matches', 'Try another word.')
        : empty('No entries yet', 'Add the questions customers ask most.',
          button('New entry', { kind: 'primary', onClick: () => editor(null, load) })))
        : data.total > PAGE ? h('nav', { class: 'pager', 'aria-label': 'Pages' }, page('Back', offset - PAGE,
          offset > 0),
          page('Next', offset + PAGE, offset + PAGE < data.total)) : null);
    } catch (err) {
      report(err);
    }
  };
  void load();
  return {
    title: 'Knowledge base',
    el: h('div', { class: 'page page-narrow' },
      h('header', { class: 'page-head' }, h('div', {}, h('h1', { tabindex: '-1' }, 'Knowledge base'),
        h('p', { class: 'page-sub' }, 'The assistant answers from these entries. Those from site.config.json are '
          + 'also shown '
          + 'on your website; change them in that file, or switch them off for the chat here.')),
      button('New entry', { icon: 'plus', kind: 'primary', onClick: () => editor(null, load) })),
      h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), summary), items, foot),
  };
}
