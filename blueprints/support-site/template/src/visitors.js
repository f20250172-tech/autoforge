// @ts-check
/**
 * Visitor identification and page views (SPEC §4 "visitors").
 *
 * A visitor is created the first time a browser needs an identity (`identify`), but counts as "new" only when its
 * first page view arrives (`recordVisit`), whichever request comes first. Owns the tables visitors and page_views.
 */
import { cleanText, paging } from './customers.js';
import { parseCookies, setCookie } from './http/security.js';
import { isPlainObject, newId, safeJsonParse } from './util.js';

/** @typedef {import('./app.js').App} App */
/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

/**
 * @typedef {{ id: string, first_seen: number, last_seen: number, visits: number, landing_path: string,
 *   referrer: string, utm: Record<string, string>, ua: string, ip_hash: string,
 *   ip_wide_hash: string, is_bot: number,
 *   customer_id: number | null }} Visitor row of `visitors` with `utm` parsed
 * @typedef {{ path?: unknown, referrer?: unknown, utm?: unknown }} Visit
 *
 * @typedef {object} VisitorService
 * @property {(req: IncomingMessage, res: ServerResponse) => Visitor} identify  call it before the response starts
 * @property {(visitor: { id: string }, visit?: Visit) => { isNew: boolean }} recordVisit
 * @property {(id: string) => Visitor | null} get
 * @property {(options?: { limit?: unknown, offset?: unknown }) => { items: Visitor[], total: number }} list
 *   most recently seen first
 * @property {(visitorId: string, customerId: number | null) => Visitor | null} linkCustomer
 *   does nothing when the visitor belongs to another customer already, or when the customer's details were typed by
 *   somebody who did not prove to be that person (`customer_claims`); null removes the link
 * @property {(keep?: number) => number} prunePageViews   returns the number of deleted rows
 */

export const VISITOR_COOKIE = 'vid';

/** Rows kept in `page_views`. */
export const PAGE_VIEWS_KEEP = 50_000;

const COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A page view after this much inactivity starts another visit. */
const VISIT_GAP_MS = 30 * 60 * 1000;

const MAX_URL = 500;
const MAX_UA = 300;
const MAX_UTM = 100;
const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'];

/**
 * Crawlers, link previews, monitoring, headless browsers and HTTP libraries. "Cubot" is a phone brand. Names such as
 * WhatsApp/ are only the preview fetcher: people who open a link inside those apps have a normal browser signature.
 */
const BOT_UA = new RegExp([
  '(?<!cu)bot(?![a-z])', 'crawl', 'spider', 'slurp', 'scrap(?:er|y)', 'archiver', 'headless', 'phantomjs', 'lighthouse',
  'facebookexternalhit', 'facebookcatalog', 'meta-external', '^whatsapp/', 'bingpreview', 'google-inspectiontool',
  'googleother', 'google favicon', 'mediapartners', 'feedfetcher', 'embedly', 'quora link preview', 'skypeuripreview',
  'uptime', 'pingdom', 'statuscake', 'site24x7', 'monitor', 'gtmetrix', 'pagespeed', 'datadog', 'newrelic',
  'healthcheck', 'kube-probe', 'nagios', 'check_http', 'zabbix', 'blackbox', 'better ?stack',
  '^(?:curl|wget|python|go-http-client|java|okhttp|axios|node|undici|got|libwww|ruby|php|perl|apache-httpclient'
    + '|postmanruntime|insomnia|httpie|guzzle|aiohttp|httpx|masscan|zgrab|nmap)(?![a-z])',
].join('|'), 'i');

/** @param {unknown} userAgent @returns {boolean} whether this is a program rather than a person; empty counts as one */
export function isBotUserAgent(userAgent) {
  const ua = typeof userAgent === 'string' ? userAgent.trim() : '';
  return ua === '' || BOT_UA.test(ua);
}

/**
 * Address without query and fragment, which may carry personal data (`?email=…`) and say nothing useful here.
 * @param {unknown} value
 */
function cleanUrl(value) {
  return cleanText(cleanText(value, 8000).replace(/[?#].*$/s, ''), MAX_URL);
}

/** Accepts `{ source }` as well as `{ utm_source }`. @param {unknown} utm @returns {Record<string, string>} */
function cleanUtm(utm) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!isPlainObject(utm)) return out;
  for (const key of UTM_KEYS) {
    const value = cleanText(utm[key] ?? utm[`utm_${key}`], MAX_UTM);
    if (value) out[key] = value;
  }
  return out;
}

/** @param {App} app @returns {VisitorService} */
function createVisitorService(app) {
  const { db, clock, bus } = app;

  /**
   * One request may ask for its visitor several times, but the browser learns the new cookie only afterwards.
   * @type {WeakMap<IncomingMessage, string>}
   */
  const identified = new WeakMap();

  /** @param {import('./db.js').Row} row @returns {Visitor} */
  const toVisitor = (row) => /** @type {any} */ ({ ...row, utm: safeJsonParse(row.utm, {}) });

  /** @param {unknown} id @returns {Visitor | null} */
  const get = (id) => {
    if (typeof id !== 'string') return null;
    const row = db.get('SELECT * FROM visitors WHERE id = ?', id);
    return row ? toVisitor(row) : null;
  };

  return {
    identify(req, res) {
      const now = clock.now();
      const { secure, ipHash, ipWideHash } = app.requestInfo(req);
      const cookie = { maxAgeSec: COOKIE_MAX_AGE_SEC, httpOnly: true, sameSite: /** @type {const} */ ('Lax'), secure };
      const sent = identified.get(req) ?? parseCookies(req.headers.cookie)[VISITOR_COOKIE];
      const known = /^[0-9a-f]{32}$/.test(sent ?? '') ? get(sent) : null;
      if (known) {
        // Renewed now and then, so that a regular visitor does not become a stranger after a year.
        if (!identified.has(req) && now - known.last_seen > DAY_MS) setCookie(res, VISITOR_COOKIE, known.id, cookie);
        identified.set(req, known.id);
        return known;
      }
      // An id we did not issue is never adopted: somebody else may have planted it.
      const id = newId();
      const ua = cleanText(req.headers['user-agent'], MAX_UA);
      setCookie(res, VISITOR_COOKIE, id, cookie);
      db.run(
        'INSERT INTO visitors (id, first_seen, last_seen, ua, ip_hash, ip_wide_hash, is_bot) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, now, now, ua, ipHash, ipWideHash ?? '', isBotUserAgent(req.headers['user-agent']),
      );
      identified.set(req, id);
      return /** @type {Visitor} */ (get(id));
    },

    recordVisit(visitor, visit = {}) {
      const now = clock.now();
      const page = cleanUrl(visit.path) || '/';
      const referrer = cleanUrl(visit.referrer);
      const isNew = db.tx(() => {
        const row = get(visitor.id);
        if (!row) return false; // deleted between two requests
        const first = row.visits === 0;
        if (first) {
          db.run(
            'UPDATE visitors SET landing_path = ?, referrer = ?, utm = ? WHERE id = ?',
            page, referrer, JSON.stringify(cleanUtm(visit.utm)), row.id,
          );
        }
        db.run(
          'UPDATE visitors SET visits = visits + ?, last_seen = max(last_seen, ?) WHERE id = ?',
          first || now - row.last_seen >= VISIT_GAP_MS, now, row.id,
        );
        db.run(
          'INSERT INTO page_views (visitor_id, path, referrer, ts) VALUES (?, ?, ?, ?)',
          row.id, page, referrer, now,
        );
        return first;
      });
      if (isNew) {
        const fresh = /** @type {Visitor} */ (get(visitor.id));
        if (!fresh.is_bot) bus.emit('visitor.new', { visitor: fresh });
      }
      return { isNew };
    },

    get,

    list(options = {}) {
      const { limit, offset } = paging(options);
      const rows = db.all('SELECT * FROM visitors ORDER BY last_seen DESC, id LIMIT ? OFFSET ?', limit, offset);
      return { items: rows.map(toVisitor), total: Number(db.get('SELECT COUNT(*) AS n FROM visitors')?.n) };
    },

    linkCustomer(visitorId, customerId) {
      if (customerId === null) {
        db.run('UPDATE visitors SET customer_id = NULL WHERE id = ?', visitorId);
        return get(visitorId);
      }
      // Whoever only typed the address of a customer may be a stranger, whose visits and chats must not end up in that
      // customer's record. A browser that belongs to somebody stays with them, also when they mention another person.
      db.run(
        'UPDATE visitors SET customer_id = :customerId WHERE id = :visitorId '
          + 'AND NOT EXISTS (SELECT 1 FROM customer_claims WHERE customer_id = :customerId) '
          + 'AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = visitors.customer_id AND c.anonymized_at IS NULL)',
        { visitorId, customerId },
      );
      return get(visitorId);
    },

    prunePageViews(keep = PAGE_VIEWS_KEEP) {
      return db.run(
        'DELETE FROM page_views WHERE id <= (SELECT id FROM page_views ORDER BY id DESC LIMIT 1 OFFSET ?)',
        keep,
      ).changes;
    },
  };
}

/**
 * Attaches `app.services.visitors`.
 * @param {App} app
 */
export function install(app) {
  const visitors = createVisitorService(app);
  app.services.visitors = visitors;
  app.jobs.every('visitors.prune', DAY_MS, () => visitors.prunePageViews());
  // Free hosts restart sites more often than once a day, so the daily timer alone might never fire.
  app.onStart(() => void visitors.prunePageViews());
}
