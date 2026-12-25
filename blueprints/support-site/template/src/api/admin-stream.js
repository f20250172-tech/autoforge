// @ts-check
/**
 * `GET /admin/api/stream`: live events for the admin page (SPEC §14). Carries ids and short previews only; the page
 * loads what it shows through the normal routes.
 */
import { SESSION_COOKIE } from '../auth.js';
import { formatCode } from '../orders.js';
import { preview } from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const CHANNEL = 'admin';

/** @param {any} payload */
const chatEvent = ({ conversation, message, reason }) => ({
  conversationId: conversation.id,
  channel: conversation.channel,
  mode: conversation.mode,
  status: conversation.status,
  unread: conversation.unread_admin,
  ...(message ? {
    messageId: message.id, direction: message.direction, sender: message.sender, preview: preview(message.body),
  } : {}),
  ...(reason ? { reason } : {}),
});

/** @param {any} payload */
const orderEvent = ({ order }) => ({
  orderId: order.id, customerId: order.customer_id, code: formatCode(order.code), status: order.status,
  preview: preview(order.title),
});

/** What each event may tell the browser. @type {Record<string, (payload: any) => Record<string, unknown>>} */
const RELAYED = {
  'chat.started': chatEvent,
  'chat.message': chatEvent,
  'chat.handoff': chatEvent,
  'interest.created': ({ interest }) => ({
    interestId: interest.id, customerId: interest.customer_id, kind: interest.kind,
    preview: preview(interest.offering_name || interest.message),
  }),
  'order.created': orderEvent,
  'order.status': orderEvent,
  'wa.inbound': ({ message }) => ({
    id: message.id, conversationId: message.conversation_id, preview: preview(message.body),
  }),
  'wa.status': ({ id, status }) => ({ id, status }),
};

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  /** Open streams with the login they belong to. @type {Map<import('../http/sse.js').SseConnection, string>} */
  const streams = new Map();

  routes.get('stream', (ctx) => {
    const token = ctx.cookies[SESSION_COOKIE];
    /** @type {import('../http/sse.js').SseConnection | undefined} */
    let connection;
    connection = app.sse.subscribe(ctx.req, ctx.res, [CHANNEL], {
      onClose: () => void (connection && streams.delete(connection)),
    });
    if (!connection.closed) streams.set(connection, token);
  });

  for (const [type, describe] of Object.entries(RELAYED)) {
    app.bus.on(type, (payload) => {
      if (streams.size === 0) return;
      const data = describe(payload);
      for (const [connection, token] of [...streams]) {
        // The login was checked when the stream was opened; since then it may have ended.
        if (app.services.auth.verifySession(token)) connection.send(type, data);
        else connection.close();
      }
    });
  }
}
