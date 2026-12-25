// @ts-check
/**
 * Public chat routes for the widget (SPEC §5). A visitor only ever reaches the own conversation: it is found through
 * the visitor cookie, never through an id in the request.
 */
import { rateLimit, tooManyRequests } from '../http/security.js';
import { HttpError, validationError } from '../util.js';
import { conversationChannel, publicConversation, publicMessage } from './engine.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */
/** @typedef {import('../http/sse.js').SseConnection} SseConnection */

const MAX_TEXT = 2000;
const MAX_CLIENT_ID = 100;
const SEND_LIMIT = { limit: 20, windowMs: 60_000 };
/** Reading creates a visitor and a conversation for strangers. Generous, because offices share one address. */
const READ_LIMIT = { limit: 120, windowMs: 60_000 };

/**
 * New contact details, typed into the chat. The same rule and the same counters as the form (`interest` in
 * src/api/public.js): whoever may not send another form cannot use the chat instead, to have the business write to
 * strangers.
 */
const CONTACT_LIMIT = { limit: 5, windowMs: 10 * 60_000 };

/** @param {Record<string, any>} body @returns {{ text: string, clientId: string | null }} */
function readMessage({ text, clientId }) {
  /** @type {Record<string, string>} */
  const fields = {};
  const trimmed = typeof text === 'string'
    ? text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '').trim() : '';
  if (trimmed === '') fields.text = 'Enter a message.';
  else if ([...trimmed].length > MAX_TEXT) fields.text = `Keep the message below ${MAX_TEXT} characters.`;
  const hasId = clientId !== undefined && clientId !== null;
  if (hasId && !(typeof clientId === 'string' && /^[\x21-\x7e]+$/.test(clientId) && clientId.length <= MAX_CLIENT_ID)) {
    fields.clientId = `Must be 1–${MAX_CLIENT_ID} characters without spaces.`;
  }
  if (Object.keys(fields).length > 0) throw validationError(fields, 'The message could not be sent.');
  return { text: trimmed, clientId: hasId ? clientId : null };
}

/**
 * Registers `GET /api/chat`, `POST /api/chat/messages` and `GET /api/chat/stream`.
 * @param {App} app
 */
export function install(app) {
  const { config, router, limiter } = app;
  const { whatsappNumber } = config.business;

  const enabled = () => {
    if (!config.chat.enabled) throw new HttpError(404, 'The chat is switched off.');
  };
  const readLimit = rateLimit(limiter, 'chat-read', READ_LIMIT);

  /** @param {Context} ctx */
  const conversationOf = (ctx) => {
    const visitor = app.services.visitors.identify(ctx.req, ctx.res);
    return { visitor, conversation: app.services.chat.getOrCreateWebConversation(visitor) };
  };

  /** Open streams per visitor, with the conversation each of them shows.
   * @type {Map<string, Set<{ conversationId: number, connection: SseConnection }>>} */
  const streams = new Map();

  /**
   * After a conversation was closed, the next message opens another one. Streams that still show the old one are ended;
   * the browser reconnects by itself and then follows the new one.
   * @param {string} visitorId @param {number} conversationId
   */
  const dropStaleStreams = (visitorId, conversationId) => {
    for (const stream of [...(streams.get(visitorId) ?? [])]) {
      if (stream.conversationId !== conversationId) stream.connection.close();
    }
  };

  router.get('/api/chat', enabled, readLimit, (ctx) => {
    const { visitor, conversation } = conversationOf(ctx);
    dropStaleStreams(visitor.id, conversation.id);
    return {
      conversation: publicConversation(conversation),
      messages: app.services.chat.listMessages(conversation.id).map(publicMessage),
      assistantName: config.chat.assistantName,
      quickReplies: config.chat.quickReplies,
      ...(whatsappNumber ? { whatsappLink: `https://wa.me/${whatsappNumber}` } : {}),
    };
  });

  router.post('/api/chat/messages', enabled, rateLimit(limiter, 'chat', SEND_LIMIT), async (ctx) => {
    const { text, clientId } = readMessage(await ctx.readJson());
    const { visitor, conversation } = conversationOf(ctx);
    const quota = limiter.hit(`chat:${visitor.id}`, SEND_LIMIT);
    if (!quota.allowed) throw tooManyRequests(quota.retryAfterMs, 'You are writing very fast. Please wait a moment.');
    dropStaleStreams(visitor.id, conversation.id);
    const { chat } = app.services;
    const { inbound, replies } = await chat.handleInbound({
      conversationId: conversation.id,
      text,
      sender: 'visitor',
      ...(clientId === null ? {} : { clientId }),
      mayStoreContact: () => [ctx.ipKey, `v:${visitor.id.slice(0, 64)}`]
        .every((key) => limiter.hit(`interest:${key}`, CONTACT_LIMIT).allowed),
    });
    return {
      message: publicMessage(inbound),
      replies: replies.map(publicMessage),
      conversation: publicConversation(chat.getConversation(conversation.id) ?? conversation),
    };
  });

  router.get('/api/chat/stream', enabled, readLimit, (ctx) => {
    const { visitor, conversation } = conversationOf(ctx);
    /** @type {{ conversationId: number, connection: SseConnection } | null} */
    let stream = null;
    const connection = app.sse.subscribe(ctx.req, ctx.res, [conversationChannel(conversation.id)], {
      onClose() {
        const open = streams.get(visitor.id);
        if (stream) open?.delete(stream);
        if (open?.size === 0) streams.delete(visitor.id);
      },
    });
    if (connection.closed) return;
    stream = { conversationId: conversation.id, connection };
    streams.set(visitor.id, (streams.get(visitor.id) ?? new Set()).add(stream));
  });
}
