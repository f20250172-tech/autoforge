// @ts-check
/** Customer routes: search, details with timeline, editing, data export and anonymisation (SPEC §5, §9). */
import { isPlainObject, validationError } from '../util.js';
import {
  audit, changedKeys, Fields, found, interestView, notifyOptions, orderView, readId, readListQuery,
} from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const MISSING = 'This customer does not exist.';

/**
 * A visitor id opens that visitor's chat, so an exported file must not contain it; short labels keep the connection
 * between the parts of the export.
 * @param {any} value @param {Map<string, string>} labels @param {string} [parent] key of the surrounding list
 * @returns {any}
 */
function withoutVisitorIds(value, labels, parent = '') {
  if (Array.isArray(value)) return value.map((item) => withoutVisitorIds(item, labels, parent));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    const isId = key === 'visitor_id' || (key === 'id' && parent === 'visitors');
    if (!isId || typeof child !== 'string') return [key, withoutVisitorIds(child, labels, key)];
    if (!labels.has(child)) labels.set(child, `visitor-${labels.size + 1}`);
    return [key, labels.get(child)];
  }));
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  /** @param {number} id */
  const need = (id) => found(app.services.customers.get(id), MISSING);

  routes.get('customers', (ctx) => app.services.customers.find(readListQuery(ctx)));

  routes.get('customers/:id', (ctx) => {
    const customer = need(readId(ctx));
    return {
      customer,
      timeline: app.services.customers.timeline(customer.id),
      interests: app.db.all('SELECT * FROM interests WHERE customer_id = ? ORDER BY id DESC LIMIT 50', customer.id)
        .map(interestView),
      orders: app.db.all('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 50', customer.id)
        .map((order) => orderView(app, order)),
      notify: notifyOptions(app, customer),
    };
  });

  routes.patch('customers/:id', async (ctx) => {
    const current = need(readId(ctx));
    const fields = new Fields(await ctx.readJson());
    const patch = {
      name: fields.text('name', { max: 120 }),
      phone: fields.text('phone', { max: 60 }),
      email: fields.text('email', { max: 254 }),
      notes: fields.text('notes', { max: 4000, multiline: true }),
      waOptIn: fields.bool('waOptIn'),
    };
    fields.done();
    const hasAddress = (patch.phone === undefined ? current.phone : patch.phone) || current.wa_user_id;
    if (patch.waOptIn === true && !hasAddress) {
      throw validationError({ waOptIn: 'Enter a phone number before you record the consent.' });
    }
    const customer = app.services.customers.update(current.id, patch);
    if (changedKeys(patch).length > 0) {
      audit(app, ctx, 'customer.updated', `customer:${customer.id}`, {
        fields: changedKeys(patch), ...(patch.waOptIn === undefined ? {} : { waOptIn: patch.waOptIn }),
      });
    }
    return { customer };
  });

  routes.get('customers/:id/export', (ctx) => {
    const customer = need(readId(ctx));
    const data = withoutVisitorIds(app.services.customers.exportData(customer.id), new Map());
    audit(app, ctx, 'customer.exported', `customer:${customer.id}`);
    ctx.send(200, `${JSON.stringify(data, null, 2)}\n`, 'application/json; charset=utf-8', {
      'Content-Disposition': `attachment; filename="customer-${customer.id}.json"`,
    });
  });

  routes.delete('customers/:id', (ctx) => {
    const { id } = need(readId(ctx));
    const customer = app.services.customers.anonymize(id);
    audit(app, ctx, 'customer.anonymized', `customer:${id}`);
    return { customer };
  });
}
