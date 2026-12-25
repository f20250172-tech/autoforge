// @ts-check
/**
 * Chat conversations and the reply engine (SPEC §4 "chat", §6). Owns the tables conversations and messages.
 *
 * `handleInbound` stores a message, decides on an answer (rules → model → rules) and delivers it. Messages of one
 * conversation are handled strictly one after the other. Everything after the model call happens in one go, without
 * another `await`, so an admin who takes over in the meantime is noticed and never talked over.
 *
 * Rows are returned as stored, with the JSON columns `state` and `meta` parsed.
 */
import { asId, cleanText, customerSearch, likePattern, normalizeEmail, paging } from '../customers.js';
import { formatCode } from '../orders.js';
import {
  clamp, errorMessage, formatDateTime, HttpError, isPlainObject, safeJsonParse, validationError,
} from '../util.js';
import { readPhoneAnswer } from './agreement.js';
import { clipText, createAi } from './ai.js';
import { createReplyLimits } from './limits.js';
import {
  basicPhone, detectIntent, extractContact, invitesNumber, isFallback, normalizeText, ruleReply, STOP_HINT, UNSURE,
} from './rules.js';
import {
  askAboutPhone, askForContact, dropContactRequest, emptyState, interestCaptured, isSameInterest, MAX_CONTACT_ASKS,
  MAX_PHONE_ASKS, readState,
} from './state.js';
import { waitsForPerson } from './waiting.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../db.js').Row} Row */
/** @typedef {import('../customers.js').Customer} Customer */
/** @typedef {import('./rules.js').IntentResult} IntentResult */
/** @typedef {import('./state.js').ConversationState} ConversationState */
/** @typedef {import('./state.js').InterestKind} InterestKind */
/** @typedef {import('./state.js').PendingInterest} PendingInterest */

/**
 * @typedef {'web' | 'whatsapp'} Channel
 * @typedef {'open' | 'pending_human' | 'closed'} ConversationStatus
 * @typedef {'ai' | 'human'} ConversationMode
 * @typedef {'visitor' | 'customer' | 'bot' | 'admin' | 'system'} Sender
 *
 * @typedef {{ id: number, channel: Channel, visitor_id: string | null, customer_id: number | null,
 *   wa_phone: string | null, wa_user_id: string | null, status: ConversationStatus, mode: ConversationMode,
 *   state: ConversationState, unread_admin: number, last_message_at: number | null, last_inbound_at: number | null,
 *   created_at: number, updated_at: number }} Conversation row of `conversations` with `state` parsed
 * @typedef {{ id: number, conversation_id: number, direction: 'in' | 'out', sender: Sender, body: string,
 *   meta: Record<string, any>, client_id: string | null, created_at: number }} Message row with `meta` parsed.
 *   `meta` of messages we sent: `replyTo` (inbound message), `via`, `adminId`, `waMessageId`, `deliveryError`
 * @typedef {Conversation & { customer_name: string | null, customer_phone: string | null,
 *   customer_email: string | null, waiting: 0 | 1, last_message: { id: number, direction: 'in' | 'out', sender: Sender, body: string,
 *   created_at: number } | null }} ConversationListItem   `last_message.body` is shortened to one line;
 *   `waiting`: for a person (waiting.js); the filter `status: 'pending_human'` finds exactly these
 *
 * @typedef {{ conversationId: number, text: string, sender?: 'visitor' | 'customer', clientId?: string | null,
 *   meta?: Record<string, any>, mayStoreContact?: () => boolean, answered?: boolean }} InboundInput
 *   `meta.providerId`: id of a WhatsApp message, makes repeated deliveries harmless;
 *   `meta.autoReply: false`: only store the message (and carry out an opt-out), without any answer;
 *   `mayStoreContact`: asked (and counted) when the message brings contact details that are new here. After `false`
 *   they are stored for the team all the same, but without consent, and nothing is sent to them;
 *   `answered`: the caller answers this message itself (pictures), so nobody has to wait for an answer
 * @typedef {{ inbound: Message, replies: Message[], duplicate: boolean }} InboundResult
 *   `duplicate`: the message was known already; `replies` are the ones given at that time
 *
 * @typedef {object} ChatService
 * @property {(visitor: { id: string, customer_id?: number | null }) => Conversation} getOrCreateWebConversation
 * @property {(person: { phone?: string | null, userId?: string | null, name?: string }) => Conversation}
 *   getOrCreateWhatsappConversation   always linked to the customer who has this number now
 * @property {(id: number) => Conversation | null} getConversation
 * @property {(options?: { status?: string, channel?: string, q?: string, limit?: unknown, offset?: unknown }) =>
 *   { items: ConversationListItem[], total: number }} listConversations   latest activity first
 * @property {(conversationId: number, options?: { afterId?: unknown, limit?: unknown }) => Message[]} listMessages
 *   oldest first; without `afterId` the newest `limit` messages (default 200, at most 500)
 * @property {(input: InboundInput) => Promise<InboundResult>} handleInbound
 *   rejects only for wrong arguments (unknown conversation, no text)
 * @property {(conversationId: number, text: string, options?: { adminId?: number | null, via?: string }) =>
 *   Promise<Message>} sendAdminMessage
 *   a WhatsApp message that cannot be queued is stored with `meta.deliveryError`. `via: 'owner_device'` records a
 *   message the owner already sent from the phone, without sending it again
 * @property {(conversationId: number, text: string, meta?: Record<string, any>) => Message} addBotMessage
 * @property {(conversationId: number) => boolean} mayAutoReply   false: this person got too many automatic replies
 * @property {(conversationId: number, mode: ConversationMode) => Conversation} setMode
 * @property {(conversationId: number, status: ConversationStatus) => Conversation} setStatus
 * @property {(conversationId: number) => Conversation} markRead   ends the waiting only where the last message has an answer
 * @property {(person: { phone: string | null, userId: string | null }) => void} seenOnPhone   the owner answered
 *   somebody on the phone whose messages are not kept here: nobody has to be reminded of that chat
 * @property {(visitorId: string, customerId: number, interest: { kind: InterestKind,
 *   offeringKey: string | null }) => void} formSubmitted   the visitor sent the form on the page: the chat knows the
 *   person from now on and stops asking for contact details
 * @property {() => import('./ai.js').AiStatus} aiStatus   for the admin page
 */

const MAX_TEXT = 4000;
const PREVIEW_CHARS = 140;
const HISTORY = 10;
const STATUSES = ['open', 'pending_human', 'closed'];
const MODES = ['ai', 'human'];

/** Records of customers that details typed in one conversation may create. The next ones are only noted. */
const MAX_CUSTOMERS_MADE = 3;

/** Later, when the question is no longer the last thing we said, only a plain yes counts. */
const YES = new RegExp("^(?:yes|yeah|yep|yup|correct|right|exactly|that's (?:right|correct|it|mine|my number)|it is)"
  + "(?:[ ,.!]+(?:yes|it is|it's mine|that's (?:right|correct|it|mine|my number)|correct|right|please|thanks|thank you))*"
  + '[ .!]*$', 'i');
const NO = /^(?:no|nope|nah|wrong|not (?:my|mine|right|correct))\b/i;
/** "No, that is my number" after "I can't use that number" gives nothing up; "no thanks" does. */
const INSISTS = /^(?:no|nope|nah)\b(?!\W*(?:(?:thanks|thank you|need|sorry|not now)\b.*)?$)/i;
/** Requests older than this keep the addresses they were stored with, whatever is typed later. */
const REPLACE_WITHIN_MS = 60 * 60_000;

const ASK_PERSON = 'If you prefer a person, just say "talk to a person".';

/** SSE channel of one conversation. @param {number} id */
export const conversationChannel = (id) => `conversation:${id}`;

/**
 * What a visitor may see of a message: `meta` can name admins and delivery problems.
 * @param {Message} message
 */
export function publicMessage({ id, direction, sender, body, client_id, created_at }) {
  return { id, direction, sender, body, client_id, created_at };
}

/** @param {Conversation} conversation */
export function publicConversation({ id, mode, status }) {
  return { id, mode, status };
}

/** @param {Row} row @returns {Conversation} */
const toConversation = (row) => /** @type {any} */ ({ ...row, state: readState(row.state) });

/** @param {Row} row @returns {Message} */
const toMessage = (row) => /** @type {any} */ ({ ...row, meta: safeJsonParse(row.meta, {}) });

/** @param {string[]} parts @returns {string} */
const paragraphs = (...parts) => parts.filter(Boolean).join('\n\n');

/**
 * @param {App} app
 * @param {{ aiTimeoutMs?: number }} [options] for tests
 * @returns {ChatService & { close: () => Promise<void>, resetAi: () => void, stopAi: () => void,
 *   findUnanswered: () => void }}
 */
export function createChatService(app, { aiTimeoutMs } = {}) {
  const { db, clock, bus, config, log, services } = app;
  const { offerings, chat } = config;
  const ai = createAi(app, { timeoutMs: aiTimeoutMs });

  /* ------------------------------------------------------------------------------------------ storage */

  /** @param {unknown} id @returns {Conversation | null} */
  const getConversation = (id) => {
    const row = db.get('SELECT * FROM conversations WHERE id = ?', asId(id));
    return row ? toConversation(row) : null;
  };

  /** @param {unknown} id @returns {Conversation} */
  const need = (id) => {
    const conversation = getConversation(id);
    if (!conversation) throw new HttpError(404, 'This conversation does not exist.');
    return conversation;
  };

  /** @param {number} id @param {Record<string, import('../db.js').SqlValue>} values trusted column names */
  const write = (id, values) => {
    db.run(
      `UPDATE conversations SET ${Object.keys(values).map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...Object.values(values), clock.now(), id,
    );
  };

  /** @param {number} id @param {(state: ConversationState) => ConversationState} change */
  const changeState = (id, change) => write(id, { state: JSON.stringify(change(need(id).state)) });

  /**
   * @param {number} conversationId
   * @param {{ direction: 'in' | 'out', sender: Sender, body: string, meta?: Record<string, any>,
   *   clientId?: string | null }} message
   * @returns {Message}
   */
  const insertMessage = (conversationId, { direction, sender, body, meta = {}, clientId = null }) => db.tx(() => {
    const now = clock.now();
    const { lastInsertRowid } = db.run(
      'INSERT INTO messages (conversation_id, direction, sender, body, meta, client_id, created_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
      conversationId, direction, sender, body, JSON.stringify(meta), clientId, now,
    );
    write(conversationId, { last_message_at: now });
    return getMessage(lastInsertRowid);
  });

  /** @param {number} id @returns {Message} */
  const getMessage = (id) => toMessage(/** @type {Row} */ (db.get('SELECT * FROM messages WHERE id = ?', id)));

  /**
   * Condition for the conversations of one person, and its parameters. One WhatsApp number has several spellings.
   * @param {{ visitor_id?: string | null, wa_phone: string | null, wa_user_id: string | null }} person
   */
  const samePerson = ({ visitor_id: visitor = null, wa_phone: phone, wa_user_id: user }) => ({
    sql: '(visitor_id = :visitor OR wa_user_id = :user OR wa_phone IN (SELECT value FROM json_each(:phones)))',
    params: {
      visitor, user, phones: JSON.stringify(phone ? services.whatsapp?.phoneVariants?.(phone) ?? [phone] : []),
    },
  });

  /**
   * A closed conversation can be continued only while the person has not started another one: the widget and WhatsApp
   * show the newest, so an answer in the old one would never be seen.
   * @param {Conversation} conversation
   */
  const assertCurrent = (conversation) => {
    if (conversation.status !== 'closed') return;
    const { sql, params } = samePerson(conversation);
    const newer = db.get(
      `SELECT id FROM conversations WHERE status <> 'closed' AND id <> :id AND ${sql} ORDER BY id DESC LIMIT 1`,
      { id: conversation.id, ...params },
    );
    if (newer) {
      throw new HttpError(409, `This conversation is closed and continues in conversation #${newer.id}.`);
    }
  };

  /** @param {Channel} channel @param {Record<string, import('../db.js').SqlValue>} person @returns {number} id */
  const createConversation = (channel, person) => {
    const now = clock.now();
    const columns = Object.keys(person);
    return db.run(
      `INSERT INTO conversations (channel, state, created_at, updated_at, ${columns.join(', ')}) `
        + `VALUES (?, ?, ?, ?, ${columns.map(() => '?').join(', ')})`,
      channel, JSON.stringify(emptyState()), now, now, ...Object.values(person),
    ).lastInsertRowid;
  };

  /**
   * The same message delivered again, possibly after its conversation was closed and another one was opened.
   * @param {Conversation} conversation @param {string | null} clientId @returns {Message | null}
   */
  const findDuplicate = (conversation, clientId) => {
    if (clientId === null) return null;
    const { sql, params } = samePerson(conversation);
    const row = db.get(
      'SELECT * FROM messages WHERE client_id = :clientId AND conversation_id IN '
        + `(SELECT id FROM conversations WHERE id = :id OR ${sql}) ORDER BY id LIMIT 1`,
      { clientId, id: conversation.id, ...params },
    );
    return row ? toMessage(row) : null;
  };

  /** @param {Message} inbound @returns {Message[]} */
  const repliesTo = (inbound) => db.all(
    "SELECT * FROM messages WHERE conversation_id = ? AND id > ? AND json_extract(meta, '$.replyTo') = ? ORDER BY id",
    inbound.conversation_id, inbound.id, inbound.id,
  ).map(toMessage);

  /* ----------------------------------------------------------------------------------------- delivery */

  /** @param {Conversation} conversation @param {string} event @param {unknown} data */
  const push = (conversation, event, data) => {
    if (conversation.channel === 'web') app.sse.channel(conversationChannel(conversation.id)).send(event, data);
  };

  /** @param {number} id */
  const pushMode = (id) => {
    const conversation = need(id);
    push(conversation, 'mode', { mode: conversation.mode, status: conversation.status });
  };

  /**
   * Store a message of ours and bring it to the person.
   * @param {Conversation} conversation
   * @param {{ sender: 'bot' | 'admin', body: string, meta: Record<string, any>, deliver?: boolean }} message
   * @returns {Message}
   */
  const send = (conversation, { sender, body, meta, deliver = true }) => {
    let message = insertMessage(conversation.id, { direction: 'out', sender, body, meta });
    if (conversation.channel === 'web') {
      push(conversation, 'message', publicMessage(message));
    } else if (deliver) {
      /** @type {Record<string, any>} */
      const outcome = {};
      try {
        const address = conversation.wa_phone ? { to: `+${conversation.wa_phone}` }
          : { userId: conversation.wa_user_id };
        const queued = services.whatsapp.enqueue({
          ...address, text: body, purpose: 'chat_reply', conversationId: conversation.id,
        });
        if (queued?.id) outcome.waMessageId = queued.id;
      } catch (err) {
        log.error(`A chat reply could not be handed to WhatsApp: ${errorMessage(err)}`, {
          conversation: conversation.id, err,
        });
        outcome.deliveryError = errorMessage(err);
      }
      if (Object.keys(outcome).length > 0) {
        const all = JSON.stringify({ ...message.meta, ...outcome });
        db.run('UPDATE messages SET meta = ? WHERE id = ?', all, message.id);
        message = getMessage(message.id);
      }
    }
    bus.emit('chat.message', { conversation: need(conversation.id), message });
    return message;
  };

  /* ---------------------------------------------------------------------------------------- customers */

  const limits = createReplyLimits({ db, clock, samePerson });

  /** @param {string} raw @returns {string | null} */
  const normalizePhone = (raw) => {
    const normalize = services.whatsapp?.normalizePhone ?? services.customers?.normalizePhone;
    if (typeof normalize !== 'function') return basicPhone(raw, app.settings.effective('whatsapp').defaultCountry);
    try {
      const phone = normalize(raw);
      const digits = typeof phone === 'string' ? phone.replace(/^\+/, '') : '';
      return /^\d{7,15}$/.test(digits) ? digits : null;
    } catch {
      return null; // that is how it may refuse a number
    }
  };

  /** Nobody was linked yet, or the customer was anonymised. @param {{ customer_id: number | null }} conversation */
  const hasNoCustomer = ({ customer_id: id }) => id === null
    || (services.customers?.get(id)?.anonymized_at ?? null) !== null;

  /** The person behind a conversation, if there is a way to reach them. @param {Conversation} conversation */
  const reachableCustomer = (conversation) => {
    const id = conversation.customer_id
      ?? (conversation.visitor_id ? services.visitors?.get(conversation.visitor_id)?.customer_id : null);
    const customer = id ? /** @type {Customer | null} */ (services.customers.get(id)) : null;
    return customer && (customer.phone || customer.email || customer.wa_user_id) ? customer : null;
  };

  /** The customer a web conversation belongs to, unless they were anonymised. @param {Conversation} conversation */
  const linkedCustomer = ({ customer_id: own, visitor_id: visitorId }) => {
    const byVisitor = visitorId ? services.visitors?.get(visitorId)?.customer_id ?? null : null;
    const id = [own, byVisitor].find((candidate) => !hasNoCustomer({ customer_id: candidate })) ?? null;
    return id === null ? null : /** @type {Customer | null} */ (services.customers.get(id));
  };

  /** @param {string | null} a @param {string | null} b digits */
  const samePhone = (a, b) => a !== null && b !== null
    && (services.whatsapp?.phoneVariants?.(a) ?? [a]).includes(b);

  /**
   * @typedef {{ customer: Customer | null, noted: string, completed?: boolean, kept?: boolean }} SavedContact
   *   `noted`: contact details that are not on the record of `customer`, in words; '' when there are none.
   *   `customer` null: no record was made, the details are only in the chat; `completed`: requests that were stored before
   *   go to these details now; `kept`: older ones keep their addresses, and the details are at most a note there
   * @typedef {{ consent: boolean, mayStoreContact: () => boolean, isOwn?: boolean }} ContactRules
   *   `consent`: the consent text was shown before; `isOwn`: the person was asked and said that it is the own address
   */

  /**
   * Store contact details a visitor gave. The first ones link the conversation to a customer. From then on it stays
   * with this person: whoever names a colleague later must not hand over the whole chat to them.
   * @param {Conversation} conversation @param {import('./rules.js').Contact} contact @param {ContactRules} rules
   * @returns {SavedContact}
   */
  const saveContact = (conversation, contact, { consent, mayStoreContact, isOwn = false }) => {
    const { id, visitor_id: visitorId } = conversation;
    if (conversation.channel === 'whatsapp') {
      // The address is the one the person writes from, whatever else the text mentions.
      const { wa_phone: phone, wa_user_id: waUserId } = conversation;
      const customer = services.customers.upsertByContact({
        ...(contact.name ? { name: contact.name } : {}),
        ...(phone ? { phone: `+${phone}` } : {}),
        ...(waUserId ? { waUserId } : {}),
        ...(contact.email ? { email: contact.email } : {}),
        source: 'whatsapp',
      }, { actingCustomerId: conversation.customer_id, trusted: true });
      if (conversation.customer_id !== customer.id) write(id, { customer_id: customer.id });
      if (contact.name) changeState(id, (state) => ({ ...state, contactName: contact.name }));
      return { customer, noted: '' };
    }

    const { phone, email } = contact;
    const linked = linkedCustomer(conversation);
    const name = contact.name || (linked ? '' : conversation.state.pendingInterest?.name);
    // Typed here before and allowed, or on the record already: nothing new.
    const { state: typed } = conversation;
    const isTyped = typed.contactTyped && !typed.unconfirmed && (!phone || samePhone(typed.contactPhone, phone))
      && (!email || typed.contactEmail === normalizeEmail(email));
    const isKnown = isTyped
      || (linked !== null && (!phone || samePhone(linked.phone, phone)) && (!email || linked.email === email));
    const allowed = isKnown || mayStoreContact();
    const ownPhone = linked === null || samePhone(linked.phone, phone);
    // Whoever types number after number must not fill the list of customers with strangers.
    const createNew = allowed && conversation.state.customersMade < MAX_CUSTOMERS_MADE;
    const newest = () => Number(db.get('SELECT MAX(id) AS id FROM customers')?.id ?? 0);
    const before = newest();
    const customer = services.customers.upsertByContact({
      ...(name ? { name } : {}),
      ...(phone ? { phone: `+${phone}` } : {}),
      ...(email ? { email } : {}),
      ...(phone && consent && allowed && ownPhone ? { waOptIn: true } : {}),
      source: 'web_chat',
    }, { actingCustomerId: linked?.id ?? null, trusted: false, createNew });
    const noted = [name, phone && `+${phone}`, email].filter(Boolean).join(', ');
    if (!customer) {
      log.warn('Contact details from the chat were not stored as a customer: too many', { conversation: id });
      return { customer: linked, noted };
    }
    if (customer.id > before) changeState(id, (state) => ({ ...state, customersMade: state.customersMade + 1 }));
    const isFirst = !conversation.state.contactTyped;
    if (!isKnown && (linked === null || linked.id === customer.id || isFirst)) {
      changeState(id, (state) => ({ ...state, unconfirmed: !allowed }));
    }
    const owner = linked === null ? customer : /** @type {Customer} */ (services.customers.get(linked.id));
    const typedEmail = normalizeEmail(email);
    const earlier = isFirst ? contactOf(conversation) : null;
    changeState(id, (stored) => {
      const state = earlier ? {
        ...stored, contactPhone: earlier.phone ?? null, contactEmail: earlier.email ?? null,
        contactName: earlier.name ?? '', contactConsent: earlier.consent === true,
      } : stored;
      // The first details in a chat are the visitor's own claim, whichever record ends up holding them: messages about
      // this request may go there. They take the place of what came with the form of this browser, because at a shared
      // computer another person may be writing now. Later details that differ from the linked customer may be a
      // colleague's and are only noted (see below).
      const isSame = Boolean((phone && samePhone(state.contactPhone, phone))
        || (typedEmail && state.contactEmail === typedEmail));
      const known = isFirst && !isSame
        ? { ...state, contactPhone: null, contactEmail: null, contactName: '', contactConsent: false } : state;
      const ownsPhone = Boolean(phone && (isFirst || isOwn || samePhone(owner.phone, phone)));
      const ownsEmail = Boolean(typedEmail && (isFirst || isOwn || owner.email === typedEmail));
      // Typed again without another question, the number keeps the consent it was given with.
      const agreed = allowed && (consent || (known.contactConsent && samePhone(known.contactPhone, phone)));
      return {
        ...known,
        contactTyped: true,
        contactPhone: ownsPhone ? phone : known.contactPhone,
        contactEmail: ownsEmail ? typedEmail : known.contactEmail,
        contactName: (ownsPhone || ownsEmail) && name ? name : known.contactName,
        contactConsent: ownsPhone ? agreed : known.contactConsent,
      };
    });
    if (!allowed) log.warn('Too many contact details from one address: stored without consent', { conversation: id });
    if (linked === null) {
      write(id, { customer_id: customer.id });
      if (visitorId) services.visitors?.linkCustomer(visitorId, customer.id);
      return { customer, noted: '', ...(isFirst || isOwn ? completeBorrowed(id, noted) : {}) };
    }
    if (conversation.customer_id !== linked.id) write(id, { customer_id: linked.id });
    return {
      customer: linked,
      ...(isFirst || isOwn ? completeBorrowed(id, noted) : {}),
      noted: linked.id === customer.id ? '' : noted,
    };
  };

  /**
   * Requests made here that were stored with the addresses of an earlier one of this browser: what the visitor has typed
   * here takes their place, as long as the request is open and was made a moment ago. The person who used the browser
   * before hears no more of it. An older one may be that person's own: it keeps its addresses and gets a note.
   * @param {number} id conversation @param {string} noted the details that were typed now, in words
   * @returns {{ completed: boolean, kept: boolean }} whether there are recent ones, and older ones
   */
  const completeBorrowed = (id, noted) => {
    const conversation = need(id);
    const contact = contactOf(conversation);
    if (!contact) return { completed: false, kept: false };
    const { name = '', phone = null, email = null, consent = false } = contact;
    const open = conversation.state.borrowed
      .map(([interest, from]) => ({ row: /** @type {any} */ (services.orders.getInterest(interest)), from }))
      .filter(({ row }) => row && row.conversation_id === id && row.contact_bound
        && !['converted', 'lost'].includes(row.status));
    const isRecent = (/** @type {any} */ row) => clock.now() - row.created_at <= REPLACE_WITHIN_MS;
    for (const { row, from } of open) {
      if (!isRecent(row)) {
        const isKnown = (!phone || row.contact_phone === phone) && (!email || row.contact_email === email);
        if (!isKnown) addNote(row, `${ALSO_GAVE} ${noted}`);
        continue;
      }
      const changed = {
        phone: row.contact_phone !== phone || (phone !== null && (row.contact_consent === 1) !== consent),
        email: row.contact_email !== email,
      };
      if (!changed.phone && !changed.email && row.contact_name === name) continue;
      const interest = /** @type {any} */ (services.orders.replaceInterestContact(row.id, { name, phone, email, consent }));
      if (row.contact_phone !== phone || row.contact_email !== email || row.contact_name !== name) {
        addNote(row, 'New contact details were typed in the chat. The request came with these before: '
          + [row.contact_name, row.contact_phone && `+${row.contact_phone}`, row.contact_email].filter(Boolean).join(', '));
      }
      const source = services.orders.getInterest(from);
      const isFirst = source !== null && source.contact_phone === row.contact_phone
        && source.contact_email === row.contact_email;
      bus.emit('interest.contact', {
        interest, customer: services.customers.get(interest.customer_id), changed, from: isFirst ? from : null,
      });
    }
    return { completed: open.some(({ row }) => isRecent(row)), kept: open.some(({ row }) => !isRecent(row)) };
  };

  const ALSO_GAVE = 'Also gave these contact details in the chat:';
  /** For the team; the same line only once. @param {{ id: number, note: string }} request @param {string} line */
  const addNote = (request, line) => {
    if (request.note.includes(line)) return;
    services.orders.updateInterest(request.id, { note: [request.note, line].filter(Boolean).join('\n') });
  };

  /**
   * Leave contact details of somebody else with the newest request of the conversation, for the team.
   * @param {Conversation} conversation @param {string} noted @returns {boolean} false: there is no request
   */
  const noteOnRequest = (conversation, noted) => {
    const request = db.get(
      'SELECT id, note FROM interests WHERE conversation_id = ? OR customer_id = ? ORDER BY id DESC LIMIT 1',
      conversation.id, conversation.customer_id,
    );
    if (!request) return false;
    addNote(/** @type {any} */ (request), `${ALSO_GAVE} ${noted}`);
    return true;
  };

  /**
   * What the same browser typed with its newest enquiry or order, in the form or in an earlier chat.
   * @param {Conversation} conversation
   */
  const earlierRequest = ({ visitor_id: visitorId }) => (visitorId === null ? undefined : db.get(
    'SELECT i.id, i.customer_id, i.contact_phone AS phone, i.contact_email AS email, i.contact_name AS name, '
      + 'i.contact_consent AS consent FROM interests i JOIN customers c ON c.id = i.customer_id '
      + 'WHERE i.visitor_id = ? AND c.anonymized_at IS NULL '
      + 'AND (i.contact_phone IS NOT NULL OR i.contact_email IS NOT NULL) ORDER BY i.id DESC LIMIT 1', visitorId,
  ));

  /**
   * Where messages about a request from this conversation may go: the addresses given in it, else those the same browser
   * typed before. That the conversation is linked to a customer is not enough: the record may hold addresses that
   * somebody else typed.
   * @param {Conversation} conversation
   * @returns {import('../orders.js').RequestContact | null} null: nobody has typed any
   */
  const contactOf = (conversation) => {
    const { channel, wa_phone: phone, wa_user_id: waUserId, state } = conversation;
    const { contactPhone, contactEmail, contactName: name, contactConsent: consent } = state;
    // Who writes from a number agrees to answers there.
    if (channel === 'whatsapp') return { name, phone, waUserId, consent: true };
    if (contactPhone || contactEmail) return { name, consent, phone: contactPhone, email: contactEmail };
    const earlier = earlierRequest(conversation);
    return earlier ? {
      name: String(earlier.name), phone: earlier.phone, email: earlier.email, consent: earlier.consent === 1,
    } : null;
  };

  /**
   * The customer a request from this conversation belongs to, when there is an address for the answer. Without one the
   * visitor has to be asked first, or a promise to get back to them would be empty.
   * @param {Conversation} conversation @returns {Customer | null}
   */
  const customerToAnswer = (conversation) => {
    if (contactOf(conversation) === null) return null;
    const known = reachableCustomer(conversation);
    if (known || conversation.channel !== 'web') return known;
    const earlier = earlierRequest(conversation);
    return earlier ? /** @type {Customer | null} */ (services.customers.get(Number(earlier.customer_id))) : null;
  };

  /**
   * Somebody waits for a person from now on (waiting.js).
   * @param {number} id conversation @param {import('../db.js').Row} [values] what changes with it
   * @returns {boolean} whether that is new
   */
  const awaitTeam = (id, values = {}) => {
    const isNew = need(id).status !== 'pending_human';
    write(id, { ...values, status: 'pending_human' });
    pushMode(id);
    return isNew;
  };

  /**
   * Contact details that were not stored must not go unnoticed: the chat waits for the team, which finds them there.
   * The assistant goes on answering.
   * @param {Conversation} conversation
   */
  const leaveToTeam = (conversation) => {
    changeState(conversation.id, (state) => ({ ...state, awaiting: null }));
    if (awaitTeam(conversation.id)) {
      bus.emit('chat.handoff', { conversation: need(conversation.id), reason: 'contact_limit' });
    }
  };

  /** @param {Conversation} conversation @param {{ customer: Customer, noted: string }} saved
   *  @param {{ kind: InterestKind, offeringKey: string | null, message: string }} interest */
  const storeInterest = (conversation, { customer, noted }, { kind, offeringKey, message }) => {
    const { contactTyped, borrowed } = need(conversation.id).state;
    const source = conversation.channel === 'web' && !contactTyped ? Number(earlierRequest(conversation)?.id ?? 0) : 0;
    /** The request that the addresses were typed with, also when the newest one took them over itself. */
    const from = borrowed.find(([taken]) => taken === source)?.[1] ?? source;
    const { id } = services.orders.createInterest({
      customerId: customer.id,
      visitorId: conversation.visitor_id,
      conversationId: conversation.id,
      kind,
      offeringKey,
      message,
      contact: contactOf(need(conversation.id)) ?? undefined,
      sourceChannel: conversation.channel === 'web' ? 'web_chat' : 'whatsapp',
    });
    if (noted) noteOnRequest(need(conversation.id), noted);
    changeState(conversation.id, (state) => ({
      ...interestCaptured(state, { kind, offeringKey }, clock.now()),
      borrowed: from > 0 && from !== id && !state.borrowed.some(([taken]) => taken === id)
        ? [...state.borrowed, /** @type {[number, number]} */ ([id, from])] : state.borrowed,
    }));
  };

  /* ------------------------------------------------------------------------------------------ answers */

  /**
   * @typedef {{ text: string, handoff?: 'visitor_request' | 'assistant' | 'error' | 'not_sure', fallback?: boolean }}
   *   Answer   `handoff`: give the conversation to a person after this answer; `fallback`: only says "I'm not sure"
   */

  const BAD_PHONE = "I can't use that number. Please send it with the country code, for example +1 555 010 0200, or "
    + 'send an e-mail address.';

  /** Nothing may be promised that was not stored. @type {Answer} */
  const COULD_NOT_SAVE = Object.freeze({
    text: "Thank you! I couldn't save your request just now, so I'm passing this chat to our team directly.",
    handoff: /** @type {const} */ ('error'),
  });

  /**
   * The number somebody writes from, where that is known. A web chat has none, and of some people WhatsApp shows only an
   * account: then nobody can tell which number is meant, so what is said counts for the customer as a whole.
   * @param {Conversation} conversation
   * @returns {{ phone: string, userId: string | null } | undefined}
   */
  const senderOf = ({ channel, wa_phone: phone, wa_user_id: userId }) => (
    channel === 'whatsapp' && phone ? { phone, userId } : undefined);

  /**
   * @param {Conversation} conversation @param {boolean} confirm whether the person may get an answer
   * @returns {Answer | null} null: stay silent
   */
  const optOut = (conversation, confirm) => {
    const customer = reachableCustomer(conversation);
    const sender = senderOf(conversation);
    // A stop belongs to the number that said it (SPEC §15): a customer with two numbers may stop one of them.
    const wasIn = sender && services.customers.consentOf
      ? services.customers.consentOf(sender) !== 'stopped'
      : Boolean(customer && (customer.wa_opt_in || customer.wa_opt_out_at === null));
    // Remembered, so that nothing but their own word switches the updates on again (SPEC §8).
    if (customer) services.customers.recordOptOut(customer.id, sender);
    if (!confirm || (conversation.state.optedOut && !wasIn)) return null;
    changeState(conversation.id, (state) => ({ ...state, optedOut: true, awaiting: null }));
    const { name } = config.business;
    return {
      text: `Done: ${name} will not send you any more updates here. You can still write to us, and "start" switches `
        + 'them on again.',
    };
  };

  /**
   * "start" from somebody who had asked to stop. For everybody else the word is an ordinary message.
   * @param {Conversation} conversation @param {string} intent
   * @returns {Answer | null} null: not ours to answer
   */
  const optIn = (conversation, intent) => {
    if (intent !== 'opt_in' || conversation.channel !== 'whatsapp') return null;
    const customer = reachableCustomer(conversation);
    if (!customer || !(customer.phone || customer.wa_user_id)) return null;
    const sender = senderOf(conversation);
    const stopped = sender && services.customers.consentOf
      ? services.customers.consentOf(sender) === 'stopped'
      : customer.wa_opt_out_at !== null || Boolean(services.customers.stopsOf?.(customer.id).length);
    if (!stopped && !conversation.state.optedOut) return null;
    services.customers.update(customer.id, { waOptIn: true }, { sender });
    changeState(conversation.id, (state) => ({ ...state, optedOut: false }));
    return {
      text: `Done: ${config.business.name} will send you updates here again. Send "stop" at any time to end them.`,
    };
  };

  /** @type {typeof optIn} The same; a problem is told instead of thrown. */
  const tryOptIn = (conversation, intent) => {
    try {
      return optIn(conversation, intent);
    } catch (err) {
      log.error(`Updates could not be switched on again: ${errorMessage(err)}`, { conversation: conversation.id, err });
      return { text: `Sorry, something went wrong on my side. ${ASK_PERSON}` };
    }
  };

  /** Go back to what was open before the order was discussed. @param {Conversation} conversation */
  const orderSettled = (conversation) => {
    if (conversation.state.awaiting !== 'order_code') return;
    changeState(conversation.id, (state) => ({
      ...state, awaiting: state.phoneGuess ? 'phone_check' : state.pendingInterest ? 'contact' : null,
    }));
  };

  /** @param {Conversation} conversation @param {IntentResult} result @returns {Answer} */
  const trackOrder = (conversation, { codes }) => {
    /** @type {any} */
    let order = null;
    try {
      for (const code of codes.slice(0, 3)) order ??= services.orders.publicTracking(code);
    } catch (err) {
      log.error(`Order tracking failed in the chat: ${errorMessage(err)}`, { err });
      return { text: `I can't look up orders at the moment. Please try again later. ${ASK_PERSON}` };
    }
    if (order) {
      orderSettled(conversation);
      const code = formatCode(order.code);
      const note = [...(order.events ?? [])].filter((e) => e.note).sort((a, b) => b.at - a.at)[0]?.note ?? '';
      const eta = order.cancelled ? '' : formatDateTime(order.eta, config.business.locale, { dateStyle: 'medium' });
      return {
        text: [
          `Order ${code} (${order.title}): ${order.statusLabel}.`,
          note && `Latest note: ${note}`,
          eta && `Expected: ${eta}`,
          `All details: ${app.publicUrl}/track?code=${code}`,
        ].filter(Boolean).join('\n'),
      };
    }
    const asked = conversation.state.awaiting === 'order_code';
    changeState(conversation.id, (state) => ({ ...state, awaiting: 'order_code' }));
    const typed = codes.find((code) => asked || /\d/.test(code));
    if (typed) {
      return {
        text: `I can't find an order with the code ${formatCode(typed)}. Please check it and send it again: it has 8 `
          + `letters and digits, like ABCD-2345. ${ASK_PERSON}`,
      };
    }
    return {
      text: 'Sure! Please send me your tracking code. It has 8 letters and digits, like ABCD-2345, and is in your '
        + `order confirmation. ${ASK_PERSON}`,
    };
  };

  /**
   * The visitor was asked for a tracking code and sent something that is not one.
   * @param {Conversation} conversation @param {IntentResult} result @returns {Answer | null} null: go on normally
   */
  const withoutCode = (conversation, { intent, text }) => {
    if (intent === 'unknown' && /(?=\S*\d)[A-Za-z0-9-]{5,}/.test(text)) {
      return {
        text: `That doesn't look like a tracking code. It has 8 letters and digits, like ABCD-2345. ${ASK_PERSON}`,
      };
    }
    orderSettled(conversation);
    if (/\b(?:lost|don'?t have|do not have|haven'?t|forgot|no code|can'?t find|cannot find|never (?:got|received))\b/i
      .test(text.replace(/\u2019/g, "'"))) {
      return { text: 'No problem, our team can look up your order for you. Just say "talk to a person".' };
    }
    return null;
  };

  /** @param {number} limit @param {Message} inbound @param {string} [filter] @returns {Message[]} oldest first */
  const messagesBefore = (inbound, limit, filter = '') => db.all(
    `SELECT * FROM messages WHERE conversation_id = ? AND id <= ? ${filter} ORDER BY id DESC LIMIT ?`,
    inbound.conversation_id, inbound.id, limit,
  ).map(toMessage).reverse();

  /** The same words whether or not this number asked to stop: nobody learns that from the chat. */
  const START_HINT = 'If you once asked us to stop writing on WhatsApp, send START to our WhatsApp number.';
  /** Whether messages really go out by WhatsApp, so that there is a number to send START to. */
  const canWriteOnWhatsapp = () => Boolean(services.whatsapp?.status?.().canReceive);

  /**
   * A number whose country code had to be added is shown first: only the person can know whether it is right.
   * @param {Conversation} conversation @param {import('./rules.js').Contact} contact
   * @param {{ kind: InterestKind, offeringKey: string | null, message: string } | null} interest what waits for the
   *   answer; null: it was stored already, only the number is missing
   * @returns {string} the question
   */
  const askNumber = (conversation, { guess, name }, interest) => {
    const { phone, shown, typed } = /** @type {{ phone: string, shown: string, typed: string }} */ (guess);
    changeState(conversation.id, (state) => {
      const known = { phone, shown, typed, name: name || (state.phoneGuess?.name ?? '') };
      const next = askAboutPhone(state, interest ?? { kind: 'inquiry', offeringKey: null, message: '' }, known);
      return interest ? next : { ...next, pendingInterest: state.pendingInterest };
    });
    return phoneQuestion({ shown, typed });
  };
  /** A number typed with its country code is certain; what is missing is only the consent to messages there.
   * @param {{ shown: string, typed: string }} guess */
  const phoneQuestion = ({ shown, typed }) => (typed.startsWith('+')
    ? `May we write to ${shown} on WhatsApp? Please answer "yes", or send another number with its country code. `
    : `Is ${shown} your number? Please answer "yes", or send the right number with its country code. `)
    + `By answering yes you agree: "${config.legal.consentText}"`;

  /**
   * A request that nobody can answer yet, because its number was not confirmed or cannot be used, goes to the team: the
   * chat waits for a person, and the alert has the number as it was typed. Nothing is sent to that number.
   * @param {Conversation} conversation @param {string} typed @returns {string} what the visitor is told
   */
  const keepForTeam = (conversation, typed) => {
    awaitTeam(conversation.id);
    const { pendingInterest: pending } = need(conversation.id).state;
    bus.emit('chat.handoff', {
      conversation: need(conversation.id), reason: 'number_unconfirmed', text: pending?.message ?? '', number: typed,
    });
    return "I've passed your request to our team, together with the number as you typed it.";
  };

  /**
   * A number waits for "yes": the question comes back with each answer, twice at most. Then the team gets the request.
   * @param {number} id conversation @returns {string} text to add to the answer
   */
  const askAgain = (id) => {
    const conversation = need(id);
    const { awaiting, phoneGuess: guess } = conversation.state;
    if (awaiting !== 'phone_check' || !guess || guess.asks > MAX_PHONE_ASKS) return '';
    changeState(id, (state) => ({ ...state, phoneGuess: { ...guess, asks: guess.asks + 1 } }));
    if (guess.asks < MAX_PHONE_ASKS) return phoneQuestion(guess);
    // Only the consent was missing: the team has the request with this number already.
    const isKnown = db.get('SELECT 1 AS yes FROM interests WHERE conversation_id = ? AND contact_phone = ?',
      id, guess.phone);
    return isKnown && !conversation.state.pendingInterest ? '' : keepForTeam(conversation, guess.typed || guess.shown);
  };

  /** @param {number} id conversation @param {Answer} answer @returns {Answer} with the open question about a number */
  const withPhoneQuestion = (id, answer) => ({ ...answer, text: paragraphs(answer.text, askAgain(id)) });

  /**
   * The visitor was asked whether a number is right.
   * @param {Conversation} conversation @param {IntentResult} result @param {Message} inbound
   * @param {() => boolean} mayStoreContact
   * @returns {Promise<Answer | null | undefined>} undefined: the message is about something else; null: stay silent
   */
  const afterPhoneQuestion = async (conversation, result, inbound, mayStoreContact) => {
    const { text, contact } = result;
    const { phoneGuess: guess } = conversation.state;
    const plain = normalizeText(text).trim();
    // Once the team has the request, our question is no longer the last thing we said, and only a plain yes counts.
    const isOpen = guess !== null && guess.asks <= MAX_PHONE_ASKS;
    const answer = isOpen && !YES.test(plain) ? readPhoneAnswer(result, guess.phone, { offerings, normalizePhone })
      : { kind: YES.test(plain) ? 'yes' : 'unclear', name: '', rest: '' };
    if (guess && answer.kind === 'yes' && 'rest' in answer) {
      const { rest } = answer;
      changeState(conversation.id, (state) => ({
        ...state, awaiting: state.pendingInterest ? 'contact' : null, phoneGuess: null,
      }));
      const name = guess.name || answer.name;
      const thanks = takeContact(need(conversation.id), /** @type {any} */ ({
        contact: { phone: guess.phone, guess: null, email: contact.email, name, badPhone: false },
      }), inbound, mayStoreContact, { isOwn: true });
      if (!rest || thanks.handoff) return thanks;
      const more = await decide(need(conversation.id), { ...inbound, body: rest }, mayStoreContact);
      return more && { ...more, text: paragraphs(thanks.text, more.text) };
    }
    const onlyConsent = guess?.typed.startsWith('+') && !conversation.state.pendingInterest;
    if (guess && answer.kind === 'wait') return { text: paragraphs('Of course, take your time.', phoneQuestion(guess)) };
    if (guess && answer.kind === 'corrected') {
      // The digits stay with the request, so that the team can look at both when nothing else comes.
      changeState(conversation.id, (state) => ({
        ...state, awaiting: 'contact', phoneGuess: null, typedNumber: guess.typed || guess.shown,
      }));
      return { text: 'Then please send the whole number with its country code, for example +1 555 010 0200, or an e-mail '
        + 'address.' };
    }
    if (answer.kind === 'withdrawn' && !onlyConsent) {
      changeState(conversation.id, dropContactRequest);
      return { text: "No problem! I'm still here if you have any questions." };
    }
    if (answer.kind !== 'withdrawn' && (contact.phone || contact.email || contact.guess || contact.badPhone
      || !NO.test(plain))) return undefined;
    if (onlyConsent) {
      // Only the consent is missing: the team has the request with the number.
      changeState(conversation.id, (state) => ({ ...state, awaiting: null, phoneGuess: null }));
      return { text: "All right, we won't write to that number on WhatsApp. Our team has your request." };
    }
    changeState(conversation.id, (state) => ({ ...state, awaiting: 'contact', phoneGuess: null }));
    return { text: 'Then please send your WhatsApp number with its country code, for example +1 555 010 0200, or an '
      + 'e-mail address.' };
  };

  /** The newest request that was stored from this conversation, while it is open. @param {number} id */
  const openRequest = (id) => db.get('SELECT * FROM interests WHERE conversation_id = ? '
    + "AND status NOT IN ('converted', 'lost') AND created_at > ? ORDER BY id DESC LIMIT 1",
  id, clock.now() - 24 * 60 * 60 * 1000);

  /** Whether an open request from this conversation has addresses of an earlier one. @param {Conversation} conversation */
  const hasBorrowed = ({ id, state }) => state.borrowed.some(([interest]) => db.get(
    "SELECT 1 AS yes FROM interests WHERE id = ? AND conversation_id = ? AND status NOT IN ('converted', 'lost')",
    interest, id));

  /** A number that was confirmed after the request was stored belongs to it. @param {Conversation} conversation
   * @param {Customer} customer @returns {boolean} false: there is no open one */
  const completeRequest = (conversation, customer) => {
    const open = openRequest(conversation.id);
    if (!open || open.customer_id !== customer.id) return false;
    const { name, phone = null, email = null } = contactOf(conversation) ?? {};
    if ((open.contact_phone !== null && open.contact_phone !== phone)
      || (open.contact_email !== null && open.contact_email !== email)) {
      // It keeps the addresses it came with.
      addNote(/** @type {any} */ (open), `${ALSO_GAVE} ${[name, phone && `+${phone}`, email].filter(Boolean).join(', ')}`);
      return true;
    }
    storeInterest(conversation, { customer, noted: '' }, {
      kind: /** @type {InterestKind} */ (open.kind), offeringKey: /** @type {string | null} */ (open.offering_key),
      message: '',
    });
    return true;
  };

  /**
   * @param {Conversation} conversation @param {IntentResult} result @param {Message} inbound
   * @param {() => boolean} mayStoreContact @param {{ isOwn?: boolean }} [options] see `ContactRules`
   * @returns {Answer}
   */
  const takeContact = (conversation, { contact }, inbound, mayStoreContact, options = {}) => {
    // What answers our question for the own number, or whether it is right, is the own number, also the second time.
    const isOwn = options.isOwn || (conversation.channel === 'web'
      && ['contact', 'phone_check'].includes(conversation.state.awaiting ?? ''));
    const { pendingInterest: pending, capturedInterest: captured, contactAsks } = conversation.state;
    const said = () => messagesBefore(inbound, 3, "AND direction = 'in'").map((m) => m.body).join('\n');
    if (conversation.channel === 'web' && contact.guess && !contact.email) {
      const { rest, phone } = contact.guess;
      const { awaiting, phoneGuess: asked } = conversation.state;
      if (awaiting === 'phone_check' && asked?.phone === phone && asked.asks > 0) {
        return {
          text: askAgain(conversation.id) || `Our team has this number. Please answer "yes" if ${asked.shown} is right.`,
        };
      }
      // "07911 …, evenings are best": more about the request itself.
      const wish = pending && rest.split(' ').length > 2
        ? { ...pending, message: clipText(paragraphs(pending.message, rest), 1500) } : pending;
      // A request that was stored already needs only the number.
      const isStored = hasBorrowed(conversation) || openRequest(conversation.id) !== undefined;
      return { text: askNumber(conversation, contact, wish
        ?? (isStored ? null : { kind: 'inquiry', offeringKey: null, message: clipText(said(), 1500) })) };
    }
    try {
      const saved = saveContact(conversation, contact, { consent: contactAsks > 0, mayStoreContact, isOwn });
      const { noted, completed } = saved;
      const thanks = `Thank you${contact.name && (!noted || completed) ? `, ${contact.name}` : ''}!`;
      // Only what was just typed is repeated: stored details of a customer are nobody else's business.
      const way = conversation.channel === 'web' && contact.phone ? ` on +${contact.phone}`
        : contact.email ? ` at ${contact.email}` : ' here';
      const canStart = conversation.channel === 'web' && contact.phone && canWriteOnWhatsapp();
      if (!pending && completed) {
        const now = need(conversation.id);
        const mayWrite = !contact.phone || now.state.contactConsent || now.state.unconfirmed;
        // Typed without having been asked, so nobody has agreed to messages there yet.
        const next = contact.guess ? askNumber(now, contact, null) : mayWrite ? '' : askNumber(now, {
          ...contact,
          guess: { phone: contact.phone ?? '', shown: `+${contact.phone}`, typed: `+${contact.phone}`, rest: '' },
        }, null);
        return {
          text: paragraphs(`${thanks} Your request has your own contact details now. We'll get back to you${way}.`
            + (canStart && !next ? ` ${START_HINT}` : ''), next),
        };
      }
      if (!pending && saved.customer && isOwn && completeRequest(need(conversation.id), saved.customer)) {
        return { text: `${thanks} I've noted your contact details.` };
      }
      if (!pending && saved.customer && noted && noteOnRequest(need(conversation.id), noted)) {
        return { text: `${thanks} I've added these contact details to your request, so that our team sees them.` };
      }
      if (!pending && saved.kept) return { text: `${thanks} I've noted your contact details.` };
      if (!pending && captured && isSameInterest(conversation.state, captured, clock.now())) {
        return { text: `${thanks} I've noted your contact details.` };
      }
      const interest = pending ?? { kind: /** @type {const} */ ('inquiry'), offeringKey: null, message: said() };
      const about = offerings.find((o) => o.key === interest.offeringKey)?.name;
      const { customer } = saved;
      if (!customer) {
        leaveToTeam(conversation);
        return {
          text: `${thanks} I've passed your request${about ? ` about "${about}"` : ''} to our team. `
            + "We'll get back to you.",
        };
      }
      storeInterest(conversation, { customer, noted }, interest);
      /** The question about a number that came along. */
      const next = conversation.channel === 'web' && contact.guess
        ? askNumber(need(conversation.id), contact, null) : '';
      if (noted && !isOwn) {
        return {
          text: paragraphs(`${thanks} I've passed your request${about ? ` about "${about}"` : ''} to our team, together `
            + 'with these contact details.', next),
        };
      }
      return {
        text: paragraphs(`${thanks} I've passed your request${about ? ` about "${about}"` : ''} to our team. `
          + `We'll get back to you${way}.${canStart ? ` ${START_HINT}` : ''}`, next),
      };
    } catch (err) {
      log.error(`Contact details from the chat could not be stored: ${errorMessage(err)}`, {
        conversation: conversation.id, err,
      });
      return COULD_NOT_SAVE;
    }
  };

  /**
   * Somebody left a number nobody can write to, without having been asked for one.
   * @param {Conversation} conversation @param {Message} inbound @returns {Answer}
   */
  const refusePhone = (conversation, inbound) => {
    if (customerToAnswer(conversation)) return { text: BAD_PHONE };
    changeState(conversation.id, (state) => askForContact(state, {
      kind: 'inquiry', offeringKey: null, message: clipText(paragraphs(state.pendingInterest?.message ?? '', inbound.body), 1500),
    }));
    return { text: `${BAD_PHONE} By sending it you agree: "${config.legal.consentText}"` };
  };

  /**
   * The matter would end here, but there are digits that nobody can use: the team gets the request with them.
   * @param {Conversation} conversation @param {PendingInterest | null} pending the request, with what was added just now
   * @returns {string} what the visitor is told; '' when there are no digits
   */
  const leaveDigits = ({ id }, pending) => {
    const { typedNumber } = need(id).state;
    if (!typedNumber) return '';
    changeState(id, (state) => ({ ...state, awaiting: null, pendingInterest: pending }));
    return keepForTeam(need(id), typedNumber);
  };

  /**
   * Contact details were asked for and the message has none.
   * @param {Conversation} conversation @param {IntentResult} result
   * @returns {Answer | null} null: the message asks something else, which deserves an answer first
   */
  const withoutContact = (conversation, { intent, text, contact }) => {
    const { id, state: { contactAsks, typedNumber: before } } = conversation;
    const digits = need(id).state.typedNumber;
    const insists = digits !== '' && INSISTS.test(normalizeText(text).trim());
    if (intent === 'decline' && !insists) {
      changeState(id, dropContactRequest);
      return { text: "No problem! I'm still here if you have any questions." };
    }
    const newName = Boolean(contact.name && conversation.state.pendingInterest && !conversation.state.pendingInterest.name);
    if (newName) {
      changeState(id, (state) => ({
        ...state, pendingInterest: state.pendingInterest && { ...state.pendingInterest, name: contact.name },
      }));
    }
    const { pendingInterest: pending } = need(id).state;
    const isEmpty = text.trim() === contact.typed || ['ack', 'thanks', 'bye', 'greeting'].includes(intent);
    const interest = {
      kind: pending?.kind ?? 'inquiry',
      offeringKey: pending?.offeringKey ?? null,
      // "In oak, two metres long": more about the request itself.
      message: isEmpty ? pending?.message ?? '' : clipText(paragraphs(pending?.message ?? '', text), 1500),
    };
    // The first number that cannot be used always gets the reason, so that the next one can be right.
    const isOver = contactAsks >= MAX_CONTACT_ASKS && !(contact.badPhone && !before);
    const asksNothing = !text.includes('?') && ['unknown', 'greeting', 'thanks', 'bye', 'ack', 'decline'].includes(intent);
    if (digits && isOver && (asksNothing || contact.badPhone)) {
      return { text: `Thank you! ${leaveDigits(conversation, { ...interest, name: pending?.name ?? '' })}` };
    }
    if (contact.badPhone) {
      changeState(id, (state) => askForContact(state, interest));
      return { text: BAD_PHONE };
    }
    if (newName && asksNothing) {
      return {
        text: `Thank you, ${contact.name}! Which WhatsApp number (with country code) or e-mail address can we use?`,
      };
    }
    if (intent === 'ack') {
      return { text: 'Great! Please send your name and a WhatsApp number (with country code) or an e-mail address.' };
    }
    if ((intent !== 'unknown' && !insists) || text.includes('?')) return null;
    if (contactAsks >= MAX_CONTACT_ASKS) {
      changeState(id, dropContactRequest);
      return {
        text: "No problem, let's leave it there. If you'd like us to get back to you, send your number or e-mail any "
          + `time. ${ASK_PERSON}`,
      };
    }
    changeState(id, (state) => askForContact(state, interest));
    return {
      text: 'Got it. So that our team can get back to you, please send a WhatsApp number (with country code) or an '
        + 'e-mail address.',
    };
  };

  /**
   * A second, shorter request below an answer; after that the matter is dropped.
   * @param {Conversation} conversation @param {IntentResult} result
   */
  const remindOfContact = (conversation, { intent, offering, text }) => {
    const { contactAsks, pendingInterest: pending } = conversation.state;
    // "A walnut table, 2 m" after "Get a quote" says what the quote is for.
    const pendingInterest = pending && intent === 'offering' ? {
      ...pending,
      offeringKey: pending.offeringKey ?? offering?.key ?? null,
      message: clipText(paragraphs(pending.message, text), 1500),
    } : pending;
    if (contactAsks >= MAX_CONTACT_ASKS || !pendingInterest) {
      const told = leaveDigits(conversation, pendingInterest);
      if (!told) changeState(conversation.id, dropContactRequest);
      return told;
    }
    changeState(conversation.id, (state) => askForContact(state, pendingInterest));
    return "If you'd like us to follow up, just send a WhatsApp number (with country code) or an e-mail address.";
  };

  /**
   * Stage 6: the visitor wants something.
   * @param {Conversation} conversation
   * @param {{ kind: InterestKind, offeringKey: string | null, message: string }} wanted
   * @param {IntentResult} result
   * @param {{ guessed: boolean, mayAsk: boolean, mayStoreContact: () => boolean }} options
   *   `guessed`: only the model says so
   * @returns {{ note: string, failed?: boolean }} text to add to the answer
   */
  const captureInterest = (conversation, wanted, result, { guessed, mayAsk, mayStoreContact }) => {
    const { state, channel } = conversation;
    const now = clock.now();
    const repeated = isSameInterest(state, wanted, now, { ignoreKind: guessed });
    if (repeated && (guessed || !result.explicit)) return { note: '' };
    const last = state.capturedInterest;
    const interest = {
      ...wanted,
      // "Yes, I'd like to order": it is about what was discussed before.
      offeringKey: wanted.offeringKey ?? state.pendingInterest?.offeringKey
        ?? (last && isSameInterest(state, last, now) ? last.offeringKey : null),
    };
    const { contact } = result;
    try {
      const given = contact.phone || contact.email;
      if (channel === 'web' && contact.guess && !given) {
        return { note: askNumber(conversation, contact, interest) };
      }
      // A number waits for "yes": the wish waits with it, and the question comes back.
      if (channel === 'web' && state.awaiting === 'phone_check' && state.phoneGuess && !given) {
        const { phoneGuess: guess, pendingInterest: pending } = state;
        if (guessed) return { note: askAgain(conversation.id) };
        changeState(conversation.id, (s) => ({
          ...askForContact(s, {
            ...interest, message: clipText(paragraphs(pending?.message ?? '', interest.message), 1500),
          }),
          awaiting: 'phone_check',
          contactAsks: s.contactAsks,
          phoneGuess: { ...guess, asks: Math.min(guess.asks, MAX_PHONE_ASKS) },
        }));
        return { note: askAgain(conversation.id) };
      }
      const known = given ? null : customerToAnswer(conversation);
      const saved = given ? saveContact(conversation, contact, { consent: state.contactAsks > 0, mayStoreContact })
        : known && { customer: known, noted: '' };
      if (saved) {
        const { customer, noted } = saved;
        if (customer) storeInterest(conversation, { customer, noted }, interest);
        else leaveToTeam(conversation);
        const question = channel === 'web' && contact.guess ? askNumber(need(conversation.id), contact, null) : '';
        return { note: paragraphs(repeated ? '' : "I've passed your request to our team. They will get back to you.",
          question) };
      }
    } catch (err) {
      log.error(`An interest from the chat could not be stored: ${errorMessage(err)}`, {
        conversation: conversation.id, err,
      });
      return { note: '', failed: true };
    }
    if (channel === 'whatsapp' || !mayAsk) return { note: '' };
    if (state.awaiting === 'contact') {
      if (state.contactAsks >= MAX_CONTACT_ASKS) {
        const told = leaveDigits(conversation, askForContact(state, interest).pendingInterest);
        if (!told) changeState(conversation.id, dropContactRequest);
        return { note: told };
      }
      changeState(conversation.id, (s) => askForContact(s, interest));
      return { note: "Just send your name and a WhatsApp number or an e-mail address, and we'll follow up on this." };
    }
    if (state.contactAsks >= MAX_CONTACT_ASKS && !result.explicit) return { note: '' };
    changeState(conversation.id, (s) => askForContact(s, interest));
    return {
      note: 'Would you like us to follow up? Please send your name and a WhatsApp number (with country code) or an '
        + `e-mail address. By sending them you agree: "${config.legal.consentText}"`,
    };
  };

  /** @param {string} text @returns {import('./rules.js').KbHit[]} */
  const searchKb = (text) => {
    try {
      return services.kb?.search(text, 4) ?? [];
    } catch (err) {
      log.error(`The knowledge base search failed: ${errorMessage(err)}`, { err });
      return [];
    }
  };

  /** @param {Conversation} conversation @param {Message} inbound @param {import('./rules.js').KbHit[]} kbHits */
  const askModel = async (conversation, inbound, kbHits) => {
    if (!ai.available()) return null;
    const history = messagesBefore(inbound, HISTORY + 1).slice(0, -1);
    push(conversation, 'typing', { active: true });
    try {
      return await ai.reply({ conversation, history, text: inbound.body, kbHits });
    } finally {
      push(conversation, 'typing', { active: false });
    }
  };

  /**
   * Somebody writes about the end of messages, but not clearly enough to act on it. How to end them is said in any
   * case; what else the message asks gets its answer from the rules.
   * @param {Conversation} conversation @param {Message} inbound @param {IntentResult} result
   * @param {() => boolean} mayStoreContact @returns {Promise<Answer>}
   */
  const explainStop = async (conversation, inbound, result, mayStoreContact) => {
    if (result.forTeam) {
      return { text: paragraphs(chat.handoffMessage, STOP_HINT), handoff: 'assistant' };
    }
    const hint = { text: ruleReply(result, { config }) };
    if (!result.besides) return hint;
    // Not a matter for the model: it could promise an end of the updates that never comes.
    const rest = { ...inbound, body: result.besides };
    const answer = await decide(conversation, rest, mayStoreContact, { useModel: false });
    return !answer || answer.fallback ? hint : { ...answer, text: paragraphs(answer.text, STOP_HINT) };
  };

  /** @param {string} text */
  const onlyDigits = (text) => text.replace(/\D/g, '');

  /**
   * Stages 3 to 6 of SPEC §6, except the opt-out.
   * @param {Conversation} conversation @param {Message} inbound @param {() => boolean} mayStoreContact
   * @param {{ useModel?: boolean }} [options]
   * @returns {Promise<Answer | null>} null: no answer
   */
  const decide = async (conversation, inbound, mayStoreContact, { useModel = true } = {}) => {
    const { channel, state } = conversation;
    const previous = db.get(
      "SELECT body FROM messages WHERE conversation_id = ? AND id < ? AND direction = 'out' ORDER BY id DESC LIMIT 1",
      conversation.id, inbound.id,
    );
    const result = detectIntent(inbound.body, {
      channel, state, offerings, normalizePhone,
      business: config.business.name, ownPhone: conversation.wa_phone,
      orderExists: (code) => Boolean(services.orders?.getOrderByCode?.(code)),
      numberInvited: previous !== undefined && invitesNumber(previous.body),
    });
    if (channel === 'web') {
      const { phone, email, guess: usable, typed } = result.contact;
      if (typed && !phone && !email && !usable && !state.typedNumber) {
        changeState(conversation.id, (s) => ({ ...s, typedNumber: typed }));
      }
      // Asked and answered: the team has the request, and the visitor sends the same digits again.
      if (state.typedNumber && state.awaiting === null && state.pendingInterest && result.intent === 'unknown'
        && onlyDigits(inbound.body) === onlyDigits(state.typedNumber)) {
        return { text: 'Our team has this number and your request.' };
      }
    }
    if (channel === 'web' && state.awaiting === 'phone_check' && state.phoneGuess && state.phoneGuess.asks > 0) {
      const answer = await afterPhoneQuestion(conversation, result, inbound, mayStoreContact);
      if (answer !== undefined) return answer;
    }
    if (result.intent === 'handoff') {
      if (channel === 'web' && (result.contact.phone || result.contact.email)) {
        try {
          const { customer, noted } = saveContact(conversation, result.contact, {
            consent: state.contactAsks > 0, mayStoreContact,
          });
          if (customer && noted) noteOnRequest(need(conversation.id), noted);
        } catch (err) {
          log.warn(`Contact details could not be stored: ${errorMessage(err)}`, { conversation: conversation.id });
        }
      }
      return { text: chat.handoffMessage, handoff: 'visitor_request' };
    }
    if (result.intent === 'stop_unclear') return explainStop(conversation, inbound, result, mayStoreContact);
    if (result.intent === 'track_order') return withPhoneQuestion(conversation.id, trackOrder(conversation, result));
    if (state.awaiting === 'order_code') {
      const answer = withoutCode(conversation, result);
      if (answer) return withPhoneQuestion(conversation.id, answer);
    }
    const { guess } = result.contact;
    if (channel === 'web' && result.intent === 'contact' && guess?.rest && !result.contact.email
      && (guess.rest.includes('?') || result.buying)) {
      // "07911 …. Do you deliver?": the answer comes first, and the question about the number goes with it.
      takeContact(conversation, result, inbound, mayStoreContact);
      changeState(conversation.id, (s) => ({ ...s, phoneGuess: s.phoneGuess && { ...s.phoneGuess, asks: 0 } }));
      return decide(need(conversation.id), { ...inbound, body: guess.rest }, mayStoreContact, { useModel });
    }
    if (result.intent === 'contact') return takeContact(need(conversation.id), result, inbound, mayStoreContact);
    if (state.awaiting === 'contact') {
      const answer = withoutContact(conversation, result);
      if (answer) return answer;
    } else if (channel === 'web' && result.contact.badPhone && result.intent === 'unknown') {
      return refusePhone(conversation, inbound);
    }

    const kbHits = searchKb(inbound.body);
    const answer = useModel ? await askModel(conversation, inbound, kbHits) : null;
    // Read again: an admin may have taken over, or written, while the model was thinking.
    const current = need(conversation.id);
    if (current.mode === 'human') return null;

    const text = answer?.reply ?? ruleReply(result, { config, kb: kbHits });
    const fallback = !answer && isFallback(result, text);
    const needsHuman = answer?.needsHuman === true;
    let note = '';
    if (result.buying || answer?.interest) {
      const captured = captureInterest(current, {
        kind: result.buying ?? 'inquiry',
        offeringKey: result.offering?.key ?? answer?.interest?.offeringKey ?? null,
        message: answer?.interest?.summary || clipText(inbound.body, 1500),
      }, result, { guessed: !result.buying, mayAsk: !needsHuman, mayStoreContact });
      if (captured.failed) return { ...COULD_NOT_SAVE, text: paragraphs(text, COULD_NOT_SAVE.text) };
      note = captured.note;
    } else if (current.state.awaiting === 'phone_check' && !needsHuman) {
      note = askAgain(current.id);
    } else if (current.state.awaiting === 'contact' && !['greeting', 'thanks', 'bye', 'ack'].includes(result.intent)) {
      note = needsHuman ? '' : remindOfContact(current, result);
    }
    if (needsHuman) return { text: paragraphs(text, note, chat.handoffMessage), handoff: 'assistant' };
    if (fallback && limits.unsureTooOften(current)) {
      return { text: `${UNSURE} ${chat.handoffMessage}`, handoff: 'not_sure', fallback };
    }
    return { text: paragraphs(text, note), fallback };
  };

  /** @param {Conversation} conversation @param {string} reason */
  const handOff = (conversation, reason) => {
    changeState(conversation.id, (state) => ({ ...state, awaiting: null }));
    awaitTeam(conversation.id, { mode: 'human' });
    const last = db.get("SELECT body FROM messages WHERE conversation_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1",
      conversation.id);
    bus.emit('chat.handoff', { conversation: need(conversation.id), reason, text: String(last?.body ?? '') });
  };

  /**
   * @param {Message} inbound @param {() => boolean} mayStoreContact
   * @returns {Promise<{ replies: Message[], settled?: boolean }>} the answers that were sent; `settled`: the message
   *   needs none
   */
  const respond = async (inbound, mayStoreContact) => {
    const conversation = need(inbound.conversation_id);
    const mayAnswer = inbound.meta.autoReply !== false;
    // Counts at any time, also while a person is answering (SPEC §14).
    const { intent } = detectIntent(inbound.body, {
      channel: conversation.channel, normalizePhone, business: config.business.name, ownPhone: conversation.wa_phone,
    });
    const optingOut = intent === 'opt_out';
    const mayConfirm = mayAnswer && limits.mayConfirmConsent(conversation);
    /** The way back must work wherever "stop" works. */
    const optedIn = optingOut ? null : tryOptIn(conversation, intent);
    const isConsent = optingOut || optedIn !== null;
    if (isConsent ? !optingOut && !mayConfirm : conversation.mode === 'human' || !mayAnswer) {
      return { replies: [], settled: isConsent };
    }
    const stop = isConsent ? null : limits.reached(conversation);
    if (stop) {
      changeState(conversation.id, (state) => ({
        ...state, stopped: stop, stoppedAt: clock.now(), stoppedBy: inbound.id,
      }));
      // Said once: from here on the person waits for somebody, and must not think that nobody reads this.
      const notice = send(need(conversation.id), {
        sender: 'bot', body: chat.handoffMessage, meta: { replyTo: inbound.id },
      });
      handOff(conversation, stop);
      return { replies: [notice] };
    }
    /** @type {Answer | null} */
    let answer;
    try {
      answer = optingOut ? optOut(conversation, mayConfirm)
        : optedIn ?? await decide(conversation, inbound, mayStoreContact);
    } catch (err) {
      log.error(`The chat engine failed: ${errorMessage(err)}`, { conversation: conversation.id, err });
      answer = { text: `Sorry, something went wrong on my side. ${ASK_PERSON}` };
    }
    if (!answer || !mayAnswer) return { replies: [], settled: isConsent };
    // Read again: the customer may have been anonymised in the meantime, and the old address must not come back.
    const current = need(conversation.id);
    if (current.channel === 'whatsapp' && !current.wa_phone && !current.wa_user_id) return { replies: [], settled: true };
    const reply = send(current, {
      sender: 'bot',
      body: answer.text,
      meta: {
        replyTo: inbound.id, ...(answer.fallback ? { fallback: true } : {}), ...(isConsent ? { consent: true } : {}),
      },
    });
    if (answer.handoff) handOff(conversation, answer.handoff);
    return { replies: [reply] };
  };

  /**
   * A message got no answer and none is coming: its writer waits for the team, whatever the reason. Nobody may fall
   * between the assistant and the owner.
   * @param {Message} inbound @param {boolean} wasWaiting
   */
  const stayUnanswered = (inbound, wasWaiting) => {
    const conversation = need(inbound.conversation_id);
    // Somebody of the team wrote, or closed the chat, in the meantime.
    if (conversation.status === 'closed' || conversation.unread_admin === 0) return;
    if (conversation.mode === 'ai') awaitTeam(conversation.id);
    bus.emit('chat.waiting', {
      conversation: need(conversation.id), message: inbound, isNew: conversation.mode === 'ai' && !wasWaiting,
    });
  };

  /** @param {InboundInput} input @param {string} body @returns {Promise<InboundResult>} */
  const receive = async ({
    conversationId, sender, clientId, meta, mayStoreContact = () => true, answered = false,
  }, body) => {
    const conversation = need(conversationId);
    const details = isPlainObject(meta) ? meta : {};
    const key = cleanText(clientId ?? details.providerId, 300) || null;
    const known = findDuplicate(conversation, key);
    if (known) return { inbound: known, replies: repliesTo(known), duplicate: true };

    const inbound = db.tx(() => {
      const message = insertMessage(conversation.id, {
        direction: 'in',
        sender: sender === 'customer' || sender === 'visitor' ? sender
          : conversation.channel === 'web' ? 'visitor' : 'customer',
        body,
        meta: details,
        clientId: key,
      });
      write(conversation.id, {
        last_inbound_at: message.created_at,
        unread_admin: conversation.unread_admin + 1,
        ...(conversation.status === 'closed' ? { status: 'open' } : {}),
      });
      return message;
    });
    // Before anybody hears of the message: once the assistant answers again, nobody has to be called for it.
    if (conversation.mode === 'human' && details.autoReply !== false && limits.isOver(conversation, body)) {
      // A person was promised: the chat goes on waiting until somebody of the team has opened it.
      write(conversation.id, { mode: 'ai' });
      changeState(conversation.id, (state) => ({ ...state, stopped: null, stoppedAt: 0, stoppedBy: 0 }));
      pushMode(conversation.id);
    }
    const event = { conversation: need(conversation.id), message: inbound };
    if (conversation.last_inbound_at === null) bus.emit('chat.started', event);
    bus.emit('chat.message', event);

    /** @type {{ replies: Message[], settled?: boolean }} */
    let outcome;
    try {
      outcome = await respond(inbound, mayStoreContact);
    } catch (err) {
      log.error(`A chat message was stored but could not be answered: ${errorMessage(err)}`, { err });
      outcome = { replies: repliesTo(inbound) };
    }
    const { replies, settled = false } = outcome;
    if (replies.length === 0 && !settled && !answered) stayUnanswered(inbound, conversation.status === 'pending_human');
    return { inbound, replies, duplicate: false };
  };

  /** Last piece of work per conversation; never rejects. @type {Map<number, Promise<void>>} */
  const queues = new Map();

  /** @template T @param {number} id @param {() => Promise<T>} work @returns {Promise<T>} */
  const inOrder = (id, work) => {
    const result = (queues.get(id) ?? Promise.resolve()).then(work);
    const settled = result.then(() => {}, () => {}).then(() => {
      if (queues.get(id) === settled) queues.delete(id);
    });
    queues.set(id, settled);
    return result;
  };

  /** Whether the last message of the customer has a later answer. @param {number} id conversation */
  const isAnswered = (id) => {
    const last = db.get('SELECT direction FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', id);
    return last?.direction !== 'in';
  };

  /** @param {string} text @returns {string} */
  const messageText = (text) => {
    const body = cleanText(text, MAX_TEXT, { multiline: true });
    if (!body) throw validationError({ text: 'Enter a message.' });
    return body;
  };

  /* ------------------------------------------------------------------------------------------ service */

  return {
    getConversation,

    getOrCreateWebConversation(visitor) {
      return db.tx(() => {
        const customerId = visitor.customer_id ?? null;
        const row = db.get(
          "SELECT * FROM conversations WHERE visitor_id = ? AND channel = 'web' AND status <> 'closed' "
            + 'ORDER BY id DESC LIMIT 1',
          visitor.id,
        );
        if (row) {
          // The visitor may have filled in the form on the page in the meantime.
          const known = need(row.id);
          if (customerId !== null && hasNoCustomer(known)) write(known.id, { customer_id: customerId });
          return need(known.id);
        }
        const id = createConversation('web', { visitor_id: visitor.id, customer_id: customerId });
        insertMessage(id, { direction: 'out', sender: 'bot', body: chat.greeting, meta: { greeting: true } });
        return need(id);
      });
    },

    getOrCreateWhatsappConversation({ phone, userId, name }) {
      const digits = String(phone ?? '').replace(/\D/g, '') || null;
      const user = cleanText(userId, 200) || null;
      if (!digits && !user) throw validationError({ phone: 'A phone number or a WhatsApp user id is required.' });

      // With "+", because stored digits always include the country code and must not get another one.
      /** @type {number | null} */
      let customerId = null;
      try {
        const known = (digits && services.customers.getByPhone(`+${digits}`)) || (user
          && db.get('SELECT id FROM customers WHERE wa_user_id = ?', user));
        customerId = (known || services.customers.upsertByContact({
          ...(name ? { name } : {}),
          ...(digits ? { phone: `+${digits}` } : {}),
          ...(user ? { waUserId: user } : {}),
          source: 'whatsapp',
        }, { trusted: true }))?.id ?? null;
      } catch (err) {
        // The conversation matters more than the customer record; the next message tries again.
        log.warn(`No customer record for a WhatsApp contact: ${errorMessage(err)}`);
      }

      return db.tx(() => {
        const { sql, params } = samePerson({ wa_phone: digits, wa_user_id: user });
        const row = db.get(
          `SELECT * FROM conversations WHERE channel = 'whatsapp' AND status <> 'closed' AND ${sql} `
            + 'ORDER BY id DESC LIMIT 1',
          params,
        );
        if (!row) {
          return need(createConversation('whatsapp', { wa_phone: digits, wa_user_id: user, customer_id: customerId }));
        }
        /** @type {Record<string, import('../db.js').SqlValue>} */
        const values = {};
        // Answers go to where the person wrote from last.
        if (digits && row.wa_phone !== digits) values.wa_phone = digits;
        if (user && row.wa_user_id !== user) values.wa_user_id = user;
        // The number may have moved to another customer in the meantime (SPEC §14).
        if (customerId !== null && row.customer_id !== customerId) values.customer_id = customerId;
        if (Object.keys(values).length > 0) write(row.id, values);
        return need(row.id);
      });
    },

    listConversations(options = {}) {
      const { limit, offset } = paging(options);
      /** @type {string[]} */
      const where = [];
      /** @type {string[]} */
      const params = [];
      for (const column of /** @type {const} */ (['status', 'channel'])) {
        const value = options[column];
        if (typeof value !== 'string' || value === '') continue;
        if (value === 'pending_human') {
          where.push(waitsForPerson('c'));
          continue;
        }
        where.push(`c.${column} = ?`);
        params.push(value);
      }
      const q = cleanText(options.q, 200);
      if (q) {
        const customer = customerSearch(q, 'cu');
        where.push(`(${customer.sql} OR c.wa_phone LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages x `
          + "WHERE x.conversation_id = c.id AND x.body LIKE ? ESCAPE '\\'))");
        params.push(...customer.params, likePattern(q), likePattern(q));
      }
      const from = 'FROM conversations c LEFT JOIN customers cu ON cu.id = c.customer_id '
        + `${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}`;
      const rows = db.all(
        `SELECT c.*, ${waitsForPerson('c')} AS waiting, cu.name AS customer_name, cu.phone AS customer_phone, cu.email AS customer_email ${from} `
          + 'ORDER BY c.last_message_at DESC, c.id DESC LIMIT ? OFFSET ?',
        ...params, limit, offset,
      );
      const items = rows.map((row) => {
        const last = db.get(
          'SELECT id, direction, sender, body, created_at FROM messages WHERE conversation_id = ? '
            + 'ORDER BY id DESC LIMIT 1',
          row.id,
        );
        const preview = last ? { ...last, body: clipText(last.body.replace(/\s+/g, ' '), PREVIEW_CHARS) } : null;
        return /** @type {any} */ ({ ...toConversation(row), last_message: preview });
      });
      return { items, total: Number(db.get(`SELECT COUNT(*) AS n ${from}`, ...params)?.n) };
    },

    listMessages(conversationId, { afterId, limit } = {}) {
      const wanted = Math.trunc(Number(limit ?? 200));
      const max = Number.isFinite(wanted) ? clamp(wanted, 1, 500) : 200;
      const after = Math.trunc(Number(afterId ?? NaN));
      if (Number.isFinite(after)) {
        return db.all(
          'SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT ?',
          asId(conversationId), after, max,
        ).map(toMessage);
      }
      return db.all(
        'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', asId(conversationId), max,
      ).map(toMessage).reverse();
    },

    async handleInbound(input) {
      const body = messageText(input.text);
      const { id } = need(input.conversationId);
      return inOrder(id, () => receive(input, body));
    },

    async sendAdminMessage(conversationId, text, { adminId = null, via = 'admin' } = {}) {
      const body = messageText(text);
      const conversation = need(conversationId);
      assertCurrent(conversation);
      // Before sending, so that a model answer in progress is dropped from here on.
      changeState(conversation.id, (state) => ({ ...state, awaiting: null, stopped: null }));
      write(conversation.id, { mode: 'human', status: 'open', unread_admin: 0 });
      if (conversation.mode !== 'human' || conversation.status !== 'open') pushMode(conversation.id);
      return send(need(conversation.id), {
        sender: 'admin',
        body,
        meta: { via, ...(adminId === null ? {} : { adminId }) },
        deliver: via !== 'owner_device',
      });
    },

    addBotMessage(conversationId, text, meta = {}) {
      return send(need(conversationId), { sender: 'bot', body: messageText(text), meta });
    },

    mayAutoReply: (conversationId) => limits.reached(need(conversationId)) === null,

    setMode(conversationId, mode) {
      if (!MODES.includes(mode)) throw validationError({ mode: `Must be one of: ${MODES.join(', ')}.` });
      const conversation = need(conversationId);
      // Back to the assistant means that nobody is waiting for a person any more.
      const status = mode === 'ai' && conversation.status === 'pending_human' ? 'open' : conversation.status;
      // "ai off" in a chat where the assistant only paused: from now on it must not come back by itself.
      if (mode !== conversation.mode || status !== conversation.status || conversation.state.stopped !== null) {
        write(conversation.id, { mode, status });
        // Somebody of the team looked after it, so what happened before is no reason to stop again.
        const last = db.get('SELECT MAX(id) AS id FROM messages WHERE conversation_id = ?', conversation.id);
        changeState(conversation.id, (state) => ({ ...state, stopped: null, countFrom: Number(last?.id ?? 0) }));
        pushMode(conversation.id);
      }
      return need(conversation.id);
    },

    setStatus(conversationId, status) {
      if (!STATUSES.includes(status)) throw validationError({ status: `Must be one of: ${STATUSES.join(', ')}.` });
      const conversation = need(conversationId);
      if (status !== conversation.status) {
        assertCurrent(conversation);
        write(conversation.id, { status });
        pushMode(conversation.id);
      }
      return need(conversation.id);
    },

    markRead(conversationId) {
      const conversation = need(conversationId);
      if (conversation.unread_admin > 0) write(conversation.id, { unread_admin: 0 });
      // Where the assistant has answered and goes on answering, the team knows now, and that was all that was missing.
      // Somebody whom nobody has answered goes on waiting: whoever only looks may be interrupted.
      if (conversation.mode === 'ai' && conversation.status === 'pending_human' && isAnswered(conversation.id)) {
        write(conversation.id, { status: 'open' });
        pushMode(conversation.id);
      }
      return need(conversation.id);
    },

    seenOnPhone({ phone, userId }) {
      const { sql, params } = samePerson({ wa_phone: phone, wa_user_id: userId });
      const row = db.get(`SELECT id FROM conversations WHERE channel = 'whatsapp' AND status <> 'closed' AND ${sql} `
        + 'ORDER BY id DESC LIMIT 1', params);
      if (!row) return;
      write(Number(row.id), { status: 'open', unread_admin: 0 });
      pushMode(Number(row.id));
    },

    formSubmitted(visitorId, customerId, { kind, offeringKey }) {
      const rows = db.all(
        "SELECT id FROM conversations WHERE visitor_id = ? AND channel = 'web' AND status <> 'closed'", visitorId,
      );
      for (const { id } of rows) {
        try {
          if (hasNoCustomer(need(id))) {
            write(id, { customer_id: customerId });
            changeState(id, (state) => ({ ...state, unconfirmed: false }));
          }
          // The newest addresses of this browser are the ones of the form.
          const typed = earlierRequest(need(id));
          if (typed) {
            changeState(id, (state) => ({
              ...state, contactPhone: typed.phone, contactEmail: typed.email, contactName: String(typed.name),
              contactConsent: typed.consent === 1, contactTyped: false,
            }));
          }
          const conversation = need(id);
          const { awaiting, pendingInterest: pending } = conversation.state;
          // What was waiting for contact details is the matter of the form, or a second one that can be stored now.
          const other = pending && pending.offeringKey !== null && pending.offeringKey !== offeringKey;
          const customer = other ? reachableCustomer(conversation) : null;
          if (customer && pending) storeInterest(conversation, { customer, noted: '' }, pending);
          else if (pending || awaiting === 'contact' || awaiting === 'phone_check') {
            changeState(id, (state) => interestCaptured(state, { kind, offeringKey }, clock.now()));
          }
        } catch (err) {
          log.error(`A chat could not be linked to the form of its visitor: ${errorMessage(err)}`, {
            conversation: id, err,
          });
        }
      }
    },

    /**
     * After a crash: messages that were stored but never answered. Nobody else would tell the owner about them.
     */
    findUnanswered() {
      const rows = db.all(
        "SELECT c.id, m.id AS message FROM conversations c JOIN messages m ON m.id = (SELECT max(id) FROM messages "
          + "WHERE conversation_id = c.id) WHERE c.status = 'open' AND c.mode = 'ai' AND c.unread_admin > 0 "
          + "AND c.last_inbound_at > ? AND m.direction = 'in' "
          + "AND (c.channel = 'web' OR c.wa_phone IS NOT NULL OR c.wa_user_id IS NOT NULL)", clock.now() - 24 * 60 * 60_000,
      );
      for (const { message } of rows) stayUnanswered(getMessage(Number(message)), false);
    },

    aiStatus: ai.status,
    resetAi: ai.reset,
    stopAi: ai.close,

    async close() {
      ai.close();
      while (queues.size > 0) await Promise.all(queues.values());
    },
  };
}

/**
 * Attaches `app.services.chat`.
 * @param {App} app
 */
export function install(app) {
  const { close, resetAi, stopAi, findUnanswered, ...service } = createChatService(app);
  app.services.chat = service;
  app.bus.on('settings.changed', ({ section }) => {
    if (section === 'ai') resetAi();
  });
  app.onStop(close);
  // Stop steps run in reverse order and WhatsApp waits for its messages to be answered. Registered this late, the
  // model is cancelled before that, and the rules answer at once.
  app.onStart(() => app.onStop(stopAi));
  app.onStart(findUnanswered);
}
