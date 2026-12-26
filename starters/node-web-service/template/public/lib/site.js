// @ts-check
/**
 * What all pages of the site share. Every page loads it: <script type="module" src="/lib/site.js"></script>
 * - It fills <nav id="site-nav"></nav> with links to the pages of all features. Those of the owner are there only for
 *   the signed-in owner, together with a button to sign out.
 * - It runs the widgets of the features, scripts that belong on every page.
 * - ownerReady() is for the scripts of the owner's pages, which import it from this file: `await ownerReady();`
 */
import { api, el, showFieldErrors } from './api.js';

/** @typedef {{ signedIn: boolean, pages: { address: string, title: string }[], widgets: string[] }} SiteInfo */

/** `/` and `/index.html` are one page. @param {string} address */
const pageOf = (address) => address.replace(/\/index\.html$/, '/');

/**
 * Whoever clicks this leaves the computer to others: what the owner saw must go from the screen, also when the session
 * has ended by itself. When the server is not reached the owner is still signed in, and has to know it.
 * @param {Event} event
 */
const signOut = async (event) => {
  try {
    await api('POST', '/api/admin/logout');
  } catch (error) {
    const { status, message } = /** @type {import('./api.js').ApiError} */ (error);
    if (status !== 401) {
      document.querySelector('#site-sign-out-failed')?.remove();
      /** @type {HTMLElement} */ (event.target).after(el('p', { id: 'site-sign-out-failed', role: 'alert' },
        `You are still signed in. ${message}`));
      return;
    }
  }
  location.reload();
};

/** @returns {Promise<SiteInfo>} */
async function fillNavigation() {
  /** @type {SiteInfo} */
  const site = await api('GET', '/api/site');
  const here = pageOf(location.pathname);
  const links = site.pages.flatMap(({ address, title }) => [
    el('a', { href: address, 'aria-current': pageOf(address) === here ? 'page' : null }, title), ' ']);
  const button = site.signedIn && el('button', { type: 'button', id: 'site-sign-out', onclick: signOut }, 'Sign out');
  document.querySelector('#site-nav')?.replaceChildren(...links, ...(button ? [button] : []));
  return site;
}

async function start() {
  const { widgets } = await fillNavigation();
  for (const address of widgets) {
    // One that fails must not take the others with it.
    import(address).catch((error) => console.error(error));
  }
}

/** @param {HTMLElement} node @param {string} id @param {string} name @param {string} label @param {string} complete */
const addField = (node, id, name, label, complete) => node.append(el('label', { for: id }, label),
  el('input', { id, name, type: 'password', autocomplete: complete, required: true }));

/**
 * A form that does `send` with its values and is resolved when that has worked. Until then it says what is wrong.
 * @param {HTMLFormElement} form @param {(values: Record<string, FormDataEntryValue>) => Promise<unknown>} send
 */
const submitted = (form, send) => new Promise((resolve) => {
  const message = el('p', { role: 'status' });
  form.append(message);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    showFieldErrors(form, {});
    try {
      resolve(await send(Object.fromEntries(new FormData(form))));
    } catch (error) {
      const { message: text, fields = {} } = /** @type {import('./api.js').ApiError} */ (error);
      message.textContent = text;
      showFieldErrors(form, fields);
    }
  });
});

/** Put it where the page begins, under its first heading. @param {HTMLElement} node @returns {HTMLElement} around it */
function show(node) {
  const around = document.querySelector('main') ?? document.body;
  const before = around.querySelector(':scope > h1') ?? around.querySelector(':scope > #site-nav');
  if (before) before.after(node);
  else around.prepend(node);
  return around;
}

/** The owner's part of the page is out of sight until the owner is signed in. */
async function askForPassword() {
  const form = /** @type {HTMLFormElement} */ (el('form', { id: 'owner-sign-in' }));
  addField(form, 'owner-password', 'password', 'Password of the owner', 'current-password');
  form.append(el('button', { type: 'submit' }, 'Sign in'));
  const others = [...show(form).children].filter((node) => (
    node instanceof HTMLElement && node !== form && !node.matches('h1, nav, header, footer, script')));
  const hidden = /** @type {HTMLElement[]} */ (others).map((node) => (
    { node, display: node.style.getPropertyValue('display'), priority: node.style.getPropertyPriority('display') }));
  // The attribute hidden belongs to the page, and a style sheet can overrule it; this style wins.
  for (const { node } of hidden) node.style.setProperty('display', 'none', 'important');
  await submitted(form, (values) => api('POST', '/api/admin/login', values));
  form.remove();
  for (const { node, display, priority } of hidden) node.style.setProperty('display', display, priority);
}

/** The first password was printed by the program and stays in its log. */
function offerOwnPassword() {
  const form = /** @type {HTMLFormElement} */ (el('form', { id: 'owner-new-password' },
    el('p', 'The password in use was made by the program and stands in its log. Please choose your own.')));
  addField(form, 'owner-current', 'currentPassword', 'Password that was printed', 'current-password');
  addField(form, 'owner-new', 'newPassword', 'New password, at least 8 characters', 'new-password');
  form.append(el('button', { type: 'submit' }, 'Save password'));
  show(form);
  void submitted(form, (values) => api('POST', '/api/admin/password', values)).then(() => form.remove());
}

/** @returns {Promise<void>} */
async function signIn() {
  const me = () => api('GET', '/api/admin/me');
  let owner;
  try {
    owner = await me();
  } catch (error) {
    if (/** @type {import('./api.js').ApiError} */ (error).status !== 401) throw error;
    await askForPassword();
    owner = await me();
    await fillNavigation();
  }
  if (owner.generated && !document.querySelector('#owner-new-password')) offerOwnPassword();
}

/** @type {Promise<void> | null} */
let waiting = null;

/**
 * For a page of the owner: resolved when the owner is signed in. Until then the page shows a sign-in form in place of
 * its content; the form is removed afterwards. Load the owner's data after it: `await ownerReady(); await show();`
 * @returns {Promise<void>}
 */
export function ownerReady() {
  waiting ??= signIn().finally(() => { waiting = null; });
  return waiting;
}

start().catch((error) => console.error(error));
