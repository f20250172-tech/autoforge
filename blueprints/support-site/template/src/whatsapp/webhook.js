// @ts-check
/**
 * Webhook of the Meta Cloud API: the verification handshake and the notifications about incoming messages and
 * delivery states (SPEC §8). Active only while the cloud driver is selected.
 *
 * Meta expects an answer within about a second and repeats unanswered notifications for up to 7 days, so a
 * notification is acknowledged first and handled afterwards; duplicates are recognised by the message id.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { parseJsonBytes, WEBHOOK_BODY_LIMIT } from '../http/body.js';
import { errorMessage, HttpError, isPlainObject, timingSafeEqualStr } from '../util.js';
import { explainMetaError } from './cloud.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('./outbox.js').InboundMessage} InboundMessage */
/** @typedef {import('./outbox.js').StatusUpdate} StatusUpdate */

const PATH = '/webhooks/whatsapp';

/**
 * @param {Uint8Array} raw     unmodified bytes of the request
 * @param {unknown} header     value of `X-Hub-Signature-256`
 * @param {string} secret      app secret
 */
export function verifySignature(raw, header, secret) {
  const given = typeof header === 'string' ? /^sha256=([0-9a-f]{64})$/i.exec(header.trim()) : null;
  if (!given || !secret) return false;
  return timingSafeEqual(Buffer.from(given[1], 'hex'), createHmac('sha256', secret).update(raw).digest());
}

/** @param {unknown} value @returns {Record<string, any>[]} */
const objects = (value) => (Array.isArray(value) ? value.filter(isPlainObject) : []);

/** @param {unknown} value @returns {string} */
const string = (value) => (typeof value === 'string' ? value : '');

/** @param {Record<string, any>} message @returns {{ kind: string, text: string }} */
function readContent(message) {
  const { type } = message;
  if (type === 'text') return { kind: 'text', text: string(message.text?.body) };
  if (type === 'button') return { kind: 'text', text: string(message.button?.text) };
  if (type === 'interactive') {
    const { button_reply: button, list_reply: row } = isPlainObject(message.interactive) ? message.interactive : {};
    const text = string(button?.title) || string(row?.title);
    return text ? { kind: 'text', text } : { kind: 'interactive', text: '' };
  }
  const kind = /^[a-z_]{1,40}$/.test(string(type)) ? type : 'unsupported';
  return { kind, text: string(message[kind]?.caption) };
}

/**
 * Flatten a notification. Everything unknown is skipped: Meta adds fields and event types all the time.
 * @param {any} payload
 * @param {string} [phoneNumberId] ignore events of other numbers of the same account
 * @returns {{ messages: InboundMessage[], statuses: StatusUpdate[], errors: string[] }}
 */
export function readNotification(payload, phoneNumberId = '') {
  /** @type {{ messages: InboundMessage[], statuses: StatusUpdate[], errors: string[] }} */
  const out = { messages: [], statuses: [], errors: [] };
  if (!isPlainObject(payload)) return out;
  const changes = objects(payload.entry).flatMap((entry) => objects(entry.changes));
  for (const { field, value } of changes) {
    if (field !== 'messages' || !isPlainObject(value)) continue;
    const receiver = string(value.metadata?.phone_number_id);
    if (receiver && phoneNumberId && receiver !== phoneNumberId) continue;
    const contacts = objects(value.contacts);
    for (const message of objects(value.messages)) {
      const from = string(message.from);
      const sender = string(message.from_user_id);
      const contact = contacts.find((c) => (sender && c.user_id === sender) || (from && c.wa_id === from))
        ?? (contacts.length === 1 ? contacts[0] : {});
      out.messages.push({
        ...readContent(message),
        from: from || string(contact.wa_id) || null,
        userId: sender || string(contact.user_id) || null,
        name: string(contact.profile?.name) || null,
        providerId: string(message.id) || null,
        timestamp: Number(message.timestamp) * 1000 || undefined,
      });
    }
    for (const { id, status, errors } of objects(value.statuses)) {
      if (!string(id) || !string(status)) continue;
      const [error] = objects(errors);
      out.statuses.push({ providerId: id, status, error: error ? explainMetaError(error) : null });
    }
    out.errors.push(...objects(value.errors).map((error) => explainMetaError(error)));
  }
  return out;
}

/**
 * Registers `GET` and `POST /webhooks/whatsapp`.
 * @param {App} app
 */
export function install(app) {
  const log = app.log.child({ module: 'whatsapp-webhook' });

  const cloudSettings = () => {
    const settings = app.settings.effective('whatsapp');
    if (settings.driver !== 'cloud') throw new HttpError(404, 'There is nothing at this address.');
    return settings;
  };

  /** @param {any} payload @param {string} phoneNumberId */
  const processNotification = async (payload, phoneNumberId) => {
    const { messages, statuses, errors } = readNotification(payload, phoneNumberId);
    const { whatsapp } = app.services;
    for (const error of errors) log.warn(`WhatsApp reports a problem: ${error}`);
    for (const status of statuses) {
      try {
        whatsapp.handleStatus(status);
      } catch (err) {
        log.error(`Could not store a delivery report: ${errorMessage(err)}`, { err });
      }
    }
    // The service keeps the order per sender; different senders need not wait for each other.
    await Promise.all(messages.map(async (message) => {
      try {
        await whatsapp.handleInbound(message);
      } catch (err) {
        log.error(`Could not handle a WhatsApp message: ${errorMessage(err)}`, { err });
      }
    }));
  };

  app.router.get(PATH, (ctx) => {
    const { cloudVerifyToken } = cloudSettings();
    const matches = cloudVerifyToken !== '' && ctx.query.get('hub.mode') === 'subscribe'
      && timingSafeEqualStr(ctx.query.get('hub.verify_token'), cloudVerifyToken);
    if (!matches) {
      log.warn('A webhook verification was refused: the verify token does not match WA_CLOUD_VERIFY_TOKEN');
      throw new HttpError(403, 'The verify token does not match.');
    }
    ctx.text(200, ctx.query.get('hub.challenge') ?? '');
  });

  app.router.post(PATH, async (ctx) => {
    const { cloudAppSecret, cloudPhoneNumberId } = cloudSettings();
    const raw = await ctx.readRaw({ limit: WEBHOOK_BODY_LIMIT });
    if (cloudAppSecret && !verifySignature(raw, ctx.req.headers['x-hub-signature-256'], cloudAppSecret)) {
      log.warn('A webhook notification with a wrong signature was rejected; check WA_CLOUD_APP_SECRET');
      throw new HttpError(401, 'The signature is missing or wrong.');
    }
    const payload = parseJsonBytes(raw);
    ctx.json(200, { received: true });
    void app.services.whatsapp.track(processNotification(payload, cloudPhoneNumberId));
  });
}
