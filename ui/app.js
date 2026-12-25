// @ts-check
/** The shell: navigation, routing, the status that every page shares, and what happens when the daemon is away. */
import { ApiError, createApi, errorText, isAbort } from './api.js';
import { createContext } from './context.js';
import { append, h, replace } from './dom.js';
import { matchRoute, parseHash } from './router.js';
import { overallStatus } from './status.js';
import { createStream } from './stream.js';
import { icon } from './components/icons.js';
import { createToaster } from './components/toast.js';
import { button, emptyState, linkButton, pageHeader } from './components/ui.js';
import { backlogView } from './views/backlog.js';
import { capabilitiesView } from './views/capabilities.js';
import { homeView } from './views/home.js';
import { inboxView } from './views/inbox.js';
import { lessonView, lessonsView } from './views/lessons.js';
import { projectView } from './views/project.js';
import { projectsView } from './views/projects.js';
import { researchView } from './views/research.js';
import { runView } from './views/run.js';
import { runsView } from './views/runs.js';
import { settingsView } from './views/settings.js';
import { setupHoursView, setupView } from './views/setup.js';
import { workflowView } from './views/workflow.js';
import { newWorkflowView, workflowsView } from './views/workflows.js';

/** @typedef {(ctx: any) => void} View */

/** @type {Array<{ pattern: string, value: { title: string, view: View, nav?: string } }>} */
const ROUTES = [
  { pattern: '/', value: { title: 'Home', view: homeView, nav: 'home' } },
  { pattern: '/setup', value: { title: 'Setup', view: setupView } },
  { pattern: '/setup/hours', value: { title: 'Working hours', view: setupHoursView } },
  { pattern: '/runs', value: { title: 'Runs', view: runsView, nav: 'runs' } },
  { pattern: '/runs/:id', value: { title: 'Run', view: runView, nav: 'runs' } },
  { pattern: '/inbox', value: { title: 'Inbox', view: inboxView, nav: 'inbox' } },
  { pattern: '/projects', value: { title: 'Projects', view: projectsView, nav: 'projects' } },
  { pattern: '/projects/:id', value: { title: 'Project', view: projectView, nav: 'projects' } },
  { pattern: '/workflows', value: { title: 'Workflows', view: workflowsView, nav: 'workflows' } },
  { pattern: '/new-workflow', value: { title: 'Create a workflow', view: newWorkflowView, nav: 'workflows' } },
  { pattern: '/workflows/:id', value: { title: 'Workflow', view: workflowView, nav: 'workflows' } },
  { pattern: '/capabilities', value: { title: 'Capabilities', view: capabilitiesView, nav: 'capabilities' } },
  { pattern: '/research', value: { title: 'Research', view: researchView, nav: 'research' } },
  { pattern: '/lessons', value: { title: 'Lessons', view: lessonsView, nav: 'lessons' } },
  { pattern: '/lessons/:id', value: { title: 'Lesson', view: lessonView, nav: 'lessons' } },
  { pattern: '/backlog', value: { title: 'Backlog', view: backlogView, nav: 'backlog' } },
  { pattern: '/settings', value: { title: 'Settings', view: settingsView, nav: 'settings' } },
  { pattern: '/settings/:section', value: { title: 'Settings', view: settingsView, nav: 'settings' } },
];
const NAV = [
  ['home', '#/', 'Home'], ['inbox', '#/inbox', 'Inbox'], ['runs', '#/runs', 'Runs'], ['projects', '#/projects', 'Projects'],
  ['workflows', '#/workflows', 'Workflows'], ['backlog', '#/backlog', 'Backlog'], ['research', '#/research', 'Research'],
  ['lessons', '#/lessons', 'Lessons'], ['capabilities', '#/capabilities', 'Capabilities'], ['settings', '#/settings', 'Settings'],
];
const THEMES = /** @type {Record<string, { next: string, label: string }>} */ ({
  system: { next: 'light', label: 'Theme: system' }, light: { next: 'dark', label: 'Theme: light' }, dark: { next: 'system', label: 'Theme: dark' },
});
/** Production hours begin and end without an event, so the status is also read from time to time. */
const STATUS_INTERVAL_MS = 30_000;
const SKIPPED = 'forge.setupSkipped';

function start() {
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));
  const toaster = createToaster();
  let signedOut = false;
  const api = createApi({ onUnauthorized: showSignIn });
  const stream = createStream({ onError: report });
  /** @type {any} */
  let status = null;
  /** @type {Set<(status: any) => void>} */
  const statusListeners = new Set();
  /** @type {{ dispose: () => void } | null} */
  let current = null;

  // ── Frame ──
  const main = h('main', { id: 'main', tabindex: '-1' });
  const navLinks = NAV.map(([id, href, label]) => ({
    id,
    node: h('a', { href, class: 'nav-link' }, icon(id), h('span', null, label), id === 'inbox' ? h('span', { class: 'count', hidden: true }) : null),
  }));
  const inboxCount = /** @type {HTMLElement} */ (navLinks.find((l) => l.id === 'inbox')?.node.querySelector('.count'));
  const statusText = h('span', { class: 'status-text' }, 'Connecting…');
  const statusLink = h('a', { href: '#/', class: 'status-pill tone-neutral' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), statusText);
  const announcer = h('p', { class: 'visually-hidden', role: 'status' });
  const menuButton = h('button', { type: 'button', class: 'btn btn-quiet btn-icon menu-button', 'aria-label': 'Menu', 'aria-expanded': 'false', 'aria-controls': 'nav' }, icon('menu'));
  const sidebar = h('nav', { id: 'nav', class: 'sidebar', 'aria-label': 'Main' }, h('a', { href: '#/', class: 'brand' }, brandMark(), 'AutoForge'), h('ul', null, navLinks.map((l) => h('li', null, l.node))), themeButton(), button('Sign out', { variant: 'quiet', small: true, key: 'sign-out', onClick: signOut }));
  const offline = h('div', { class: 'offline', role: 'alert', hidden: true }, icon('alert'), h('span', null, 'The connection to AutoForge is lost. Trying again…'), button('Try now', { small: true, onClick: () => stream.retryNow() }));
  const skip = h('a', { href: '#main', class: 'skip-link', on: { click: (/** @type {Event} */ e) => { e.preventDefault(); main.focus(); } } }, 'Skip to the content');
  const scrim = h('div', { class: 'scrim', on: { click: () => setMenu(false) } });
  const shell = h('div', { class: 'shell' }, skip, h('header', { class: 'topbar' }, menuButton, h('a', { href: '#/', class: 'brand' }, brandMark(), 'AutoForge'), statusLink), sidebar, scrim, h('div', { class: 'page' }, offline, main), announcer);
  replace(app, shell);
  document.body.append(toaster.element);

  /** @param {boolean} open */
  function setMenu(open) {
    shell.classList.toggle('menu-open', open);
    menuButton.setAttribute('aria-expanded', String(open));
    if (open) navLinks[0].node.focus();
  }
  menuButton.addEventListener('click', () => setMenu(!shell.classList.contains('menu-open')));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && shell.classList.contains('menu-open')) {
      setMenu(false);
      menuButton.focus();
    }
  });

  // ── Errors ──
  /** @param {unknown} err */
  function report(err) {
    if (isAbort(err) || /** @type {any} */ (err)?.status === 401) return;
    // A refusal by the server is explained by its message; anything else is a mistake in the dashboard.
    if (!(err instanceof ApiError)) console.error(err);
    toaster.show(errorText(err), 'bad');
  }
  window.addEventListener('unhandledrejection', (e) => {
    e.preventDefault();
    report(e.reason);
  });
  window.addEventListener('error', (e) => {
    if (e.error) report(e.error);
  });

  /** Ends the session of this browser, in all of its tabs. */
  async function signOut() {
    await api.post('/api/session/logout');
    showSignIn();
  }

  function showSignIn() {
    if (signedOut) return;
    signedOut = true;
    current?.dispose();
    current = null;
    stream.stop();
    window.clearInterval(timer);
    document.title = 'Sign in · AutoForge';
    for (const dialog of document.querySelectorAll('dialog')) dialog.close();
    replace(app, h('main', { class: 'sign-in' }, h('div', { class: 'card' }, brandMark(),
      h('h1', { tabindex: '-1' }, 'Please sign in again'),
      h('p', null, 'This browser is not signed in to AutoForge. For your safety, only the person at this computer can open it.'),
      h('ol', null,
        h('li', null, 'Go to the window (terminal) in which AutoForge is running.'),
        h('li', null, 'Open the link printed there. It looks like ', h('code', null, `${location.origin}/?token=…`)),
        h('li', null, 'If you do not see it, stop AutoForge and start it again with ', h('code', null, 'forge start'), '.')),
      button('I opened the link: reload', { variant: 'primary', icon: 'retry', onClick: () => location.reload() }))));
    app.querySelector('h1')?.focus();
  }

  // ── Status ──
  let statusRequest = /** @type {Promise<any> | null} */ (null);
  let statusStale = false;
  /** @returns {Promise<any>} */
  function refreshStatus() {
    // A change during a request may not be in its answer, so one more request follows.
    if (statusRequest) {
      statusStale = true;
      return statusRequest;
    }
    statusRequest = (async () => {
      try {
        do {
          statusStale = false;
          status = await api.get('/api/status');
        } while (statusStale);
        showStatus();
      } catch (err) {
        // The banner already says so when the daemon is away; other failures are news.
        if (/** @type {any} */ (err)?.code !== 'E_OFFLINE') report(err);
        else offline.hidden = signedOut;
      } finally {
        statusRequest = null;
      }
      return status;
    })();
    return statusRequest;
  }
  function showStatus() {
    const s = overallStatus(status);
    if (statusText.textContent !== s.label) {
      if (statusText.textContent !== 'Connecting…') announcer.textContent = `AutoForge: ${s.label}`;
      statusText.textContent = s.label;
    }
    statusLink.className = `status-pill tone-${s.tone}`;
    statusLink.setAttribute('href', s.state === 'needs-you' ? '#/inbox' : s.state === 'setup' ? '#/setup' : '#/');
    const pending = status?.counts?.humanPending ?? 0;
    inboxCount.hidden = pending === 0;
    replace(inboxCount, String(pending), h('span', { class: 'visually-hidden' }, ' waiting for you'));
    for (const listener of [...statusListeners]) listener(status);
  }

  // ── Pages ──
  /** @type {import('./context.js').Shell} */
  const services = {
    api,
    stream,
    toast: toaster.show,
    navigate: (hash) => { location.hash = hash; },
    status: () => status,
    refreshStatus,
    onStatus(listener) {
      statusListeners.add(listener);
      if (status) listener(status);
      return () => statusListeners.delete(listener);
    },
    setTitle: (title) => { document.title = `${title} · AutoForge`; },
    skipSetup: () => sessionStorage.setItem(SKIPPED, '1'),
  };

  let first = true;
  function route() {
    if (signedOut) return;
    const here = parseHash(location.hash);
    if (here.path === '/' && status?.llm?.configured === false && !sessionStorage.getItem(SKIPPED)) {
      location.replace('#/setup');
      return;
    }
    const match = matchRoute(ROUTES, here);
    current?.dispose();
    const root = h('div', { class: 'view' });
    const page = createContext(services, { root, params: match?.params ?? {}, query: here.query });
    current = page;
    setMenu(false);
    for (const { id, node } of navLinks) {
      if (id === match?.value.nav) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    shell.classList.toggle('is-setup', here.segments[0] === 'setup');
    services.setTitle(match?.value.title ?? 'Not found');
    main.replaceChildren(root);
    if (match) match.value.view(page.ctx);
    else append(root, [pageHeader('Page not found'), emptyState('There is nothing at this address', 'The link may be old or incomplete.', linkButton('#/', 'Go to Home', { variant: 'primary' }))]);
    // On a phone the tab in use can be outside the visible part of the row.
    root.querySelector('.tabs [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // The first page keeps the focus where the browser put it; later ones start at their heading.
    if (!first) {
      window.scrollTo(0, 0);
      (/** @type {HTMLElement | null} */ (root.querySelector('h1')) ?? main).focus({ preventScroll: true });
    }
    first = false;
  }

  stream.on('connection', ({ connected }) => {
    offline.hidden = connected || signedOut;
    // The stream does not say why it failed; an ordinary request does (401 leads to the sign-in page).
    if (!connected) refreshStatus();
  });
  stream.on('reconnected', refreshStatus);
  let soon = 0;
  for (const topic of ['run.status', 'human.requested', 'human.answered']) {
    stream.on(topic, () => {
      window.clearTimeout(soon);
      soon = window.setTimeout(refreshStatus, 300);
    });
  }
  const timer = window.setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, STATUS_INTERVAL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || signedOut) return;
    stream.retryNow();
    refreshStatus();
  });

  window.addEventListener('hashchange', route);
  // The first page depends on whether AutoForge is set up, so it waits for the status, whatever it is.
  refreshStatus().then(() => {
    if (signedOut) return;
    route();
    stream.start();
  });
}

function brandMark() {
  return h('span', { class: 'brand-mark', 'aria-hidden': 'true' });
}

function themeButton() {
  /** @returns {string} */
  const read = () => {
    try {
      return localStorage.getItem('forge.theme') ?? 'system';
    } catch {
      return 'system';
    }
  };
  let theme = Object.hasOwn(THEMES, read()) ? read() : 'system';
  const node = button(THEMES[theme].label, {
    variant: 'quiet', icon: 'theme',
    onClick: () => {
      theme = THEMES[theme].next;
      if (theme === 'system') delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = theme;
      try {
        localStorage.setItem('forge.theme', theme);
      } catch {
        // Blocked storage: the choice lasts until the page is closed.
      }
      const label = node.querySelector('span');
      if (label) label.textContent = THEMES[theme].label;
    },
  });
  node.classList.add('theme-button');
  return node;
}

start();
