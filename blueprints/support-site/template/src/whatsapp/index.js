// @ts-check
/**
 * WhatsApp service: owns the outbox, runs the selected driver and decides what happens to incoming messages
 * (SPEC §4 "whatsapp" and §8).
 */
import path from 'node:path';
import { errorMessage, HttpError, newId, validationError } from '../util.js';
import { createBaileysDriver } from './baileys.js';
import { createCallmebotDriver } from './callmebot.js';
import { createCloudDriver } from './cloud.js';
import { createMockDriver } from './mock.js';
import { createOutbox, WINDOW_MS } from './outbox.js';
import {
  canonicalPhone, maskPhone, normalizePhone, phoneProblem, phoneVariants, samePhone, storedPhone,
} from './phone.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../db.js').Row} Row */
/** @typedef {import('./outbox.js').WaDriver} WaDriver */
/** @typedef {import('./outbox.js').InboundMessage} InboundMessage */
/** @typedef {{ phone: string | null, userId: string | null }} Person */

/**
 * @typedef {object} InboundResult
 * @property {'owner' | 'customer' | 'owner_device' | 'ignored' | 'duplicate'} route
 * @property {Row | null} message            the stored `wa_messages` row
 * @property {number | null} conversationId
 * @property {boolean} answered              whether an automatic answer is allowed, a person is in charge, or the
 *   owner commands got the message; false: it is only stored and waits in the inbox
 */

const JOB = 'whatsapp.outbox';
/** What surely fits into the variable of a template (1,000 characters). */
const TEMPLATE_TEXT = 950;
/** So long before its end the 24-hour window counts as closed for messages that must arrive in one piece. */
const CLOSING_MS = 2 * 60 * 60_000;
const WORKER_MS = 5000;
/** Meta's monthly allowance of free-form messages per business number (since October 2026). */
const FREE_SERVICE_MESSAGES = 1000;
const TEXT_ONLY = 'Sorry, I can only read text messages. Please type your message and I will be happy to help.';
const OWNER_INCOMPLETE = 'The owner’s WhatsApp number (OWNER_WHATSAPP) needs its country code with a plus in front, '
  + 'such as +44 …, or a default country (WA_DEFAULT_COUNTRY).';
/** Kinds that nobody expects an answer to. */
const SILENT_KINDS = new Set(['reaction', 'system']);
/** Alphabet of the order codes (SPEC §3), with or without the dash. */
const ORDER_CODE = /(?<![A-Za-z0-9])([A-HJ-NP-Z2-9]{4})-?([A-HJ-NP-Z2-9]{4})(?![A-Za-z0-9])/gi;
const MAX_CODES = 10;
const MAX_MARKED = 500;

/** Changing one of the others (auto-reply, owner number …) needs no new connection. */
const CONNECTION_FIELDS = /** @type {const} */ ([
  'driver', 'cloudPhoneNumberId', 'cloudAccessToken', 'cloudAppSecret', 'cloudVerifyToken', 'cloudApiVersion',
  'cloudApiBase', 'templateOwner', 'templateUpdate', 'templateLang', 'callmebotApiKey',
]);

/**
 * Attaches `app.services.whatsapp`.
 * @param {App} app
 */
export function install(app) {
  const { db, clock, bus, services } = app;
  const log = app.log.child({ module: 'whatsapp' });
  const settings = () => app.settings.effective('whatsapp');
  const defaultCountry = () => settings().defaultCountry;
  const ownerPhone = () => {
    const { ownerNumber, defaultCountry: country } = settings();
    return normalizePhone(ownerNumber, country);
  };

  let started = false;
  let stopped = false;
  /** @type {NodeJS.Immediate | null} */
  let nudge = null;
  /** @type {{ timer: NodeJS.Timeout, at: number } | null} */
  let wake = null;
  /** Work that must finish before the database closes. @type {Set<Promise<unknown>>} */
  const pending = new Set();
  /** Last work per sender: messages of one person are handled in order. @type {Map<string, Promise<unknown>>} */
  const lanes = new Map();
  /** Inbound messages already shown as read. @type {Set<string>} */
  const marked = new Set();

  /** @template T @param {Promise<T>} work @returns {Promise<T>} */
  const track = (work) => {
    const guarded = work.then(() => {}, () => {}).finally(() => pending.delete(guarded));
    pending.add(guarded);
    return work;
  };

  const runWorker = () => {
    if (started && !stopped) void app.jobs.runNow(JOB);
  };

  /** Deferred, because the caller may be inside a database transaction that is not complete yet. */
  const nudgeWorker = () => {
    if (!started || stopped || nudge) return;
    nudge = setImmediate(() => {
      nudge = null;
      runWorker();
    });
  };

  /** @param {number} ms */
  const wakeIn = (ms) => {
    if (!started || stopped || ms >= WORKER_MS) return;
    const at = Date.now() + ms;
    if (wake && wake.at <= at) return;
    if (wake) clearTimeout(wake.timer);
    const timer = setTimeout(() => {
      wake = null;
      runWorker();
    }, Math.max(ms, 5));
    timer.unref();
    wake = { timer, at };
  };

  /** @param {Person} person @returns {Row | null} */
  const findCustomer = ({ phone, userId }) => {
    const customer = phone ? services.customers?.getByPhone(`+${phone}`) : null;
    if (customer) return customer;
    return userId ? db.get('SELECT * FROM customers WHERE wa_user_id = ?', userId) ?? null : null;
  };

  /**
   * Consent that was given with an enquiry or order counts for messages about it, whichever record holds the number.
   * @param {Person} person @param {{ type: string, id: number } | null} about
   */
  const agreedWithRequest = ({ phone, userId }, about) => {
    const { orders } = services;
    const record = about?.type === 'order' ? orders?.getOrder?.(about.id)
      : about?.type === 'interest' ? orders?.getInterest?.(about.id) : null;
    if (!record) return false;
    const isSame = samePhone(record.contact_phone, phone)
      || (userId !== null && record.contact_wa_user_id === userId);
    return isSame && record.contact_wa === 'agreed'; // "stopped" when the person asked to stop since then
  };

  const outbox = createOutbox({
    db, clock, log, bus, defaultCountry, wakeIn,
    getDriver: () => driver,
    // Consent and a "stop" are read per number: a customer merged from two records may have agreed with one number
    // and said stop with the other.
    mayWriteTo: (person, about) => services.customers.consentOf(person) === 'agreed' || agreedWithRequest(person, about),
    onSent: (row) => showAsRead(row),
  });
  app.jobs.every(JOB, WORKER_MS, ({ signal }) => outbox.processOutbox({ signal }));

  /** @param {string | null} phone @param {string | null} [userId] */
  const isWindowOpen = (phone, userId = null) => {
    const last = outbox.lastInbound({ phone, userId });
    return last !== null && clock.now() - last.created_at < WINDOW_MS;
  };

  // ---- driver ----------------------------------------------------------------------------------------------------

  /** Replaceable, so that tests can hand a driver its fakes. @type {Record<string, () => WaDriver>} */
  const drivers = {
    mock: () => createMockDriver(),
    cloud: () => createCloudDriver({ settings: settings(), fetch: app.fetch, log, isWindowOpen }),
    callmebot: () => createCallmebotDriver({
      apiKey: settings().callmebotApiKey, fetch: app.fetch, isOwner: (phone) => samePhone(phone, ownerPhone()),
    }),
    baileys: () => createBaileysDriver({
      sessionDir: app.dataDir && path.join(app.dataDir, 'whatsapp-session'), log, clock,
      isOwnMessage: outbox.isOwnMessage,
    }),
  };
  const connection = () => {
    const current = settings();
    return JSON.stringify(CONNECTION_FIELDS.map((field) => current[field]));
  };
  /** @type {WaDriver} */
  let driver = drivers[settings().driver]();
  let connectedWith = connection();
  /** Starts, restarts and stops one after the other. @type {Promise<void>} */
  let lifecycle = Promise.resolve();

  const handlers = {
    onInbound: (/** @type {InboundMessage} */ message) => handleInbound(message),
    onStatus: (/** @type {import('./outbox.js').StatusUpdate} */ update) => handleStatus(update),
  };

  /** @param {() => Promise<void>} step */
  const inOrder = (step) => {
    lifecycle = lifecycle.then(step).catch((err) => {
      log.error(`The WhatsApp connection could not be changed: ${errorMessage(err)}`, { err });
    });
    return lifecycle;
  };

  const restart = () => inOrder(async () => {
    if (stopped) return;
    await driver.stop();
    connectedWith = connection();
    driver = drivers[settings().driver]();
    if (started) await driver.start(handlers);
    nudgeWorker();
  });

  /** @param {import('./outbox.js').StatusUpdate} update */
  const handleStatus = (update) => {
    if (!db.isOpen) return false;
    return outbox.applyStatus(update);
  };

  /** @param {string} id @param {{ typing?: boolean }} [options] */
  const markRead = (id, options) => {
    if (!driver.markRead || marked.has(id)) return;
    marked.add(id);
    const oldest = marked.values().next().value;
    if (marked.size > MAX_MARKED && oldest !== undefined) marked.delete(oldest);
    void track(driver.markRead(id, options).catch((err) => {
      log.debug(`Could not mark a WhatsApp message as read: ${errorMessage(err)}`);
    }));
  };

  /** Blue ticks once a reply is on its way. @param {Row} row */
  const showAsRead = (row) => {
    if (row.purpose !== 'chat_reply') return;
    const last = outbox.lastInbound({ phone: row.phone, userId: row.wa_user_id });
    if (last?.provider_id) markRead(last.provider_id);
  };

  // ---- outgoing --------------------------------------------------------------------------------------------------

  /** @param {import('./outbox.js').EnqueueInput} input @returns {Row} */
  const enqueue = (input) => {
    let { to } = input;
    // The setting holds the number as the owner typed it, perhaps without country code.
    if (to && to === settings().ownerNumber) {
      const owner = ownerPhone();
      if (!owner) throw validationError({ to: OWNER_INCOMPLETE });
      to = `+${owner}`;
    }
    if (!to && !input.userId && input.purpose === 'owner_alert') {
      to = ownerPhone() ?? undefined;
      if (!to) throw validationError({ to: 'Set the owner’s WhatsApp number (OWNER_WHATSAPP) first.' });
    }
    const message = outbox.enqueue({ ...input, to });
    nudgeWorker();
    return message;
  };

  // ---- incoming --------------------------------------------------------------------------------------------------

  /** @param {Person} person */
  const isOwner = ({ phone, userId }) => {
    const owner = ownerPhone();
    return owner !== null && samePhone(phone ?? (userId && outbox.phoneOfUser(userId)), owner);
  };

  /**
   * Whether this customer exists for a better reason than having written on WhatsApp once. Without the difference a
   * friend who writes to a personal number would count as a customer from the second message on.
   * @param {Row | null} customer
   */
  const isKnown = (customer) => customer !== null && Boolean(
    customer.wa_opt_in || customer.email || (customer.source && customer.source !== 'whatsapp')
    || db.get('SELECT 1 AS ok FROM interests WHERE customer_id = ? LIMIT 1', customer.id)
    || db.get('SELECT 1 AS ok FROM orders WHERE customer_id = ? LIMIT 1', customer.id),
  );

  /** @param {string} text @returns {Row | null} the first order whose code appears in the text */
  const findOrder = (text) => {
    const codes = new Set([...text.matchAll(ORDER_CODE)].slice(0, MAX_CODES).map(([, a, b]) => (a + b).toUpperCase()));
    for (const code of codes) {
      const order = services.orders?.getOrderByCode(code);
      if (order) return order;
    }
    return null;
  };

  /**
   * Whoever sends the code of an order proves that it is theirs: its customer gets this number and is opted in, and
   * updates about this order may go there.
   * @param {Row} order @param {Person} person @param {string} name
   */
  const linkOrder = (order, { phone, userId }, name) => {
    const linked = services.customers.linkWhatsapp(
      order.customer_id, { phone: phone && `+${phone}`, userId, name }, (/** @type {Row} */ holder) => !isKnown(holder),
    );
    // Whoever sends the code received it, so that one order may answer this sender. `addSender` itself refuses orders
    // that came with a number, customers that were deleted, and never overrides a "stop".
    services.orders.addSender(order.id, { phone, userId });
    if (!linked) log.info('An order code came from somebody else’s number; the customer record was not changed', { order: order.id });
  };

  /** The prefilled messages of the site's WhatsApp links name the business or the site. @param {string} text */
  const mentionsSite = (text) => {
    const words = text.toLowerCase();
    const host = new URL(app.publicUrl).hostname;
    return words.includes(app.config.business.name.toLowerCase()) || (host.includes('.') && words.includes(host));
  };

  /** @param {Row} message @param {Person} person @param {InboundMessage} input */
  const runOwnerCommand = async (message, person, { text, kind = 'text' }) => {
    /** @param {string} answer */
    const reply = async (answer) => enqueue({
      to: person.phone ?? undefined, userId: person.userId ?? undefined, text: answer, purpose: 'owner_alert',
    });
    if (kind !== 'text') {
      // Counts like any other message that is no command: the phone may answer by itself, with a picture as well.
      if (services.notify?.mayExplain?.() === false) return false;
      await reply(TEXT_ONLY);
      return false;
    }
    if (typeof services.notify?.handleOwnerCommand !== 'function') {
      log.warn('The owner sent a command, but owner commands are not available', { id: message.id });
      return false;
    }
    try {
      await services.notify.handleOwnerCommand({ text, reply });
    } catch (err) {
      log.error(`An owner command failed: ${errorMessage(err)}`, { err });
      await reply('Something went wrong with this command. Please use the admin page instead.');
    }
    return true;
  };

  /**
   * @param {Row} message @param {Person} person @param {InboundMessage} input
   * @returns {Promise<{ conversationId: number | null, answered: boolean }>}
   */
  const serveCustomer = async (message, person, { text, name, kind = 'text' }) => {
    const { chat, customers } = services;
    const { phone, userId } = person;
    const displayName = String(name ?? '').trim().slice(0, 120);
    const order = findOrder(text);
    try {
      if (order) linkOrder(order, person, displayName);
    } catch (err) {
      log.error(`Could not link a WhatsApp number to an order: ${errorMessage(err)}`, { err });
    }
    const customer = findCustomer(person);
    const known = isKnown(customer);
    if (!customer || (!customer.name && displayName) || (!customer.wa_user_id && userId)) {
      const number = customer?.phone ?? phone;
      try {
        customers.upsertByContact({
          ...(number ? { phone: `+${number}` } : {}),
          ...(userId && !customer?.wa_user_id ? { waUserId: userId } : {}),
          name: displayName,
          source: 'whatsapp',
        }, { actingCustomerId: customer?.id ?? null, trusted: true }); // the message came from this very address
      } catch (err) {
        // The conversation matters more than the address book.
        log.warn(`Could not store a WhatsApp contact as customer: ${errorMessage(err)}`, { err });
      }
    }
    const conversation = chat.getOrCreateWhatsappConversation({
      phone: phone ?? undefined, userId: userId ?? undefined, name: displayName || undefined,
    });
    outbox.linkConversation(message.id, conversation.id);
    message.conversation_id = conversation.id;
    bus.emit('wa.inbound', { message });

    const result = { conversationId: conversation.id, answered: false };
    const { autoReply } = settings();
    const allowed = autoReply === 'all' || (autoReply === 'customers_only'
      && (known || order !== null || mentionsSite(text) || outbox.recentReply(person) !== null));
    const readable = kind === 'text';
    const human = () => chat.getConversation(conversation.id)?.mode === 'human';
    if (allowed && readable && !human() && message.provider_id) markRead(message.provider_id, { typing: true });
    const sayTextOnly = allowed && !readable && !human() && !outbox.recentReply(person, TEXT_ONLY)
      && chat.mayAutoReply?.(conversation.id) !== false;
    // Always stored in the chat, so that the team sees it. With a person in charge the engine never answers by itself.
    await chat.handleInbound({
      conversationId: conversation.id,
      text: message.body,
      sender: 'customer',
      clientId: message.provider_id ?? undefined,
      meta: { via: 'whatsapp', waMessageId: message.id, ...(allowed && readable ? {} : { autoReply: false }) },
      ...(sayTextOnly ? { answered: true } : {}),
    });
    if (sayTextOnly) chat.addBotMessage(conversation.id, TEXT_ONLY);
    return { ...result, answered: allowed || human() };
  };

  /** The owner answered a customer directly on the phone. @param {Row} message @param {Person} person */
  const storeOwnerReply = async (message, person) => {
    const { chat } = services;
    const conversation = chat.getOrCreateWhatsappConversation({
      phone: person.phone ?? undefined, userId: person.userId ?? undefined,
    });
    outbox.linkConversation(message.id, conversation.id);
    // Only recorded, because it is on the customer's phone already; from now on a person is in charge of the chat.
    await chat.sendAdminMessage(conversation.id, message.body, { via: 'owner_device' });
    return conversation.id;
  };

  /** Run work of one sender in order; different senders do not wait for each other.
   * @template T @param {string} key @param {() => Promise<T>} work @returns {Promise<T>} */
  const inLane = (key, work) => {
    const result = (lanes.get(key) ?? Promise.resolve()).then(work);
    const tail = result.then(() => {}, () => {}).finally(() => {
      if (lanes.get(key) === tail) lanes.delete(key);
    });
    lanes.set(key, tail);
    return track(result);
  };

  /**
   * Entry point for everything that arrives, called by drivers and the webhook. The message is stored before this
   * function returns; the promise resolves when it has been handled completely and never rejects because of a
   * problem in another module.
   * @param {InboundMessage} input
   * @returns {Promise<InboundResult>}
   */
  async function handleInbound(input) {
    /** @type {InboundResult} */
    const ignored = { route: 'ignored', message: null, conversationId: null, answered: false };
    const { kind = 'text', selfChat = false, fromOwnerDevice = false } = input;
    const text = String(input.text ?? '').trim();
    if (!db.isOpen || stopped || SILENT_KINDS.has(kind) || (kind === 'text' && text === '')) return ignored;
    const userId = input.userId || null;
    // Providers send digits with country code but without "+". What WhatsApp reports exists, whatever we know about the
    // lengths of numbers in that country.
    const shown = input.from ? storedPhone(String(input.from).replace(/[^\d]/g, '')) : null;
    if (!shown && !userId) {
      log.warn('A WhatsApp message without a usable sender was ignored', { providerId: input.providerId });
      return ignored;
    }
    const person = { phone: shown ?? (userId && outbox.phoneOfUser(userId)), userId };
    const fromOwner = selfChat || isOwner(person);
    if (fromOwnerDevice && !selfChat) {
      // On a personal phone most chats are private; only those with customers belong into this site.
      const isCustomer = settings().autoReply === 'all' || isKnown(findCustomer(person));
      if (!fromOwner && !isCustomer) services.chat?.seenOnPhone?.(person);
      if (fromOwner || !isCustomer) return ignored;
    }

    const now = clock.now();
    const sentAt = Number(input.timestamp);
    const message = outbox.record({
      direction: fromOwnerDevice && !selfChat ? 'out' : 'in',
      ...person,
      body: kind === 'text' ? text : `[${kind}]${text ? ` ${text}` : ''}`,
      providerId: input.providerId ?? null,
      // Late notifications must not open the 24-hour window again.
      at: sentAt > 0 && sentAt < now ? Math.trunc(sentAt) : now,
    });
    if (!message) return { ...ignored, route: 'duplicate' };

    const details = { ...input, text, kind };
    return inLane(userId ?? canonicalPhone(/** @type {string} */ (person.phone)), async () => {
      try {
        if (fromOwner) {
          bus.emit('wa.inbound', { message });
          return { ...ignored, route: 'owner', message, answered: await runOwnerCommand(message, person, details) };
        }
        if (fromOwnerDevice) {
          return { ...ignored, route: 'owner_device', message, conversationId: await storeOwnerReply(message, person) };
        }
        return { route: 'customer', message, ...await serveCustomer(message, person, details) };
      } catch (err) {
        log.error(`A WhatsApp message from ${maskPhone(person.phone) || 'a user'} was stored but could not be handled: `
          + errorMessage(err), { err, id: message.id });
        return { ...ignored, route: fromOwner ? 'owner' : 'customer', message };
      }
    });
  }

  // ---- service ---------------------------------------------------------------------------------------------------

  const linkedDevice = () => {
    const { pair, logout } = driver;
    if (!pair || !logout) {
      throw new HttpError(409, 'Only a linked device (WHATSAPP_DRIVER=baileys) can be paired or logged out.');
    }
    return { pair, logout };
  };

  services.whatsapp = {
    status() {
      const { state, detail, canReceive } = driver.status();
      return {
        driver: driver.name,
        state,
        detail,
        canReceive,
        ownerConfigured: ownerPhone() !== null,
        usage: { ...outbox.monthlyCounts(), freeServiceMessages: FREE_SERVICE_MESSAGES },
      };
    },
    enqueue,
    processOutbox: outbox.processOutbox,
    listMessages: outbox.listMessages,
    /** @param {number} id */
    retry(id) {
      const message = outbox.retry(id);
      nudgeWorker();
      return message;
    },
    /** @param {string} who phone number or WhatsApp user id */
    isWindowOpen(who) {
      const phone = storedPhone(who, defaultCountry());
      return isWindowOpen(phone, phone ? null : who || null);
    },
    /**
     * What would become of an answer to this customer now. For people who have to know before they rely on it.
     * @param {{ phone: string | null, userId: string | null }} who
     * @returns {import('./outbox.js').DeliveryOutlook}
     */
    outlook(who) {
      const outlook = driver.outlook?.(who) ?? {};
      if (outlook.problem || (driver.canSend?.() ?? driver.status().state === 'ready')) return outlook;
      return { note: 'WhatsApp is not connected at the moment. The message waits and is sent when the connection is '
        + 'back, but not later than in 24 hours.' };
    },
    /** For numbers typed by people; those of WhatsApp are passed with "+". @param {unknown} input */
    normalizePhone(input) {
      return normalizePhone(input, defaultCountry());
    },
    phoneVariants,
    phoneProblem,
    /**
     * How long a message to the owner may be now, so that it arrives in one piece. While the owner has not written
     * within 24 hours only a template with a short variable gets through.
     * @returns {number}
     */
    ownerTextLength() {
      const to = ownerPhone();
      const max = (to && driver.maxTextLengthFor?.({ to, userId: null, purpose: 'owner_alert' }))
        || driver.maxTextLength;
      // The window may close before the message leaves.
      const last = to ? outbox.lastInbound({ phone: to, userId: null }) : null;
      const closing = driver.maxTextLengthFor !== undefined
        && (last === null || clock.now() - last.created_at > WINDOW_MS - CLOSING_MS);
      return closing ? Math.min(max, TEMPLATE_TEXT) : max;
    },
    handleInbound,
    handleStatus,
    /** @param {{ from: string, text: string, name?: string }} input */
    async simulateInbound({ from, text, name }) {
      if (driver.name !== 'mock') {
        throw new HttpError(409, 'Incoming messages can be simulated only in demo mode (WHATSAPP_DRIVER=mock).');
      }
      const phone = normalizePhone(from, defaultCountry());
      if (!phone) throw validationError({ from: 'Enter a complete phone number with country code, such as +44 …' });
      if (typeof text !== 'string' || text.trim() === '') throw validationError({ text: 'Enter a message.' });
      return handleInbound({ from: phone, text, name, providerId: newId('mock_in') });
    },
    restart,
    /** @param {{ phone: string }} input @returns {Promise<{ code: string }>} */
    async pair({ phone }) {
      const { pair } = linkedDevice();
      const digits = normalizePhone(phone, defaultCountry());
      if (!digits) throw validationError({ phone: 'Enter the complete number with country code, such as +44 …' });
      return track(pair({ phone: digits }));
    },
    async logout() {
      await track(linkedDevice().logout());
    },
    /** For the webhook: lets the site wait for running work before it closes the database. */
    track,
    drivers,
  };

  bus.on('settings.changed', ({ section }) => {
    if (section === 'whatsapp' && connection() !== connectedWith) return restart();
  });
  app.onStart(() => {
    started = true;
    if (settings().ownerNumber && !ownerPhone()) log.warn(OWNER_INCOMPLETE);
    return inOrder(async () => {
      if (!stopped) await driver.start(handlers);
      nudgeWorker();
    });
  });
  app.onStop(async () => {
    stopped = true;
    if (nudge) clearImmediate(nudge);
    if (wake) clearTimeout(wake.timer);
    await inOrder(() => driver.stop());
    while (pending.size > 0) await Promise.all([...pending]);
    await outbox.idle();
  });
}
