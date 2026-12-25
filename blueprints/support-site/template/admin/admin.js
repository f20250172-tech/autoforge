// @ts-check
/** Entry point of the admin app: decides between login and shell, and opens the view that the address names. */
import { get, isAbort, loadSession, post, session, whenSignedOut } from './js/api.js';
import { debounce, fill, h, icon } from './js/dom.js';
import { setFormats } from './js/format.js';
import { live } from './js/live.js';
import { button, dialog, empty, report } from './js/ui.js';
import { customersView } from './js/views/customers.js';
import { inboxView } from './js/views/inbox.js';
import { kbView } from './js/views/kb.js';
import { leadsView } from './js/views/leads.js';
import { loginView } from './js/views/login.js';
import { ordersView } from './js/views/orders.js';
import { overviewView } from './js/views/overview.js';
import { settingsView } from './js/views/settings.js';
import { whatsappView } from './js/views/whatsapp.js';

/**
 * @typedef {object} ViewContext
 * @property {number | null} id          record named in the address
 * @property {any} overview              latest answer of `GET overview`; `overview.site` describes the business
 * @property {() => Promise<void>} refreshOverview
 * @property {(fn: (overview: any) => void) => void} onOverview  called after every refresh while the view is open
 * @property {AbortSignal} signal        fires when the view is left
 *
 * @typedef {{ el: HTMLElement, title: string, update?: (id: number | null) => void }} View
 *   `update`: the view can show another record without being built again
 */

/** @type {Record<string, { label: string, icon: string, view: (ctx: ViewContext) => View, badge?: string,
 *   primary?: boolean }>} */
const PAGES = {
  overview: { label: 'Overview', icon: 'overview', view: overviewView, primary: true },
  inbox: { label: 'Inbox', icon: 'inbox', view: inboxView, badge: 'unread', primary: true },
  leads: { label: 'Leads', icon: 'leads', view: leadsView, badge: 'leads', primary: true },
  orders: { label: 'Orders', icon: 'orders', view: ordersView, primary: true },
  customers: { label: 'Customers', icon: 'customers', view: customersView },
  whatsapp: { label: 'WhatsApp', icon: 'whatsapp', view: whatsappView },
  kb: { label: 'Knowledge base', icon: 'kb', view: kbView },
  settings: { label: 'Settings', icon: 'settings', view: settingsView },
};

const root = /** @type {HTMLElement} */ (document.getElementById('app'));
let siteName = '';

/** @param {{ message?: string }} [options] */
function showLogin({ message } = {}) {
  shell?.close();
  shell = null;
  for (const open of document.querySelectorAll('dialog[open]')) /** @type {HTMLDialogElement} */ (open).close();
  document.title = `Sign in – ${siteName || 'Admin'}`;
  fill(root, loginView({ siteName: siteName || 'Admin', message, onDone: () => void openShell() }));
}

/** @type {{ close: () => void } | null} */
let shell = null;

/** @returns {{ page: string, id: number | null }} */
function readAddress() {
  const [page = '', rest = ''] = location.hash.replace(/^#\/?/, '').split('/');
  return {
    page: Object.hasOwn(PAGES, page) ? page : 'overview',
    id: /^[1-9]\d{0,14}$/.test(rest) ? Number(rest) : null,
  };
}

async function openShell() {
  /** @type {any} */
  let overview;
  try {
    overview = await get('overview');
  } catch (err) {
    if (/** @type {any} */ (err).status === 401) return;
    fill(root, h('main', { class: 'boot' }, empty('The admin area could not be opened',
      /** @type {Error} */ (err).message, button('Try again', { kind: 'primary', onClick: () => void openShell() }))));
    return;
  }
  siteName = overview.site.name;
  setFormats(overview.site);
  shell?.close();
  shell = createShell(overview);
}

/** @param {any} overview @returns {{ close: () => void }} */
function createShell(overview) {
  const left = new AbortController();
  /** @type {{ page: string, view: View, leave: AbortController, onOverview: Set<(overview: any) => void> } | null} */
  let current = null;

  /* ------------------------------------------------------------------------------------ navigation */

  /** @type {{ page: string, link: HTMLElement, badge: HTMLElement | null }[]} */
  const links = [];
  /** @param {string} page */
  const navLink = (page) => {
    const { label, icon: name, badge: hasBadge } = PAGES[page];
    const badge = hasBadge ? h('span', { class: 'badge', hidden: true }) : null;
    const link = h('a', { href: `#/${page}`, class: 'nav-link' }, icon(name), h('span', { class: 'nav-label' }, label),
      badge);
    links.push({ page, link, badge });
    return link;
  };
  const logout = async () => {
    await post('logout').catch((err) => {
      if (err.status !== 401) throw err;
    });
    // A fresh page: nothing of what was shown or typed stays in memory for the next person.
    location.hash = '';
    location.reload();
  };
  const account = () => [
    h('p', { class: 'account-name' }, icon('person'), session.admin?.username ?? ''),
    button('Sign out', { icon: 'logout', kind: 'quiet', onClick: () => void logout().catch(report) }),
  ];
  const openMore = () => {
    dialog('More', (close) => h('div', { class: 'more-sheet' },
      h('nav', { 'aria-label': 'More pages', on: { click: (/** @type {Event} */ event) => {
        if (/** @type {Element} */ (event.target).closest('a')) close();
      } } }, Object.keys(PAGES).filter((page) => !PAGES[page].primary).map((page) => (
        h('a', { href: `#/${page}`, class: 'nav-link' }, icon(PAGES[page].icon), h('span', {}, PAGES[page].label))))),
      h('a', { href: '../', target: '_blank', rel: 'noopener', class: 'nav-link' }, icon('external'), 'Open the '
        + 'website'),
      h('div', { class: 'account' }, account())));
  };
  const more = h('button', { type: 'button', class: 'nav-link', 'aria-haspopup': 'dialog', on: { click: openMore } },
    icon('more'), h('span', { class: 'nav-label' }, 'More'));

  const main = h('main', { id: 'main', class: 'main', tabindex: '-1' });
  const frame = h('div', { class: 'shell' },
    h('button', { type: 'button', class: 'skip-link', on: { click: () => main.focus() } }, 'Skip to the content'),
    h('div', { class: 'sidebar' },
      h('a', { href: '#/overview', class: 'brand-name' }, siteName),
      h('nav', { 'aria-label': 'Main' }, Object.keys(PAGES).map(navLink)),
      h('div', { class: 'account' },
        h('a', { href: '../', target: '_blank', rel: 'noopener', class: 'nav-link' }, icon('external'), 'Open the '
          + 'website'),
        account())),
    main,
    h('nav', { class: 'tabbar', 'aria-label': 'Main' },
      Object.keys(PAGES).filter((page) => PAGES[page].primary).map(navLink), more));
  fill(root, frame);

  /* ------------------------------------------------------------------------------- badges and title */

  const showTitle = () => {
    const waiting = overview.conversations.unread;
    document.title = `${waiting > 0 ? `(${waiting}) ` : ''}${current?.view.title ?? 'Admin'} – ${siteName}`;
  };
  const showBadges = () => {
    const values = /** @type {Record<string, [number, string]>} */ ({
      unread: [overview.conversations.unread, 'unread'], leads: [overview.interests.new, 'new'],
    });
    for (const { page, badge } of links) {
      if (!badge) continue;
      const [value, word] = values[PAGES[page].badge ?? ''];
      badge.hidden = value === 0;
      fill(badge, value > 99 ? '99+' : value, h('span', { class: 'visually-hidden' }, ` ${word}`));
    }
    showTitle();
  };
  const refreshOverview = async () => {
    overview = await get('overview', { signal: left.signal });
    showBadges();
    for (const fn of current?.onOverview ?? []) fn(overview);
  };
  const refreshSoon = debounce(() => {
    refreshOverview().catch((err) => {
      // The next tick tries again; a notice every five seconds would only be in the way.
      if (!isAbort(err)) console.warn(err);
    });
  }, 400, left.signal);
  live.on((type) => {
    if (type !== 'connection' && type !== 'wa.status') refreshSoon();
  }, left.signal);

  /* ----------------------------------------------------------------------------------------- views */

  const open = () => {
    const { page, id } = readAddress();
    const samePage = current?.page === page;
    for (const { page: target, link } of links) {
      if (target === page) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    more.classList.toggle('active', !PAGES[page].primary);
    frame.classList.toggle('reading', page === 'inbox' && id !== null);
    if (samePage && current?.view.update) {
      current.view.update(id);
      showTitle();
      return;
    }
    const first = current === null;
    current?.leave.abort();
    const leave = new AbortController();
    /** @type {Set<(overview: any) => void>} */
    const onOverview = new Set();
    const view = PAGES[page].view({
      id, overview, refreshOverview, signal: leave.signal, onOverview: (fn) => void onOverview.add(fn),
    });
    current = { page, view, leave, onOverview };
    fill(main, view.el);
    showTitle();
    window.scrollTo(0, 0);
    // Tells people who use a screen reader that another page is open, and puts the keyboard there.
    if (!first) /** @type {HTMLElement | null} */ (main.querySelector('h1'))?.focus({ preventScroll: true });
  };

  window.addEventListener('hashchange', open, { signal: left.signal });
  live.start();
  open();
  showBadges();
  return {
    close() {
      live.stop();
      current?.leave.abort();
      left.abort();
    },
  };
}

whenSignedOut(() => {
  if (shell) showLogin({ message: 'Your session has ended. Please sign in again.' });
  else showLogin();
});

async function start() {
  // Public, so the login can already show whose back office this is.
  siteName = await fetch('../api/site').then((res) => res.json()).then((site) => String(site.businessName ?? ''))
    .catch(() => '');
  try {
    if (await loadSession()) await openShell();
    else showLogin();
  } catch (err) {
    fill(root, h('main', { class: 'boot' }, empty('The site cannot be reached', /** @type {Error} */ (err).message,
      button('Try again', { kind: 'primary', onClick: () => location.reload() }))));
  }
}

void start();
