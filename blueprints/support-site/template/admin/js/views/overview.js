// @ts-check
/** Start page: what is waiting, how things run, what happened lately. */
import { get } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { count, dateTime, plural, shortTime } from '../format.js';
import { card, empty, notice, pill } from '../ui.js';
import { connectionText } from './whatsapp.js';

/**
 * @param {string} label @param {number} value @param {string} detail @param {string} [href]
 * @param {boolean} [strong]
 */
const figure = (label, value, detail, href, strong = false) => {
  const content = [
    h('span', { class: 'kpi-label' }, label), h('span', { class: 'kpi-value' }, count(value)),
    h('span', { class: 'kpi-detail' }, detail),
  ];
  const props = { class: `kpi${strong ? ' kpi-strong' : ''}` };
  return href ? h('a', { ...props, href }, content) : h('div', props, content);
};

/** @type {Record<string, string>} */
const ACTIVITY_ICONS = {
  'visitor.new': 'person', 'chat.started': 'inbox', 'chat.handoff': 'alert', 'interest.created': 'leads',
  'order.created': 'orders', 'order.status': 'orders', 'wa.inbound': 'whatsapp', 'settings.changed': 'settings',
};

/** Several visitors in a row become one line; otherwise they push everything else out of the list.
 * @param {any[]} activity */
function groupVisitors(activity) {
  /** @type {any[]} */
  const lines = [];
  let visitors = 0;
  for (const entry of activity) {
    const last = lines.at(-1);
    if (entry.type !== 'visitor.new' || last?.type !== 'visitor.new') {
      visitors = 1;
      lines.push(entry);
    } else lines[lines.length - 1] = { ...last, text: `${count(++visitors)} new visitors` };
  }
  return lines;
}

/**
 * What a new owner still has to do; disappears step by step.
 * @param {any} data @param {boolean | null} hasCountry whether a default country code is set; null while not known
 */
function setupSteps({ whatsapp, ai }, hasCountry) {
  const steps = [
    { done: whatsapp.ownerConfigured, href: '#/settings', title: 'Enter your WhatsApp number',
      text: 'Alerts about chats, leads and orders go there.' },
    ...(hasCountry === null ? [] : [{ done: hasCountry, href: '#/settings', title: 'Enter your country code',
      text: 'Until then the site refuses phone numbers that customers type without one, such as 0555 010 0200.' }]),
    { done: whatsapp.driver !== 'mock', href: '#/whatsapp', title: 'Connect WhatsApp',
      text: 'Until then messages are only simulated. You can try everything out first.' },
    { done: ai.enabled, href: '#/settings', title: 'Add an AI endpoint (optional)',
      text: 'Without one the chat answers with built-in rules and your knowledge base.' },
  ];
  if (steps.every((step) => step.done)) return null;
  return card('Getting started', {}, h('ol', { class: 'steps' }, steps.map((step) => (
    h('li', { class: step.done ? 'done' : '' }, h('span', { class: 'step-mark' }, step.done ? icon('check') : null),
      h('div', {}, step.done ? h('p', { class: 'step-title' }, step.title, h('span', { class: 'visually-hidden' },
        ' (done)'))
        : h('a', { class: 'step-title', href: step.href }, step.title), step.done ? null : h('p', {}, step.text)))))));
}

/** @param {any} ai */
function aiState(ai) {
  if (!ai.enabled) return { key: 'received', label: 'Not used', text: 'Built-in rules and your knowledge base '
    + 'answer.' };
  if (ai.pausedUntil) {
    return { key: 'error', label: 'Paused', text: `Too many errors in a row; the rules answer until ${
      shortTime(ai.pausedUntil)}. Last error: ${ai.lastError}` };
  }
  if (ai.consecutiveFailures > 0) return { key: 'connecting', label: 'Problems', text: `Last error: ${ai.lastError}` };
  return { key: 'ready', label: 'On', text: ai.lastSuccessAt ? `Last answer ${dateTime(ai.lastSuccessAt)}.`
    : 'No answer needed since the site was started.' };
}

/** @param {any} data @param {boolean | null} hasCountry */
function content(data, hasCountry) {
  const { visitors, conversations, interests, orders, whatsapp, ai, activity } = data;
  const most = Math.max(1, ...orders.byStage.map((/** @type {any} */ stage) => stage.count));
  const aiNow = aiState(ai);
  const connection = connectionText(whatsapp);
  const waiting = conversations.pendingHuman;
  return [
    waiting === 0 ? null : notice('warning', h('p', {},
      h('strong', {}, waiting === 1 ? 'Someone is waiting for a person.' : `${plural(waiting, 'person', 'people')} are `
        + 'waiting for you.'), ' ', h('a', { href: '#/inbox' }, 'Open the inbox'))),
    h('div', { class: 'kpis' },
      figure('Unread chats', conversations.unread, `${count(conversations.open + waiting)} active`, '#/inbox',
        conversations.unread > 0),
      figure('New leads', interests.new, 'not contacted yet', '#/leads', interests.new > 0),
      figure('Open orders', orders.open, 'not finished', '#/orders'),
      figure('Visitors today', visitors.today, `${count(visitors.last7Days)} in the last 7 days`)),
    h('div', { class: 'columns' },
      h('div', { class: 'stack' },
        card('Latest activity', {}, activity.length === 0
          ? empty('Nothing has happened yet', 'Visits, chats, leads and orders appear here.')
          : h('ul', { class: 'activity' }, groupVisitors(activity).map((entry) => h('li', {},
            h('span', { class: 'activity-icon' }, icon(ACTIVITY_ICONS[entry.type] ?? 'info')),
            entry.link ? h('a', { href: entry.link }, entry.text) : h('span', {}, entry.text),
            h('time', { title: dateTime(entry.at) }, shortTime(entry.at))))))),
      h('div', { class: 'stack' },
        setupSteps(data, hasCountry),
        card('Orders by stage', {}, h('ul', { class: 'bars' }, orders.byStage.map((/** @type {any} */ stage) => (
          h('li', {}, h('span', {}, stage.label), h('meter', {
            min: 0, max: most, value: stage.count, 'aria-hidden': 'true',
          }), h('span', { class: 'bar-value' }, count(stage.count))))))),
        card('Connections', {}, h('ul', { class: 'connections' },
          h('li', {}, h('a', { href: '#/whatsapp' }, 'WhatsApp'), pill(whatsapp.driver === 'mock' ? 'connecting'
            : whatsapp.state, connection.label), h('p', {}, connection.short)),
          h('li', {}, h('a', { href: '#/settings' }, 'AI replies'), pill(aiNow.key, aiNow.label),
            h('p', {}, aiNow.text)))))),
  ];
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function overviewView(ctx) {
  /** @type {boolean | null} */
  let hasCountry = null;
  let latest = ctx.overview;
  const body = h('div', { class: 'stack' }, content(latest, hasCountry));
  let shown = JSON.stringify([latest, hasCountry]);
  const draw = () => {
    const key = JSON.stringify([latest, hasCountry]);
    if (key === shown) return;
    shown = key;
    fill(body, content(latest, hasCountry));
  };
  ctx.onOverview((data) => {
    latest = data;
    draw();
  });
  // The country code is a setting and not part of the overview. Without an answer the step is simply not shown.
  void get('settings', { signal: ctx.signal }).then((settings) => {
    hasCountry = String(settings.whatsapp.defaultCountry.value ?? '') !== '';
    draw();
  }).catch(() => {});
  void ctx.refreshOverview().catch(() => {}); // the numbers may be from the time of the login
  return { title: 'Overview', el: h('div', { class: 'page' }, h('h1', { tabindex: '-1' }, 'Overview'), body) };
}
