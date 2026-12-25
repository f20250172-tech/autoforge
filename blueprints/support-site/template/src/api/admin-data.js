// @ts-check
/** Taking data out: CSV files for spreadsheets and database backups (SPEC §5, §11). */
import { backupDatabase } from '../backup.js';
import { REQUEST_CONSENT } from '../customers.js';
import { formatCode } from '../orders.js';
import { HttpError } from '../util.js';
import { formatPhone } from '../whatsapp/phone.js';
import { audit, statusLabel } from './admin-util.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../db.js').Row} Row */
/** @typedef {[header: string, read: (row: Row, app: App) => string | number | null]} Column */

/** @param {number} n */
const two = (n) => String(n).padStart(2, '0');

/** Local time in a form every spreadsheet recognises. @param {number | null} ms @returns {string} */
export function csvTime(ms) {
  if (ms === null || ms === undefined) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Spreadsheets run a text that begins like this as a formula. The last four are the full-width forms. */
const FORMULA_START = /^[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/;

/**
 * The same directly after a character at which some program begins a new cell or line, whatever the file says: with a
 * semicolon as separator, as in most of Europe, `hi;=1+1` is two cells. A plain number there stays a number, but only
 * when a semicolon, tab, line break or the end follows: with a decimal comma, `-2,3+cmd` is one cell and a formula.
 */
const FORMULA_INSIDE = /([;,\t\r\n]"*)(?=[=+\-@\uff1d\uff0b\uff0d\uff20])(?![+-]?\d+(?:[.,]\d+)?(?:[;\t\r\n]|$))/g;

/**
 * One cell. Spreadsheets run a text that begins with `=`, `+`, `-` or `@` as a formula, and customers choose these
 * texts; the leading quote keeps them text. The same holds inside a cell after a separator, see FORMULA_INSIDE.
 * @param {unknown} value
 */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const text = String(value);
  const start = FORMULA_START.test(text) ? `'${text}` : text;
  const safe = start.replace(FORMULA_INSIDE, "$1'");
  return /[",\r\n;]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** @param {unknown[][]} rows @returns {string} RFC 4180, with the byte-order mark Excel needs to recognise UTF-8 */
export function toCsv(rows) {
  return `\ufeff${rows.map((row) => `${row.map(csvCell).join(',')}\r\n`).join('')}`;
}

const CUSTOMER = 'c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email';

/** @type {Column[]} */
const CUSTOMER_COLUMNS = [
  ['Customer', (r) => r.customer_name],
  ['Phone', (r) => formatPhone(r.customer_phone)],
  ['E-mail', (r) => r.customer_email],
  // What came with this very request; the customer's record may say something else.
  ['Requested by', (r) => r.contact_name],
  ['Request phone', (r) => formatPhone(r.contact_phone)],
  ['Request e-mail', (r) => r.contact_email],
];

/** @type {Record<string, { sql: string, columns: Column[] }>} */
const EXPORTS = {
  customers: {
    sql: 'SELECT c.*, (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS orders, '
      + `${REQUEST_CONSENT} AS request_consent FROM customers c ORDER BY c.id`,
    columns: [
      ['Number', (r) => r.id],
      ['Name', (r) => r.name],
      ['Phone', (r) => formatPhone(r.phone)],
      ['E-mail', (r) => r.email],
      ['WhatsApp consent', (r) => (r.wa_opt_out_at ? 'stopped' : r.wa_opt_in ? 'yes'
        : r.request_consent ? 'for the request' : 'no')],
      ['Consent since', (r) => csvTime(r.wa_opt_in_at)],
      ['Orders', (r) => r.orders],
      ['Source', (r) => r.source],
      ['Notes', (r) => r.notes],
      ['Created', (r) => csvTime(r.created_at)],
      ['Anonymised', (r) => csvTime(r.anonymized_at)],
    ],
  },
  interests: {
    sql: `SELECT i.*, ${CUSTOMER}, o.code AS order_code FROM interests i JOIN customers c ON c.id = i.customer_id `
      + 'LEFT JOIN orders o ON o.id = i.order_id ORDER BY i.id',
    columns: [
      ['Number', (r) => r.id],
      ['Created', (r) => csvTime(r.created_at)],
      ...CUSTOMER_COLUMNS,
      ['Kind', (r) => r.kind],
      ['Offering', (r) => r.offering_name],
      ['Quantity', (r) => r.quantity],
      ['Message', (r) => r.message],
      ['Status', (r) => r.status],
      ['Source', (r) => r.source_channel],
      ['Order', (r) => (r.order_code ? formatCode(r.order_code) : '')],
      ['Note', (r) => r.note],
    ],
  },
  orders: {
    sql: `SELECT o.*, ${CUSTOMER} FROM orders o JOIN customers c ON c.id = o.customer_id ORDER BY o.id`,
    columns: [
      ['Code', (r) => formatCode(r.code)],
      ['Created', (r) => csvTime(r.created_at)],
      ...CUSTOMER_COLUMNS,
      ['Title', (r) => r.title],
      ['Details', (r) => r.details],
      ['Amount', (r) => r.amount],
      ['Currency', (r) => r.currency],
      ['Status', (r, app) => statusLabel(app, r.status)],
      ['Expected', (r) => csvTime(r.eta).slice(0, 10)],
      ['Updated', (r) => csvTime(r.updated_at)],
    ],
  },
};

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  routes.get('export/:entity.csv', (ctx) => {
    const { entity } = ctx.params;
    if (!Object.hasOwn(EXPORTS, entity)) {
      throw new HttpError(404, `There is no such export. Available: ${Object.keys(EXPORTS).join(', ')}.`);
    }
    const { sql, columns } = EXPORTS[entity];
    const rows = app.db.all(sql).map((row) => columns.map(([, read]) => read(row, app)));
    audit(app, ctx, 'data.exported', entity, { rows: rows.length });
    ctx.send(200, toCsv([columns.map(([header]) => header), ...rows]), 'text/csv; charset=utf-8', {
      'Content-Disposition': `attachment; filename="${entity}-${csvTime(app.clock.now()).slice(0, 10)}.csv"`,
    });
  });

  routes.post('backup', async (ctx) => {
    if (app.dataDir === null) {
      throw new HttpError(409, 'This site keeps its data in memory only, so there is nothing to back up.');
    }
    const { name, size } = await backupDatabase({ dataDir: app.dataDir, now: app.clock.now });
    audit(app, ctx, 'backup.created', name, { size });
    return { file: name, size };
  });
}
