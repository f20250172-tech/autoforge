// @ts-check
/** Sign-in screen. The address (`#/orders/12`) is not touched, so the page that was asked for opens afterwards. */
import { linkProblem, login } from '../api.js';
import { h } from '../dom.js';
import { field, form } from '../ui.js';

/**
 * @param {{ siteName: string, message?: string, onDone: () => void }} options
 * @returns {HTMLElement}
 */
export function loginView({ siteName, message, onDone }) {
  const username = field('User name', {
    autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 64,
  });
  const password = field('Password', { type: 'password', autocomplete: 'current-password', required: true });
  const problem = h('p', { class: 'form-problem', role: 'alert' }, message ?? linkProblem);
  const fields = { username, password };
  const el = h('main', { class: 'login' }, h('div', { class: 'login-card' },
    h('p', { class: 'login-site' }, siteName),
    h('h1', {}, 'Sign in'),
    h('p', { class: 'muted' }, 'The back office for your chats, leads and orders.'),
    problem,
    form(fields, {
      submit: 'Sign in',
      async onSubmit() {
        problem.textContent = '';
        try {
          await login(username.value(), password.value());
        } catch (err) {
          const { status, fields: wrong, message: text } = /** @type {import('../api.js').ApiError} */ (err);
          if (status === 400 && Object.keys(wrong).length > 0) throw err;
          problem.textContent = text;
          if (status === 401) {
            password.input.value = '';
            password.input.focus();
          }
          return;
        }
        onDone();
      },
    }),
    h('details', { class: 'login-help' }, h('summary', {}, 'Forgot the password?'),
      h('p', {}, 'Set a new one on the computer that runs the site: open its folder in a terminal and run ',
        h('code', {}, 'npm run set-password'), '. It prints a link that signs you in, also while somebody else is '
          + 'guessing your password.'))));
  // The link was opened in a tab that shows this page already; only the part behind the # has changed.
  const onLink = () => {
    if (!el.isConnected) window.removeEventListener('hashchange', onLink);
    else if (location.hash.startsWith('#/sign-in/')) location.reload();
  };
  window.addEventListener('hashchange', onLink);
  queueMicrotask(onLink); // it was opened while an ended session was still on the screen
  queueMicrotask(() => username.input.focus());
  return el;
}
