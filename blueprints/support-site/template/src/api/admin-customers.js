// @ts-check
/** Customer routes: search, details with timeline, editing, data export and anonymisation (SPEC §5, §9). */
import { asId } from '../customers.js';
import { HttpError, validationError } from '../util.js';
import {
  addressFacts, askBack, audit, changedKeys, customerCard, Fields, found, interestView, notifyOptions, orderView, readId, readListQuery,
} from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const MISSING = 'This customer does not exist.';

/** Linked records on the page and in the dialog; for all others there is one choice. */
export const LINKED_SHOWN = 10;
const REST = Object.freeze(['together', 'strip', 'keep']);

/** @param {number} n @param {string} one @param {string} [many] */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * "2 orders of customer #2 also use the old number".
 * @param {import('../customers.js').OpenRequest[]} requests
 */
function followQuestion(requests) {
  /** @param {'order' | 'interest'} type */
  const count = (type) => requests.filter((request) => request.type === type).length;
  const what = [count('order') && plural(count('order'), 'order'), count('interest') && plural(count('interest'), 'lead')]
    .filter(Boolean).join(' and ');
  const whose = [...new Set(requests.map((request) => `#${request.customer_id}`))];
  const kinds = new Set(requests.map((request) => request.kind));
  const old = kinds.size > 1 ? 'the old number or e-mail address'
    : kinds.has('phone') ? 'the old number' : 'the old e-mail address';
  return `${what} of customer ${whose.join(', ')} also ${requests.length === 1 ? 'uses' : 'use'} ${old}. `
    + `Change ${requests.length === 1 ? 'it' : 'them'}, too?`;
}

/** Names one address of an open request. @param {import('../customers.js').OpenRequest} request */
const keyOf = ({ type, id, kind }) => `${type}:${id}:${kind}`;

/**
 * Whether open requests that carry a corrected address follow the correction. Only those follow that the owner was shown:
 * the answer names them, and when others have come or gone since, the owner is asked again.
 * @param {import('../customers.js').OpenRequest[]} requests as they are now
 * @param {unknown} answer undefined: not asked yet; false: none; else the `key` of every request that was listed
 * @returns {boolean}
 */
function mayFollow(requests, answer) {
  if (answer !== undefined && answer !== false
    && !(Array.isArray(answer) && answer.every((one) => typeof one === 'string'))) {
    throw validationError({ follow: 'Must be false, or the list of the requests that were shown.' });
  }
  if (requests.length === 0 || answer === false) return false;
  const now = requests.map((request) => ({ ...request, key: keyOf(request) }));
  const seen = new Set(answer);
  if (seen.size !== now.length || now.some(({ key }) => !seen.has(key))) {
    throw askBack('requests_elsewhere', `${answer === undefined ? '' : 'The list has changed. '}${followQuestion(requests)}`,
      { requests: now });
  }
  return true;
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  /** @param {number} id */
  const need = (id) => found(app.services.customers.get(id), MISSING);

  routes.get('customers', (ctx) => app.services.customers.find(readListQuery(ctx)));

  routes.get('customers/:id', (ctx) => {
    const customer = need(readId(ctx));
    const { customers } = app.services;
    return {
      customer,
      timeline: app.services.customers.timeline(customer.id),
      interests: app.db.all('SELECT * FROM interests WHERE customer_id = ? ORDER BY id DESC LIMIT 50', customer.id)
        .map(interestView),
      orders: app.db.all('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 50', customer.id)
        .map((order) => orderView(app, order)),
      notify: notifyOptions(app, customer),
      unconfirmed: app.services.customers.unconfirmed(customer),
      ...addressFacts(app, customer),
      stops: customers.stopsOf(customer.id),
      linked: customers.linked(customer.id, { limit: LINKED_SHOWN })
        .map((/** @type {any} */ other) => ({ ...customerCard(app, other), link: other.link })),
      // `total`: all linked records. `unlisted`: forms that named addresses of two customers after the 20th link.
      linkCount: customers.linkCount(customer.id),
    };
  });

  routes.patch('customers/:id', async (ctx) => {
    const current = need(readId(ctx));
    const body = await ctx.readJson();
    const fields = new Fields(body);
    const patch = {
      name: fields.text('name', { max: 120 }),
      phone: fields.text('phone', { max: 60 }),
      email: fields.text('email', { max: 254 }),
      notes: fields.text('notes', { max: 4000, multiline: true }),
      waOptIn: fields.bool('waOptIn'),
      waStop: fields.bool('waStop'),
    };
    const clearStop = fields.bool('clearStop') === true;
    fields.done();
    const hasAddress = (patch.phone === undefined ? current.phone : patch.phone) || current.wa_user_id;
    if (patch.waOptIn === true && !hasAddress) {
      throw validationError({ waOptIn: 'Enter a phone number before you record the consent.' });
    }
    const { customers } = app.services;
    // The person said "stop". Only the person's "start" or a deliberate decision of the owner ends that.
    const isStopped = patch.waOptIn === true && customers.wouldClearStop(current.id, patch);
    if (isStopped && !clearStop) {
      throw askBack('stopped', 'This person asked not to get WhatsApp messages. Switch them on again only when the '
        + 'person has told you so.', { stops: customers.stopsOf(current.id) });
    }
    const followers = customers.followers(current.id, patch);
    const follow = mayFollow(followers, body.follow);
    const customer = customers.update(current.id, patch, { follow });
    if (changedKeys(patch).length > 0) {
      audit(app, ctx, 'customer.updated', `customer:${customer.id}`, {
        fields: changedKeys(patch), ...(patch.waOptIn === undefined ? {} : { waOptIn: patch.waOptIn }),
        ...(followers.length > 0 ? { follow, requests: followers.length } : {}),
      });
    }
    if (isStopped) audit(app, ctx, 'customer.stop_cleared', `customer:${customer.id}`);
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
    const { into, follow: answer } = await ctx.readJson();
    if (!Number.isSafeInteger(into) || into <= 0) throw validationError({ into: 'Choose a customer.' });
    const { customers } = app.services;
    // One person now: what the remaining record gave up earlier is given up for these requests as well.
    const followers = customers.mergeFollowers(from.id, need(into).id);
    const follow = mayFollow(followers, answer);
    const customer = customers.merge(from.id, into, { follow });
    audit(app, ctx, 'customer.merged', `customer:${customer.id}`, { from: from.id,
      ...(followers.length > 0 ? { follow, requests: followers.length } : {}) });
    return { customer };
  });

  routes.delete('customers/:id', async (ctx) => {
    const { id } = need(readId(ctx));
    const { customers } = app.services;
    /** Linked records and what happens to them. @param {string} name @returns {number[]} */
    const others = (name) => (ctx.query.get(name) ?? '').split(',').filter(Boolean).map((text) => {
      const other = asId(text);
      if (other === null) throw validationError({ [name]: 'Must be a list of customer numbers.' });
      return other;
    });
    const together = others('together');
    const keep = others('keep');
    const named = new Set([...together, ...keep, ...others('strip')]);
    // One choice for all linked records that are not named. Without it their requests lose this person's addresses.
    const rest = ctx.query.get('rest') || 'strip';
    if (!REST.includes(rest)) throw validationError({ rest: `Must be one of: ${REST.join(', ')}.` });
    const seen = ctx.query.get('total');
    if (seen && Number(seen) !== customers.linkCount(id).total) {
      throw new HttpError(409, 'The list of records that are possibly the same person has changed. Please check it again.',
        { code: 'links_changed' });
    }
    /** @type {number[]} all of them, not only those a page shows */
    const linked = customers.linked(id).map((/** @type {any} */ other) => other.id);
    // Checked before anything is deleted.
    if ([...named].some((other) => !linked.includes(other))) {
      throw validationError({ together: 'Only customers that are listed as possibly the same person.' });
    }
    const remaining = linked.filter((other) => !named.has(other));
    if (rest === 'keep') keep.push(...remaining);
    /** @type {number[]} */
    const gone = [];
    // One at a time, with a pause for everybody else: a stranger can cause many such records.
    for (const other of rest === 'together' ? remaining : []) {
      customers.anonymize(other, { keep, of: id });
      gone.push(other);
      await new Promise((resolve) => setImmediate(resolve));
    }
    const customer = customers.anonymize(id, { together, keep });
    for (const one of [...gone, ...together, id]) audit(app, ctx, 'customer.anonymized', `customer:${one}`);
    return { customer };
  });
}
