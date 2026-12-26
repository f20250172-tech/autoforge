// @ts-check
/** Uses the one-time link that `npm run reset-password` prints: /lib/sign-in.html#… */
import { api } from './api.js';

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
  // The first page of the owner that a feature brings.
  const { pages } = await api('GET', '/api/site').catch(() => ({ pages: [] }));
  const page = pages.find((/** @type {{ owner: boolean }} */ one) => one.owner);
  if (page) location.replace(page.address);
}

void useLink();
