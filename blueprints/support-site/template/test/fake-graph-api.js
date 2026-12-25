// @ts-check
/**
 * Test doubles for the WhatsApp tests: a local stand-in for Meta's Graph API, signed webhook notifications, and small
 * fakes of the neighbouring services.
 *
 *   const graph = await startFakeGraph();   t.after(graph.close);
 *   const site = await startTestApp({ clock: true, fetch: globalThis.fetch, env: graph.env });
 *   graph.fail(131026, 'Message undeliverable.');          // the next request gets this error
 *   await postNotification(site, notification({ messages: [textMessage({ from: '4915123456789', body: 'Hi' })] }));
 */
import { createHmac } from 'node:crypto';
import http from 'node:http';

export const APP_SECRET = 'app-secret-of-the-tests';
export const VERIFY_TOKEN = 'verify-token-of-the-tests';
export const ACCESS_TOKEN = 'EAAG-test-access-token';
export const PHONE_NUMBER_ID = '106540352242922';

/** @typedef {{ status: number, body: unknown }} Reply */
/** @typedef {{ method: string, path: string, headers: http.IncomingHttpHeaders, body: any }} GraphRequest */

/** Error answer in the documented shape. @param {number} code @param {string} [details] @param {number} [status] */
export function graphError(code, details = 'Details from Meta.', status = 400) {
  return {
    status,
    body: {
      error: {
        message: `(#${code}) Something failed`,
        type: 'OAuthException',
        code,
        error_data: { messaging_product: 'whatsapp', details },
        fbtrace_id: 'Az8or2yhqkZfEZ-_4Qn_Bam',
      },
    },
  };
}

/** Fake of `POST /<version>/<phone number id>/messages` on a free local port. */
export async function startFakeGraph() {
  /** @type {GraphRequest[]} */
  const requests = [];
  /** Answers for the next requests; without one the request succeeds. @type {(Reply | 'drop')[]} */
  const script = [];
  let count = 0;

  /** @param {any} body @returns {Reply} */
  const succeed = (body) => {
    if (body?.status === 'read') return { status: 200, body: { success: true } };
    if (!body?.to && !body?.recipient) return graphError(100, 'The parameter to is required.');
    const contact = body.to
      ? { input: body.to, wa_id: String(body.to).replace(/\D/g, '') }
      : { input: body.recipient, user_id: body.recipient };
    const id = `wamid.OUT${++count}`;
    return { status: 200, body: { messaging_product: 'whatsapp', contacts: [contact], messages: [{ id }] } };
  };

  const server = http.createServer(async (req, res) => {
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = text ? JSON.parse(text) : null;
    requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
    // Read receipts are a side channel; scripted answers are meant for messages.
    const reply = (body?.status === 'read' ? undefined : script.shift()) ?? succeed(body);
    if (reply === 'drop') {
      req.socket.destroy();
      return;
    }
    const isText = typeof reply.body === 'string';
    res.writeHead(reply.status, { 'content-type': isText ? 'text/html' : 'application/json' });
    res.end(isText ? reply.body : JSON.stringify(reply.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    requests,
    /** Only the messages, without read receipts. */
    messages: () => requests.map((r) => r.body).filter((body) => body?.type),
    /** Read receipts and typing indicators. */
    receipts: () => requests.map((r) => r.body).filter((body) => body?.status === 'read'),
    /** @param {...(Reply | 'drop')} replies `drop` cuts the connection */
    script: (...replies) => void script.push(...replies),
    /** @param {number} code @param {string} [details] @param {number} [status] */
    fail: (code, details, status) => void script.push(graphError(code, details, status)),
    /** Settings that select the cloud driver and point it here. */
    env: {
      WHATSAPP_DRIVER: 'cloud',
      WA_CLOUD_API_BASE: url,
      WA_CLOUD_PHONE_NUMBER_ID: PHONE_NUMBER_ID,
      WA_CLOUD_ACCESS_TOKEN: ACCESS_TOKEN,
      WA_CLOUD_APP_SECRET: APP_SECRET,
      WA_CLOUD_VERIFY_TOKEN: VERIFY_TOKEN,
    },
    close: () => new Promise((resolve) => {
      server.close(() => resolve(undefined));
      server.closeAllConnections();
    }),
  };
}

// ---- webhook notifications -------------------------------------------------------------------------------------

let nextId = 0;

/**
 * @typedef {{ from?: string, userId?: string, id?: string, at?: number, name?: string }} Sender
 *   `at`: epoch milliseconds
 * @typedef {{ message: Record<string, any>, contact: Record<string, any> }} Inbound
 */

/** @param {Sender} sender @param {Record<string, any>} content @returns {Inbound} */
function inbound({ from, userId, id = `wamid.IN${++nextId}`, at = 1_700_000_000_000, name = 'Ann' }, content) {
  // Meta leaves the fields out; it does not send empty strings.
  return {
    message: {
      ...(from ? { from } : {}),
      ...(userId ? { from_user_id: userId } : {}),
      id,
      timestamp: String(Math.floor(at / 1000)),
      ...content,
    },
    contact: {
      profile: { name }, ...(from ? { wa_id: from } : {}), ...(userId ? { user_id: userId } : {}),
    },
  };
}

/** @param {Sender & { body: string }} input */
export const textMessage = ({ body, ...sender }) => inbound(sender, { type: 'text', text: { body } });

/** @param {Sender & { title: string }} input the person pressed a reply button */
export const buttonMessage = ({ title, ...sender }) => inbound(sender, {
  type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'choice', title } },
});

/** @param {Sender & { type: string, content?: Record<string, any> }} input image, audio, location … */
export const mediaMessage = ({ type, content = { id: '1' }, ...sender }) => inbound(sender, { type, [type]: content });

/** @param {string} id @param {string} status @param {{ code: number, details: string }} [error] */
export const statusUpdate = (id, status, error) => ({
  id,
  status,
  timestamp: '1700000000',
  recipient_id: '4915123456789',
  ...(error ? {
    errors: [{ code: error.code, title: 'Failed', message: 'Failed', error_data: { details: error.details } }],
  } : {}),
});

/** One `changes[]` entry. @param {{ messages?: Inbound[], statuses?: any[], field?: string }} content */
export function change({ messages = [], statuses = [], field = 'messages' }) {
  return {
    field,
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '15550783881', phone_number_id: PHONE_NUMBER_ID },
      ...(messages.length > 0
        ? { contacts: messages.map((m) => m.contact), messages: messages.map((m) => m.message) } : {}),
      ...(statuses.length > 0 ? { statuses } : {}),
    },
  };
}

/** Complete notification. @param {...Parameters<typeof change>[0]} changes */
export function notification(...changes) {
  return { object: 'whatsapp_business_account', entry: [{ id: '102290129340398', changes: changes.map(change) }] };
}

/** @param {string | Uint8Array} raw @param {string} [secret] value of `X-Hub-Signature-256` */
export const sign = (raw, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

/**
 * Deliver a signed notification the way Meta does.
 * @param {Pick<import('./helpers.js').TestSite, 'request'>} site @param {unknown} payload
 */
export function postNotification(site, payload) {
  const raw = JSON.stringify(payload);
  return site.request('POST', '/webhooks/whatsapp', {
    body: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw) },
  });
}

// ---- neighbouring services ---------------------------------------------------------------------------------------

/**
 * Replace customers, orders, chat and notify with recorders that write just enough rows for foreign keys.
 * @param {import('../src/app.js').App} app
 */
export function installFakeServices(app) {
  const { db, clock, services } = app;
  /** @param {unknown} phone */
  const digits = (phone) => String(phone ?? '').replace(/\D/g, '');
  /** @param {number} id */
  const customer = (id) => db.get('SELECT * FROM customers WHERE id = ?', id) ?? null;
  /** @param {number} id */
  const conversation = (id) => db.get('SELECT * FROM conversations WHERE id = ?', id) ?? null;

  const calls = {
    /** @type {any[]} */ chat: [],
    /** @type {any[]} */ admin: [],
    /** @type {string[]} */ commands: [],
  };
  const fakes = {
    calls,
    /** What the chat engine answers. @type {(input: any) => string | null | Promise<string | null>} */
    answer: () => null,
    /** What the owner commands answer. @type {(text: string) => string | null} */
    command: () => null,

    /** @param {Record<string, any>} values */
    addCustomer({ name = '', phone = null, email = null, optIn = 0, source = 'web_form', userId = null } = {}) {
      const now = clock.now();
      return db.run(
        'INSERT INTO customers (name, phone, wa_user_id, email, wa_opt_in, source, created_at, updated_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)', name, phone, userId, email, optIn, source, now, now,
      ).lastInsertRowid;
    },
    /** @param {number} customerId @param {string} code */
    addOrder(customerId, code) {
      return db.run(
        "INSERT INTO orders (code, customer_id, title, currency, status, created_at, updated_at) VALUES (?, ?, 'x', "
          + "'USD', 'received', 1, 1)", code, customerId,
      ).lastInsertRowid;
    },
    customer,
    conversation,
    customers: () => db.all('SELECT * FROM customers ORDER BY id'),
    conversations: () => db.all('SELECT * FROM conversations ORDER BY id'),
  };

  services.customers = {
    get: customer,
    getByPhone: (/** @type {string} */ phone) => (
      db.get('SELECT * FROM customers WHERE phone = ?', digits(phone)) ?? null
    ),
    update(/** @type {number} */ id, /** @type {any} */ patch) {
      if ('phone' in patch) db.run('UPDATE customers SET phone = ? WHERE id = ?', digits(patch.phone) || null, id);
      return customer(id);
    },
    upsertByContact(/** @type {any} */ { phone, name, waUserId, waOptIn, source }) {
      const found = (phone && services.customers.getByPhone(phone))
        || (waUserId && db.get('SELECT * FROM customers WHERE wa_user_id = ?', waUserId));
      if (!phone && !waUserId) throw new Error('no contact');
      const id = found ? found.id : fakes.addCustomer({ phone: digits(phone) || null, source, userId: waUserId });
      if (name && !found?.name) db.run('UPDATE customers SET name = ? WHERE id = ?', name, id);
      if (waOptIn) db.run('UPDATE customers SET wa_opt_in = 1 WHERE id = ?', id);
      return customer(id);
    },
  };
  services.orders = {
    getOrderByCode: (/** @type {string} */ code) => db.get('SELECT * FROM orders WHERE code = ?', code) ?? null,
  };
  services.chat = {
    getOrCreateWhatsappConversation(/** @type {any} */ { phone = null, userId = null }) {
      const found = db.get('SELECT * FROM conversations WHERE wa_phone = ? OR wa_user_id = ?', phone, userId);
      if (found) return found;
      return conversation(db.run(
        'INSERT INTO conversations (channel, wa_phone, wa_user_id, created_at, updated_at) '
          + "VALUES ('whatsapp', ?, ?, 1, 1)",
        phone, userId,
      ).lastInsertRowid);
    },
    async handleInbound(/** @type {any} */ input) {
      calls.chat.push(input);
      const text = await fakes.answer(input);
      const row = conversation(input.conversationId);
      if (text) {
        services.whatsapp.enqueue({
          to: row?.wa_phone ?? undefined, userId: row?.wa_user_id ?? undefined, text, purpose: 'chat_reply',
          conversationId: input.conversationId,
        });
      }
    },
    // Like the real one: storing an admin message also delivers it.
    async sendAdminMessage(/** @type {number} */ id, /** @type {string} */ text, /** @type {any} */ options) {
      const row = conversation(id);
      const sent = services.whatsapp.enqueue({
        to: row?.wa_phone ?? undefined, userId: row?.wa_user_id ?? undefined, text, purpose: 'chat_reply',
        conversationId: id,
      });
      calls.admin.push({ id, text, options, sent });
    },
    setMode: (/** @type {number} */ id, /** @type {string} */ mode) => void db.run(
      'UPDATE conversations SET mode = ? WHERE id = ?', mode, id,
    ),
  };
  services.notify = {
    async handleOwnerCommand(/** @type {any} */ { text, reply }) {
      calls.commands.push(text);
      const answer = fakes.command(text);
      if (answer) await reply(answer);
    },
  };
  return fakes;
}
