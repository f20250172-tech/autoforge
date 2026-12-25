// @ts-check
/** Uses the one-time link that `npm run reset-password` prints: /lib/sign-in.html#… */
import { api } from './api.js';

const OWNER_PAGE = '/admin.html';
const message = /** @type {HTMLElement} */ (document.querySelector('#message'));

async function useLink() {
  const token = location.hash.slice(1);
  // The secret part leaves the address at once, so that it stays neither in the history nor on the screen.
  history.replaceState(null, '', location.pathname);
  if (token === '') {
    message.textContent = 'This address works only with the link that "npm run reset-password" prints.';
    return;
  }
  try {
    await api('POST', '/api/admin/login-link', { token });
  } catch (err) {
    message.textContent = err instanceof Error ? err.message : String(err);
    return;
  }
  message.textContent = 'You are signed in now. Please open the page of the owner.';
  const page = await fetch(OWNER_PAGE, { method: 'HEAD' }).catch(() => null);
  if (page?.ok) location.replace(OWNER_PAGE);
}

void useLink();
