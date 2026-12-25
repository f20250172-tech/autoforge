// @ts-check
/** Customer routes: search, details with timeline, editing, data export and anonymisation (SPEC §5, §9). */
import { asId } from '../customers.js';
import { validationError } from '../util.js';
import {
  audit, changedKeys, customerCard, Fields, found, interestView, notifyOptions, orderView, readId, readListQuery,
} from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const MISSING = 'This customer does not exist.';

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
      unconfirmed: app.services.customers.unconfirmed(customer),
      linked: app.services.customers.linked(customer.id)
        .map((/** @type {import('../customers.js').Customer} */ other) => customerCard(app, other)),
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
    const data = app.services.customers.exportData(customer.id); // carries labels instead of visitor ids
    audit(app, ctx, 'customer.exported', `customer:${customer.id}`);
    ctx.send(200, `${JSON.stringify(data, null, 2)}\n`, 'application/json; charset=utf-8', {
      'Content-Disposition': `attachment; filename="customer-${customer.id}.json"`,
    });
  });

  routes.post('customers/:id/merge', async (ctx) => {
    const from = need(readId(ctx));
    const { into } = await ctx.readJson();
    if (!Number.isSafeInteger(into) || into <= 0) throw validationError({ into: 'Choose a customer.' });
    const customer = app.services.customers.merge(from.id, need(into).id);
    audit(app, ctx, 'customer.merged', `customer:${customer.id}`, { from: from.id });
    return { customer };
  });

  routes.delete('customers/:id', (ctx) => {
    const { id } = need(readId(ctx));
    /** Linked records and what happens to them. @param {string} name @returns {number[]} */
    const others = (name) => (ctx.query.get(name) ?? '').split(',').filter(Boolean).map((text) => {
      const other = asId(text);
      if (other === null) throw validationError({ [name]: 'Must be a list of customer numbers.' });
      return other;
    });
    const together = others('together');
    const customer = app.services.customers.anonymize(id, { together, keep: others('keep') });
    for (const gone of [...together, id]) audit(app, ctx, 'customer.anonymized', `customer:${gone}`);
    return { customer };
  });
}
