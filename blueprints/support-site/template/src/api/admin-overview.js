// @ts-check
/** `GET /admin/api/overview`: key figures, connection states and the latest activity. */
import { waitsForPerson } from '../chat/waiting.js';
import { formatCode } from '../orders.js';
import { isPlainObject, safeJsonParse } from '../util.js';
import { formatPhone } from '../whatsapp/phone.js';
import { preview, statusLabel } from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const ACTIVITY_ITEMS = 20;

const KINDS = /** @type {Record<string, string>} */ ({
  inquiry: 'enquiry', quote: 'quote request', order: 'order request',
});
const SECTIONS = /** @type {Record<string, string>} */ ({
  ai: 'AI replies', whatsapp: 'WhatsApp', email: 'e-mail', notifications: 'notifications',
});

/** @param {unknown} value @returns {Record<string, any>} */
const part = (value) => (isPlainObject(value) ? value : {});

/**
 * One sentence per logged event. Payloads may be incomplete: long ones are stored cut, and those of deleted
 * customers are blanked.
 * @type {Record<string, (app: App, payload: Record<string, any>) => { text: string, link: string | null }>}
 */
const SENTENCES = {
  'visitor.new': (_app, payload) => {
    const { landing_path: page, referrer } = part(payload.visitor);
    const host = typeof referrer === 'string' && URL.canParse(referrer) ? new URL(referrer).hostname : '';
    const where = page && page !== '/' ? ` on ${preview(page, 60)}` : '';
    return { text: `New visitor${where}${host ? `, from ${host}` : ''}`, link: null };
  },
  'chat.started': (app, payload) => {
    const { id, customer_id: customerId, channel } = part(payload.conversation);
    const name = customerId ? app.services.customers.get(customerId)?.name : '';
    const text = preview(part(payload.message).body, 80);
    return {
      text: `${name || 'A visitor'} started ${channel === 'whatsapp' ? 'a WhatsApp chat' : 'a chat'}`
        + `${text ? `: “${text}”` : ''}`,
      link: id ? `#/inbox/${id}` : null,
    };
  },
  'chat.handoff': (_app, payload) => {
    const { id } = part(payload.conversation);
    return { text: `Chat${id ? ` #${id}` : ''} is waiting for a person`, link: id ? `#/inbox/${id}` : null };
  },
  'interest.created': (_app, payload) => {
    const { id, kind, offering_name: offering, contact_name: typed } = part(payload.interest);
    const name = typed || part(payload.customer).name;
    return {
      text: `New ${KINDS[kind] ?? 'enquiry'}${name ? ` from ${preview(name, 60)}` : ''}`
        + `${offering ? ` about ${preview(offering, 60)}` : ''}`,
      link: id ? `#/leads/${id}` : null,
    };
  },
  'order.created': (_app, payload) => {
    const { id, code, contact_name: typed } = part(payload.order);
    const name = typed || part(payload.customer).name;
    return {
      text: `Order ${formatCode(code ?? '')} created${name ? ` for ${preview(name, 60)}` : ''}`,
      link: id ? `#/orders/${id}` : null,
    };
  },
  'order.status': (app, payload) => {
    const { id, code, status } = part(payload.order);
    return {
      text: `Order ${formatCode(code ?? '')} is now “${statusLabel(app, String(status ?? ''))}”`,
      link: id ? `#/orders/${id}` : null,
    };
  },
  'wa.inbound': (_app, payload) => {
    const { phone, conversation_id: conversation, body } = part(payload.message);
    const text = preview(body, 80);
    return {
      text: `WhatsApp message${formatPhone(phone) ? ` from ${formatPhone(phone)}` : ''}${text ? `: “${text}”` : ''}`,
      link: conversation ? `#/inbox/${conversation}` : '#/whatsapp',
    };
  },
  'settings.changed': (_app, { section }) => ({
    text: `Settings for ${SECTIONS[section] ?? 'the site'} were changed`, link: '#/settings',
  }),
};

/** @param {App} app */
function readActivity(app) {
  const types = Object.keys(SENTENCES);
  return app.db.all(
    `SELECT id, type, payload, ts FROM event_log WHERE type IN (${types.map(() => '?').join(', ')}) `
      + 'ORDER BY id DESC LIMIT ?', ...types, ACTIVITY_ITEMS,
  ).map(({ id, type, payload, ts }) => ({
    id, type, at: ts, ...SENTENCES[type](app, part(safeJsonParse(payload, {}))),
  }));
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  /** @param {string} sql @param {...any} params @returns {number} */
  const count = (sql, ...params) => Number(app.db.get(`SELECT COUNT(*) AS n FROM ${sql}`, ...params)?.n ?? 0);
  /** Start of the day `daysAgo` days back, in the server's time zone. @param {number} daysAgo */
  const dayStart = (daysAgo) => {
    const now = new Date(app.clock.now());
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  };

  routes.get('overview', () => {
    const { config, services } = app;
    const perStatus = new Map(app.db.all('SELECT status, COUNT(*) AS n FROM orders GROUP BY status')
      .map((row) => [row.status, Number(row.n)]));
    const known = config.orderStages.map(({ key, label }) => ({ key, label, count: perStatus.get(key) ?? 0 }));
    // Orders in stages that no longer exist in the configuration must not vanish from the figures.
    const others = [...perStatus].filter(([key]) => !known.some((stage) => stage.key === key))
      .map(([key, n]) => ({ key, label: statusLabel(app, key), count: n }));
    const seen = "visitors WHERE is_bot = 0 AND visits > 0 AND last_seen >= ?";
    const lastStage = config.orderStages.at(-1)?.key;
    return {
      site: {
        name: config.business.name,
        locale: config.business.locale,
        currency: config.business.currency,
        url: app.publicUrl,
        version: app.version,
        stages: config.orderStages.map(({ key, label }) => ({ key, label })),
        offerings: config.offerings.map(({ key, name }) => ({ key, name })),
      },
      visitors: { today: count(seen, dayStart(0)), last7Days: count(seen, dayStart(6)) },
      conversations: {
        open: count("conversations WHERE status = 'open' AND last_inbound_at IS NOT NULL"),
        pendingHuman: count(`conversations WHERE ${waitsForPerson()}`),
        unread: count('conversations WHERE unread_admin > 0'),
      },
      interests: { new: count("interests WHERE status = 'new'") },
      orders: {
        open: count("orders WHERE status NOT IN ('cancelled', ?)", lastStage),
        byStage: [...known, ...others],
      },
      whatsapp: services.whatsapp.status(),
      ai: services.chat.aiStatus(),
      activity: readActivity(app),
    };
  });
}
