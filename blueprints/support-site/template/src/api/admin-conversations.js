// @ts-check
/** Inbox routes: conversations, replies, take-over, closing (SPEC §5). */
import { asId } from '../customers.js';
import { validationError } from '../util.js';
import {
  audit, conversationView, Fields, found, interestView, orderView, readId, readListQuery,
} from './admin-util.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../chat/engine.js').Message} Message */

const STATUSES = ['open', 'pending_human', 'closed'];
const CHANNELS = ['web', 'whatsapp'];
const MODES = ['ai', 'human'];
const MAX_REPLY = 4000;
/** Newest messages shown at once; the most the chat service returns. */
const MAX_MESSAGES = 500;
const RECENT_PAGES = 8;
const MISSING = 'This conversation does not exist.';

/**
 * Messages with the delivery state of those that went out by WhatsApp: sending fails later than storing.
 * @param {App} app @param {Message[]} messages
 */
function messageViews(app, messages) {
  const ids = messages.map((message) => asId(message.meta.waMessageId))
    .filter((id, index) => id !== null && messages[index].direction === 'out');
  const rows = ids.length === 0 ? [] : app.db.all(
    `SELECT id, status, error FROM wa_messages WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids,
  );
  const delivery = new Map(rows.map((row) => [row.id, row]));
  return messages.map(({ client_id: _id, meta, ...message }) => ({
    ...message,
    meta: {
      ...(meta.via ? { via: meta.via } : {}),
      ...(meta.deliveryError ? { deliveryError: meta.deliveryError } : {}),
    },
    delivery: message.direction === 'out' ? delivery.get(meta.waMessageId) ?? null : null,
  }));
}

/** @param {App} app @param {string | null} visitorId */
function visitorSummary(app, visitorId) {
  const visitor = visitorId === null ? null : app.services.visitors.get(visitorId);
  if (!visitor) return null;
  const { first_seen, last_seen, visits, landing_path, referrer, utm, ua } = visitor;
  const pages = app.db.all('SELECT path, ts FROM page_views WHERE visitor_id = ? ORDER BY id DESC LIMIT ?',
    visitorId, RECENT_PAGES);
  return { first_seen, last_seen, visits, landing_path, referrer, utm, ua, pages };
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  /** @param {number} id */
  const need = (id) => found(app.services.chat.getConversation(id), MISSING);

  /** Same shape as in the list, so the page can update its row. @param {any} conversation */
  const view = (conversation) => {
    const customer = conversation.customer_id ? app.services.customers.get(conversation.customer_id) : null;
    return {
      ...conversationView(conversation),
      customer_name: customer?.name ?? null,
      customer_phone: customer?.phone ?? null,
      customer_email: customer?.email ?? null,
    };
  };

  routes.get('conversations', (ctx) => {
    const query = readListQuery(ctx, { status: STATUSES, channel: CHANNELS });
    const { items, total } = app.services.chat.listConversations(query);
    return { items: items.map(conversationView), total };
  });

  routes.get('conversations/:id', (ctx) => {
    const id = readId(ctx);
    const conversation = need(id);
    const afterId = ctx.query.get('afterId') ?? '';
    if (afterId !== '' && !/^\d{1,15}$/.test(afterId)) throw validationError({ afterId: 'Must be a whole number.' });
    const messages = app.services.chat.listMessages(id, {
      limit: MAX_MESSAGES, ...(afterId === '' ? {} : { afterId }),
    });
    const customer = conversation.customer_id ? app.services.customers.get(conversation.customer_id) : null;
    const byCustomer = customer?.id ?? null;
    return {
      conversation: view(conversation),
      messages: messageViews(app, messages),
      messageCount: Number(app.db.get('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', id)?.n),
      customer,
      visitor: visitorSummary(app, conversation.visitor_id),
      interests: app.db.all(
        'SELECT * FROM interests WHERE conversation_id = ? OR customer_id = ? ORDER BY id DESC LIMIT 5', id, byCustomer,
      ).map(interestView),
      orders: app.db.all('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 5', byCustomer)
        .map((order) => orderView(app, order)),
    };
  });

  routes.post('conversations/:id/messages', async (ctx) => {
    const id = readId(ctx);
    const fields = new Fields(await ctx.readJson());
    const text = fields.text('text', { max: MAX_REPLY, multiline: true, required: 'Enter a message.' });
    fields.done('The message was not sent.');
    need(id);
    const message = await app.services.chat.sendAdminMessage(id, text, { adminId: ctx.admin?.id, via: 'admin' });
    audit(app, ctx, 'conversation.reply', `conversation:${id}`, { message: message.id });
    return { message: messageViews(app, [message])[0], conversation: view(need(id)) };
  });

  routes.post('conversations/:id/mode', async (ctx) => {
    const id = readId(ctx);
    const fields = new Fields(await ctx.readJson());
    const mode = fields.choice('mode', MODES, { required: true });
    fields.done();
    need(id);
    const conversation = app.services.chat.setMode(id, mode);
    audit(app, ctx, 'conversation.mode', `conversation:${id}`, { mode });
    return { conversation: view(conversation) };
  });

  routes.post('conversations/:id/status', async (ctx) => {
    const id = readId(ctx);
    const fields = new Fields(await ctx.readJson());
    const status = fields.choice('status', STATUSES, { required: true });
    fields.done();
    need(id);
    app.services.chat.setStatus(id, status);
    // Whoever closes a conversation has seen it; otherwise the unread badge could never be cleared.
    if (status === 'closed') app.services.chat.markRead(id);
    audit(app, ctx, 'conversation.status', `conversation:${id}`, { status });
    return { conversation: view(need(id)) };
  });

  routes.post('conversations/:id/read', (ctx) => {
    const id = readId(ctx);
    const { unread_admin: unread } = need(id);
    const conversation = app.services.chat.markRead(id);
    if (unread > 0) audit(app, ctx, 'conversation.read', `conversation:${id}`, { messages: unread });
    return { conversation: view(conversation) };
  });
}
