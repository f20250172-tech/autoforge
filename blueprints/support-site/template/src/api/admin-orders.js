// @ts-check
/** Lead and order routes (SPEC §5). */
import { formatCode, INTEREST_STATUSES } from '../orders.js';
import { HttpError, isPlainObject, validationError } from '../util.js';
import {
  audit, changedKeys, Fields, found, interestView, notifyOptions, orderView, readId, readListQuery, statusLabel,
} from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const MAX_AMOUNT = 1e12;
const MAX_TIME = 8.64e15; // largest time a Date can hold

/** @param {Fields} fields the fields that new and existing orders share */
const readOrderFields = (fields) => ({
  details: fields.text('details', { max: 4000, multiline: true }),
  amount: fields.number('amount', { min: 0, max: MAX_AMOUNT, hint: 'Enter an amount of 0 or more.' }),
  eta: fields.number('eta', { min: 1, max: MAX_TIME, integer: true, hint: 'Choose a valid date.' }),
});

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  /** @param {number} id */
  const needInterest = (id) => found(app.services.orders.getInterest(id), 'This enquiry does not exist.');
  /** @param {number} id */
  const needOrder = (id) => found(app.services.orders.getOrder(id), 'This order does not exist.');

  /** @param {any} interest */
  const interestDetail = (interest) => {
    const order = interest.order_id ? app.services.orders.getOrder(interest.order_id) : null;
    const customer = app.services.customers.get(interest.customer_id);
    return {
      interest: interestView({ ...interest, order_code: order?.code ?? null }),
      customer,
      notify: notifyOptions(app, customer, { record: interest, noun: 'enquiry' }),
    };
  };

  /** @param {any} order */
  const orderDetail = (order) => {
    const customer = app.services.customers.get(order.customer_id);
    const code = formatCode(order.code);
    return {
      order: orderView(app, order),
      customer,
      events: app.services.orders.listEvents(order.id)
        .map((/** @type {any} */ event) => ({ ...event, status_label: statusLabel(app, event.status) })),
      stages: app.services.orders.publicTracking(order.code).stages,
      trackingUrl: `${app.publicUrl}/track?code=${code}`,
      notify: notifyOptions(app, customer, { record: order }),
    };
  };

  /* ---------------------------------------------------------------------------------------- leads */

  routes.get('interests', (ctx) => {
    const { items, total } = app.services.orders.listInterests(readListQuery(ctx, { status: INTEREST_STATUSES }));
    return { items: items.map(interestView), total };
  });

  routes.get('interests/:id', (ctx) => interestDetail(needInterest(readId(ctx))));

  routes.patch('interests/:id', async (ctx) => {
    const { id } = needInterest(readId(ctx));
    const fields = new Fields(await ctx.readJson());
    const patch = {
      status: fields.choice('status', INTEREST_STATUSES),
      note: fields.text('note', { max: 4000, multiline: true }),
    };
    fields.done();
    const interest = app.services.orders.updateInterest(id, patch);
    if (changedKeys(patch).length > 0) {
      audit(app, ctx, 'interest.updated', `interest:${id}`, {
        fields: changedKeys(patch), ...(patch.status ? { status: patch.status } : {}),
      });
    }
    return interestDetail(interest);
  });

  routes.post('interests/:id/convert', async (ctx) => {
    const interest = needInterest(readId(ctx));
    const fields = new Fields(await ctx.readJson({ allowEmpty: true }));
    const title = fields.text('title', { max: 200, required: fields.has('title') ? 'Enter a title.' : false });
    const rest = readOrderFields(fields);
    fields.done();
    const order = app.services.orders.createOrder({
      customerId: interest.customer_id,
      interestId: interest.id,
      title: title ?? (interest.offering_name || 'Custom order'),
      details: rest.details
        ?? [interest.quantity ? `Quantity: ${interest.quantity}` : '', interest.message].filter(Boolean).join('\n'),
      amount: rest.amount,
      eta: rest.eta,
      by: 'admin',
    });
    audit(app, ctx, 'interest.converted', `interest:${interest.id}`, { order: order.id });
    return orderDetail(order);
  });

  /* --------------------------------------------------------------------------------------- orders */

  routes.get('orders', (ctx) => {
    const used = app.db.all('SELECT DISTINCT status FROM orders').map((row) => row.status);
    const statuses = [...new Set([...app.config.orderStages.map((stage) => stage.key), 'cancelled', ...used])];
    const { items, total } = app.services.orders.listOrders(readListQuery(ctx, { status: statuses }));
    return { items: items.map((/** @type {any} */ order) => orderView(app, order)), total };
  });

  /**
   * The customer of a new order: an existing one by id, or contact details, which find or create one.
   * @param {Record<string, any>} body @returns {number}
   */
  const readCustomer = (body) => {
    if (body.customer === undefined) {
      const customer = Number.isSafeInteger(body.customerId) ? app.services.customers.get(body.customerId) : null;
      if (!customer) throw validationError({ customerId: 'Choose a customer.' });
      if (customer.anonymized_at) throw validationError({ customerId: 'The data of this customer was deleted.' });
      return customer.id;
    }
    if (!isPlainObject(body.customer)) throw validationError({ customer: 'Must be an object.' });
    const fields = new Fields(body.customer);
    const contact = {
      name: fields.text('name', { max: 120, required: 'Enter a name.' }),
      phone: fields.text('phone', { max: 60 }),
      email: fields.text('email', { max: 254 }),
      waOptIn: fields.bool('waOptIn'),
    };
    if (contact.waOptIn && !contact.phone) fields.problems.waOptIn = 'Enter a phone number for WhatsApp messages.';
    fields.done();
    // The owner states who the customer is: this may complete a record that exists.
    return app.services.customers.upsertByContact({ ...contact, source: 'admin' }, { trusted: true }).id;
  };

  routes.post('orders', async (ctx) => {
    const body = await ctx.readJson();
    const fields = new Fields(body);
    const title = fields.text('title', { max: 200, required: 'Enter a title.' });
    const rest = readOrderFields(fields);
    // Everything else is checked first, so that a mistake there does not leave a customer without an order behind.
    fields.done();
    const order = app.services.orders.createOrder({ customerId: readCustomer(body), title, ...rest, by: 'admin' });
    audit(app, ctx, 'order.created', `order:${order.id}`);
    return orderDetail(order);
  });

  routes.get('orders/:id', (ctx) => orderDetail(needOrder(readId(ctx))));

  routes.patch('orders/:id', async (ctx) => {
    const { id, contact_bound: wasBound } = needOrder(readId(ctx));
    const body = await ctx.readJson();
    const fields = new Fields(body);
    if (fields.has('status')) fields.problems.status = 'Use “Move to stage” to change the status.';
    const patch = {
      title: fields.text('title', { max: 200, required: fields.has('title') ? 'Enter a title.' : false }),
      ...readOrderFields(fields),
    };
    const contactBound = fields.bool('contactBound');
    if (contactBound === true) fields.problems.contactBound = 'An order can only be released, not bound again.';
    fields.done();
    const order = app.services.orders.updateOrder(id, { ...patch, contactBound });
    if (changedKeys(patch).length > 0) {
      audit(app, ctx, 'order.updated', `order:${id}`, { fields: changedKeys(patch) });
    }
    if (contactBound === false && wasBound) audit(app, ctx, 'order.contact_released', `order:${id}`);
    return orderDetail(order);
  });

  routes.post('orders/:id/status', async (ctx) => {
    const before = needOrder(readId(ctx));
    const fields = new Fields(await ctx.readJson());
    const stages = [...app.config.orderStages.map((stage) => stage.key), 'cancelled'];
    const status = fields.choice('status', stages, { required: true });
    const note = fields.text('note', { max: 1000, multiline: true });
    const notifyCustomer = fields.bool('notifyCustomer') ?? true;
    fields.done();
    if (status === before.status && !note) {
      throw new HttpError(409, `The order is already in the stage “${statusLabel(app, status)}”.`);
    }
    const order = app.services.orders.setStatus(before.id, status, { note, notifyCustomer, by: 'admin' });
    audit(app, ctx, 'order.status', `order:${order.id}`, { from: before.status, to: status, notifyCustomer });
    return orderDetail(order);
  });
}
