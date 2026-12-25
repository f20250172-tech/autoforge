// @ts-check
/**
 * Optional, unofficial connection to a normal WhatsApp account as a "linked device" (npm package `baileys`).
 *
 * The package is not a dependency of this site: it is loaded only when this driver is selected, and only in a version
 * without known security problems. Written against baileys 7.3.0, whose socket reconnects itself and asks
 * `reconnect` how long to wait.
 *
 * The account is usually somebody's own phone number, so the driver looks away from everything that is not a direct
 * chat: groups, broadcast lists, status updates and channels are neither read nor answered.
 */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { errorMessage, HttpError } from '../util.js';
import { DeliveryError } from './outbox.js';
import { formatPhone } from './phone.js';

/** @typedef {import('./outbox.js').DriverHandlers} DriverHandlers */
/** @typedef {{ version: string | null, load: () => Promise<any> }} BaileysPackage */

/**
 * @typedef {object} Session one socket and its stored login
 * @property {any} sock
 * @property {any} creds
 * @property {boolean} closed      set as soon as we take it down; its late events are ignored from then on
 * @property {number} linkedAt     when the phone was linked, if that happened in this session
 * @property {Promise<void>} saving
 * @property {Promise<void>} reading
 * @property {((err: Error) => void) | null} abortPairing
 */

const PACKAGE = 'baileys';
const MIN_VERSION = [7, 2, 2];
const PAIR_TIMEOUT_MS = 60_000;
const LOGOUT_TIMEOUT_MS = 10_000;
/** Messages that waited while the site was off are answered only when they are still current. */
const MAX_BACKLOG_MS = 6 * 60 * 60_000;
const MAX_REMEMBERED = 2000;
const NOT_LINKED = 'Not linked to a phone yet. Enter the number of the WhatsApp account to get a pairing code.';
const INSTALL = `The optional package is not installed. Run "npm install ${PACKAGE}" in the folder of the site and `
  + 'restart it.';

/** `messages.update` status numbers (proto.WebMessageInfo.Status). @type {Record<number, string>} */
const STATUSES = { 0: 'failed', 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' };

/** Content that people see as a message but that has no text of its own. @type {Record<string, string>} */
const MEDIA = {
  imageMessage: 'image', videoMessage: 'video', ptvMessage: 'video', audioMessage: 'audio', stickerMessage: 'sticker',
  documentMessage: 'document', locationMessage: 'location', liveLocationMessage: 'location',
  contactMessage: 'contacts', contactsArrayMessage: 'contacts',
};

/** @param {string | null} version */
function isSupported(version) {
  const parts = /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(version ?? '');
  if (!parts) return false;
  for (let i = 0; i < 3; i++) {
    const difference = Number(parts[i + 1]) - MIN_VERSION[i];
    if (difference !== 0) return difference > 0;
  }
  return parts[4] === undefined; // 7.2.2-rc.1 comes before 7.2.2
}

/**
 * The version is read before any code of the package runs. @returns {Promise<BaileysPackage | null>}
 */
async function findPackage() {
  try {
    const { version } = createRequire(import.meta.url)(`${PACKAGE}/package.json`);
    const name = PACKAGE; // a variable: the package is optional, so tools must not try to resolve the import
    return { version: String(version), load: () => import(name) };
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
}

/** Text of a message without its wrappers. @param {any} content @returns {string} */
export function extractText(content) {
  const candidates = [
    content?.conversation,
    content?.extendedTextMessage?.text,
    content?.imageMessage?.caption,
    content?.videoMessage?.caption,
    content?.documentMessage?.caption,
    content?.buttonsResponseMessage?.selectedDisplayText,
    content?.templateButtonReplyMessage?.selectedDisplayText,
    content?.listResponseMessage?.title,
    content?.interactiveResponseMessage?.body?.text,
  ];
  return candidates.find((text) => typeof text === 'string' && text !== '') ?? '';
}

/**
 * @param {object} deps
 * @param {string | null} deps.sessionDir                     folder of the stored login; null without a data folder
 * @param {import('../log.js').Logger} deps.log
 * @param {{ now(): number }} deps.clock
 * @param {(providerId: string) => boolean} deps.isOwnMessage  whether this site sent the message with that id
 * @param {() => Promise<BaileysPackage | null>} [deps.importer]  tests inject a fake package here
 * @param {number} [deps.pairTimeoutMs]
 * @returns {import('./outbox.js').WaDriver & Required<Pick<import('./outbox.js').WaDriver, 'pair' | 'logout'>>}
 */
export function createBaileysDriver({
  sessionDir, log, clock, isOwnMessage, importer = findPackage, pairTimeoutMs = PAIR_TIMEOUT_MS,
}) {
  /** @type {any} */
  let baileys = null;
  /** @type {Session | null} */
  let session = null;
  /** @type {DriverHandlers} */
  let handlers = { onInbound() {}, onStatus() {} };
  let state = /** @type {import('./outbox.js').DriverStatus['state']} */ ('disconnected');
  let detail = NOT_LINKED;
  /** Ids of messages this process sent, known before WhatsApp shows them to us again. @type {Set<string>} */
  const ownIds = new Set();
  /** Number → address WhatsApp uses for it. @type {Map<string, string>} */
  const addresses = new Map();

  /** @param {import('./outbox.js').DriverStatus['state']} nextState @param {string} nextDetail */
  const setState = (nextState, nextDetail) => {
    if (nextState !== state) log.info(`WhatsApp (linked device): ${nextState}`, { detail: nextDetail });
    state = nextState;
    detail = nextDetail;
  };

  /** Baileys prints JSON lines to stdout unless it gets a logger. */
  const quietLogger = {
    level: 'silent',
    child: () => quietLogger,
    trace() {},
    debug() {},
    info() {},
    /** @param {unknown} data @param {string} [text] */
    warn: (data, text) => log.debug(`Baileys: ${text ?? ''}`, { data }),
    /** @param {unknown} data @param {string} [text] */
    error: (data, text) => log.debug(`Baileys: ${text ?? ''}`, { data }),
  };

  /** @param {any} creds the same rule Baileys uses to choose between login and registration */
  const isLinked = (creds) => Boolean(creds?.me?.id)
    && !(creds.pairingCode && !creds.account && !creds.signalIdentities?.length);

  const wipe = async () => {
    if (sessionDir) await fs.rm(sessionDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };

  /** Disconnect; the phone stays linked. @param {Session | null} old */
  const close = async (old) => {
    if (!old) return;
    if (session === old) session = null;
    old.closed = true;
    old.abortPairing?.(new HttpError(409, 'Linking was cancelled.'));
    try {
      await old.sock.destroy();
    } catch (err) {
      log.debug('Closing the WhatsApp connection failed', { err });
    }
    await old.saving;
    await old.reading;
  };

  /** WhatsApp ended the login: the stored keys are useless and would block a new pairing. @param {Session} old */
  const forget = async (old) => {
    await close(old);
    try {
      await wipe();
    } catch (err) {
      log.error(`Could not delete the WhatsApp session folder: ${errorMessage(err)}`, { err });
    }
  };

  /**
   * Called by Baileys after every lost connection.
   * @param {Session} current
   * @param {{ statusCode?: number, initiatedBy?: string, attempt: number, error?: Error }} context
   * @returns {number | false} pause before the next attempt; false = stay disconnected
   */
  const reconnect = (current, { statusCode, initiatedBy, attempt, error }) => {
    if (current.closed) return false;
    const reasons = baileys.DisconnectReason;
    if (statusCode === reasons.restartRequired) {
      setState('connecting', 'Finishing the connection …');
      return 0; // normal right after a phone was linked
    }
    if (!isLinked(current.creds)) {
      setState('disconnected', 'The phone was not linked in time. Request a new pairing code.');
      current.abortPairing?.(new HttpError(503, `WhatsApp ended the pairing: ${error?.message ?? 'no reason given'}`));
      void forget(current);
      return false;
    }
    if (statusCode === reasons.loggedOut) {
      setState('disconnected', 'The phone removed this linked device. Link it again with a pairing code.');
      void forget(current);
      return false;
    }
    if (statusCode === reasons.connectionReplaced) {
      setState('error', 'Another program uses the same WhatsApp session. Stop it, then reconnect here.');
      return false;
    }
    if (statusCode === reasons.forbidden || statusCode === reasons.multideviceMismatch) {
      setState('error', 'WhatsApp refuses this account or device. Check WhatsApp on the phone.');
      return false;
    }
    if (statusCode === 405 && attempt >= 3) {
      setState('error', `WhatsApp no longer accepts this version. Run "npm install ${PACKAGE}@latest" and restart.`);
      return false;
    }
    if (initiatedBy === 'local' && statusCode !== reasons.timedOut) return false;
    const pause = Math.min(30_000, 1000 * 2 ** Math.min(Math.max(attempt - 1, 0), 5));
    setState('connecting', `The connection was lost; trying again in ${Math.round(pause / 1000)} s.`);
    return pause + Math.floor(Math.random() * 250);
  };

  /** @returns {Promise<{ creds: any, keys: any, saveCreds: () => Promise<void> }>} */
  const openStore = async () => {
    const dir = /** @type {string} */ (sessionDir);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const { state: { creds, keys }, saveCreds } = await baileys.useMultiFileAuthState(dir);
    return { creds, keys, saveCreds };
  };

  /** @param {Awaited<ReturnType<typeof openStore>>} store @returns {Session} */
  const connect = ({ creds, keys, saveCreds }) => {
    const { isJidGroup, isJidBroadcast, isJidNewsletter } = baileys;
    /** @type {Session} */
    const current = {
      sock: null, creds, closed: false, linkedAt: 0, saving: Promise.resolve(), reading: Promise.resolve(),
      abortPairing: null,
    };
    const sock = (baileys.makeWASocket ?? baileys.default)({
      auth: { creds, keys: baileys.makeCacheableSignalKeyStore?.(keys, quietLogger) ?? keys },
      logger: quietLogger,
      autoConnect: false,
      reconnect: (/** @type {any} */ context) => reconnect(current, context),
      markOnlineOnConnect: false, // otherwise the owner's phone stops showing notifications
      syncFullHistory: false,
      shouldIgnoreJid: (/** @type {string} */ jid) => Boolean(
        isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid),
      ),
    });
    current.sock = sock;
    session = current;
    // Listeners first: logging in already changes the credentials.
    sock.ev.on('creds.update', () => {
      if (current.closed) return;
      current.saving = current.saving.then(saveCreds).catch((err) => {
        log.error(`Could not save the WhatsApp session: ${errorMessage(err)}`, { err });
      });
    });
    sock.ev.on('connection.update', (/** @type {any} */ update) => {
      if (current.closed) return;
      if (update.isNewLogin) current.linkedAt = clock.now();
      if (update.connection === 'connecting') setState('connecting', 'Connecting to WhatsApp …');
      if (update.connection === 'open') {
        const number = formatPhone(baileys.jidDecode(sock.user?.id)?.user);
        setState('ready', `Linked to ${number || 'a WhatsApp account'}.`);
      }
    });
    sock.ev.on('messages.upsert', (/** @type {any} */ event) => {
      current.reading = current.reading.then(() => readMessages(current, event)).catch((err) => {
        log.error(`Could not read a WhatsApp message: ${errorMessage(err)}`, { err });
      });
    });
    sock.ev.on('messages.update', (/** @type {any} */ updates) => {
      if (!current.closed) readUpdates(updates);
    });
    return current;
  };

  /** The outcome is reported through events and `reconnect`; the promise adds nothing. @param {Session} current */
  const dial = (current) => {
    setState('connecting', 'Connecting to WhatsApp …');
    Promise.resolve(current.sock.connect()).catch(() => {});
  };

  /** @param {Session} current @param {string | undefined} jid */
  const isOwnAccount = (current, jid) => {
    const me = current.sock.user ?? current.creds.me;
    const user = baileys.jidDecode(jid)?.user;
    if (!user || !me) return false;
    const mine = baileys.isLidUser(jid) ? me.lid : me.id;
    return user === baileys.jidDecode(mine)?.user;
  };

  /** Phone number of the other side of a direct chat. @param {Session} current @param {any} key */
  const phoneOf = async (current, key) => {
    const jids = [key.remoteJid, key.remoteJidAlt, key.senderPn];
    const direct = jids.find((jid) => baileys.isPnUser(jid));
    if (direct) return baileys.jidDecode(direct)?.user ?? null;
    try {
      const mapped = await current.sock.signalRepository?.lidMapping?.getPNForLID(key.remoteJid);
      return baileys.jidDecode(mapped)?.user ?? null;
    } catch (err) {
      log.debug('No phone number known for a WhatsApp user', { err });
      return null;
    }
  };

  /**
   * `notify` = arrived just now; `append` = everything else, including what waited while the site was off.
   * @param {Session} current @param {{ messages: any[], type: string }} event
   */
  const readMessages = async (current, { messages, type }) => {
    for (const message of messages ?? []) {
      if (current.closed) return;
      const key = message?.key;
      const jid = key?.remoteJid;
      if (!jid || !key.id || !message.message) continue;
      if (!baileys.isPnUser(jid) && !baileys.isLidUser(jid)) continue;
      const timestamp = Number(message.messageTimestamp ?? 0) * 1000 || clock.now(); // number or Long
      if (type !== 'notify' && clock.now() - timestamp > MAX_BACKLOG_MS) continue;
      if (timestamp < current.linkedAt - 60_000) continue; // private history that arrives with a new link

      const content = baileys.normalizeMessageContent(message.message);
      const contentType = baileys.getContentType(content);
      const text = extractText(content);
      const kind = MEDIA[contentType] ?? 'text';
      // Reactions, deletions, edits, poll votes, key exchange …: nothing a person would expect an answer to.
      if (kind === 'text' && text === '') continue;
      if (contentType === 'protocolMessage' || contentType === 'reactionMessage') continue;

      const selfChat = isOwnAccount(current, jid) || isOwnAccount(current, key.remoteJidAlt);
      if (key.fromMe ? ownIds.has(key.id) || isOwnMessage(key.id) : selfChat) continue;
      const phone = await phoneOf(current, key);
      const userId = [jid, key.remoteJidAlt].find((candidate) => baileys.isLidUser(candidate)) ?? null;
      const result = handlers.onInbound({
        from: phone,
        userId: userId && baileys.jidNormalizedUser(userId),
        text,
        name: key.fromMe ? null : message.pushName ?? null,
        providerId: key.id,
        kind,
        timestamp,
        fromOwnerDevice: Boolean(key.fromMe) && !selfChat,
        selfChat,
      });
      // Not awaited: answering one person may take a while and must not hold up the others.
      Promise.resolve(result).catch((err) => {
        log.error(`Could not handle a WhatsApp message: ${errorMessage(err)}`, { err });
      });
    }
  };

  /** @param {any[]} updates */
  const readUpdates = (updates) => {
    for (const { key, update } of updates ?? []) {
      const status = STATUSES[update?.status];
      if (!key?.fromMe || !key.id || !status) continue;
      const code = update.messageStubParameters?.[0];
      handlers.onStatus({
        providerId: key.id,
        status,
        error: status !== 'failed' ? null
          : `WhatsApp refused the message${code ? ` (code ${code})` : ''}. The account may be limited; write to fewer `
            + 'new contacts.',
      });
    }
  };

  /** @param {Session} current @param {string} phone @returns {Promise<string>} */
  const addressOf = async (current, phone) => {
    const known = addresses.get(phone);
    if (known) return known;
    const found = await current.sock.onWhatsApp(phone);
    if (!found) throw new DeliveryError('WhatsApp did not answer whether this number exists.');
    // Numbers that are not on WhatsApp are missing from the answer.
    const hit = found.find((/** @type {any} */ entry) => entry?.exists);
    if (!hit) throw new DeliveryError(`${formatPhone(phone)} is not on WhatsApp.`, { permanent: true });
    if (addresses.size >= MAX_REMEMBERED) addresses.clear();
    addresses.set(phone, hit.jid);
    return hit.jid;
  };

  /** @returns {Promise<boolean>} whether the package can be used; otherwise the state says why not */
  const load = async () => {
    if (baileys) return true;
    if (!sessionDir) {
      setState('unconfigured', 'A linked device needs a data folder on disk (DATA_DIR).');
      return false;
    }
    try {
      const found = await importer();
      if (!found) {
        setState('unconfigured', INSTALL);
        return false;
      }
      if (!isSupported(found.version)) {
        setState('unconfigured', `${PACKAGE} ${found.version ?? '(unknown version)'} has known security problems. Run `
          + `"npm install ${PACKAGE}@latest" (at least ${MIN_VERSION.join('.')}) and restart the site.`);
        return false;
      }
      baileys = await found.load();
      return true;
    } catch (err) {
      setState('error', `The package ${PACKAGE} is installed but cannot be loaded: ${errorMessage(err)}`);
      log.error(detail, { err });
      return false;
    }
  };

  return {
    name: 'baileys',
    maxTextLength: 4000,
    status: () => ({ state, detail, canReceive: state === 'ready' }),

    async start(nextHandlers) {
      handlers = nextHandlers;
      await close(session);
      if (!await load()) return;
      try {
        const store = await openStore();
        if (isLinked(store.creds)) dial(connect(store));
        else setState('disconnected', NOT_LINKED);
      } catch (err) {
        setState('error', `The stored WhatsApp session cannot be used: ${errorMessage(err)}. Log out and link again.`);
        log.error(detail, { err });
      }
    },

    async stop() {
      await close(session);
      if (baileys && state !== 'error') setState('disconnected', 'Stopped.');
    },

    async pair({ phone }) {
      if (!await load()) throw new HttpError(409, detail);
      if (session && isLinked(session.creds)) {
        throw new HttpError(409, 'A phone is already linked. Log out before you link another one.');
      }
      await close(session);
      await wipe();
      const current = connect(await openStore());
      /** @type {NodeJS.Timeout | undefined} */
      let timer;
      try {
        const code = await new Promise((resolve, reject) => {
          current.abortPairing = reject;
          timer = setTimeout(() => reject(new HttpError(503, 'WhatsApp did not answer. Try again in a minute.')),
            pairTimeoutMs);
          let requested = false;
          current.sock.ev.on('connection.update', (/** @type {any} */ update) => {
            // The offer of a QR code is the sign that WhatsApp is ready for a pairing request.
            if (!update.qr || requested || current.closed) return;
            requested = true;
            Promise.resolve(current.sock.requestPairingCode(phone)).then(resolve, (err) => {
              reject(new HttpError(503, `WhatsApp refused to create a pairing code: ${errorMessage(err)}`));
            });
          });
          dial(current);
        });
        const shown = String(code).replace(/^(.{4})(.{4})$/, '$1-$2');
        setState('connecting', `Enter the code ${shown} on the phone: WhatsApp > Linked devices > Link a device > `
          + 'Link with phone number instead.');
        return { code: shown };
      } catch (err) {
        current.abortPairing = null;
        if (!current.closed) {
          setState('disconnected', `${errorMessage(err)} ${NOT_LINKED}`);
          await forget(current);
        }
        throw err;
      } finally {
        clearTimeout(timer);
        current.abortPairing = null;
      }
    },

    async logout() {
      const old = session;
      if (old) {
        old.closed = true;
        /** @type {NodeJS.Timeout | undefined} */
        let timer;
        const late = new Promise((resolve) => {
          timer = setTimeout(resolve, LOGOUT_TIMEOUT_MS);
        });
        await Promise.race([
          Promise.resolve(old.sock.logout()).catch((/** @type {unknown} */ err) => {
            log.warn('WhatsApp could not be told about the log-out; remove the linked device on the phone', { err });
          }),
          late,
        ]);
        clearTimeout(timer);
        await close(old);
      }
      addresses.clear();
      await wipe();
      if (baileys) setState('disconnected', NOT_LINKED);
    },

    async send({ to, userId, text }) {
      const current = session;
      if (!current || state !== 'ready') throw new DeliveryError(`WhatsApp is not connected. ${detail}`);
      try {
        const jid = to ? await addressOf(current, to) : userId;
        if (!jid || !jid.includes('@')) {
          throw new DeliveryError('The phone number of this person is not known, and their id belongs to another '
            + 'WhatsApp connection.', { permanent: true });
        }
        const id = baileys.generateMessageIDV2(current.sock.user?.id);
        ownIds.add(id);
        const oldest = ownIds.values().next().value;
        if (ownIds.size > MAX_REMEMBERED && oldest !== undefined) ownIds.delete(oldest);
        // linkPreview null: Baileys would otherwise fetch every address that appears in the text.
        const sent = await current.sock.sendMessage(jid, { text, linkPreview: null }, { messageId: id });
        return { providerId: sent?.key?.id ?? id };
      } catch (err) {
        if (err instanceof DeliveryError) throw err;
        throw new DeliveryError(`WhatsApp did not take the message: ${errorMessage(err)}`, { cause: err });
      }
    },
  };
}
