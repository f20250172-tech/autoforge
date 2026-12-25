// @ts-check
/**
 * Optional e-mail channel: a small SMTP client for plain-text messages, without dependencies.
 *
 * One connection per message, which is plenty for a small site. Transport security: `secure` uses TLS from the first
 * byte (port 465); otherwise the connection is upgraded with STARTTLS whenever the server offers it, and a password is
 * never sent over an unencrypted connection to another machine.
 */
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import { domainToASCII } from 'node:url';

/** @typedef {import('../app.js').App} App */

/**
 * @typedef {object} SmtpOptions
 * @property {string} host
 * @property {number} [port]        default: 465 with `secure`, else 587
 * @property {boolean} [secure]     TLS from the first byte
 * @property {string} [user]        empty = no login
 * @property {string} [pass]
 * @property {number} [timeoutMs]   longest wait for connecting and for each answer; default 15 s
 * @property {string} [name]        how to introduce ourselves; default: this computer's full name
 * @property {tls.ConnectionOptions} [tls]   e.g. `{ ca }` for a private certificate authority
 * @property {{ now(): number }} [clock]     for the Date header
 *
 * @typedef {{ from: string, to: string, subject: string, text: string, signal?: AbortSignal }} Email
 *   `from` and `to` are one address each: `a@example.com` or `Name <a@example.com>`
 * @typedef {{ messageId: string, response: string }} SendReceipt
 * @typedef {{ code: number, lines: string[], text: string }} Reply
 * @typedef {{ name: string, address: string }} Mailbox
 */

const TIMEOUT_MS = 15_000;
/** The server may scan the message before it answers; giving up too early would make us send it twice. */
const ACCEPT_TIMEOUT_FACTOR = 4;
/** The message is already accepted or refused at this point, so a silent server is not worth waiting for. */
const QUIT_TIMEOUT_MS = 2000;
const MAX_REPLY_BYTES = 64 * 1024;
/** RFC 5322 §2.1.1, in bytes and without the line end. */
const MAX_LINE_BYTES = 998;

/** An e-mail was not sent. `message` is shown to the owner and never contains the password. */
export class SmtpError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, responseCode?: number, response?: string, permanent?: boolean, cause?: unknown }} details
   *   `permanent`: this message will not be accepted later either
   */
  constructor(message, { code, responseCode, response, permanent = false, cause }) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SmtpError';
    this.code = code;
    this.responseCode = responseCode;
    this.response = response;
    this.permanent = permanent;
  }
}

/* ------------------------------------------------------------------------------------- the message */

/** @param {string} problem */
const badMessage = (problem) => new SmtpError(problem, { code: 'E_MESSAGE', permanent: true });

/**
 * A line break in a header would let whoever wrote the text add recipients or headers of their own.
 * @param {unknown} value @param {string} what @returns {string}
 */
function headerText(value, what) {
  if (typeof value !== 'string') throw badMessage(`The ${what} of the e-mail must be text.`);
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(value)) {
    throw badMessage(`The ${what} of the e-mail must not contain line breaks or control characters.`);
  }
  return value.toWellFormed().trim();
}

/** @param {unknown} value @param {'sender' | 'recipient'} what @returns {Mailbox} */
function parseMailbox(value, what) {
  const text = headerText(value, what);
  const named = /^([^<>]*)<([^<>]*)>$/.exec(text);
  const address = (named ? named[2] : text).trim();
  const at = address.lastIndexOf('@');
  const rawDomain = address.slice(at + 1);
  // domainToASCII would silently cut the name at one of these.
  const domain = /[/?#\\]/.test(rawDomain) ? '' : domainToASCII(rawDomain);
  // Quoted local parts are legal but practically unused; not accepting them keeps every delimiter out.
  if (at < 1 || !domain || address.length > 254 || /[\s<>()[\]\\,;:"@]/.test(address.slice(0, at))) {
    throw badMessage(`The ${what} of the e-mail is not a valid address: ${text.slice(0, 100) || '(empty)'}`);
  }
  const name = named ? named[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1') : '';
  return { name, address: `${address.slice(0, at)}@${domain}` };
}

/** Printable ASCII only. @param {string} text */
const isAscii = (text) => /^[\x20-\x7e]*$/.test(text);

/**
 * RFC 2047: text of a header, folded into several encoded words when it is long.
 * @param {string} text without line breaks
 */
export function encodeHeaderText(text) {
  // "=?" in plain text would be taken for the start of an encoded word.
  if (isAscii(text) && !text.includes('=?') && text.length <= 900) return text;
  /** @type {string[]} */
  const words = [];
  let part = '';
  for (const char of text) {
    // 39 bytes are 52 base64 characters; with the 12 around them and "Subject: " in front of the first word that
    // stays below the limit of 76 characters per line.
    if (Buffer.byteLength(part + char) > 39) {
      words.push(part);
      part = '';
    }
    part += char;
  }
  words.push(part);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join('\r\n ');
}

/** @param {Mailbox} mailbox */
function formatMailbox({ name, address }) {
  if (!name) return address;
  return isAscii(name) && !name.includes('=?') && name.length <= 200
    ? `"${name.replace(/["\\]/g, '\\$&')}" <${address}>` : `${encodeHeaderText(name)}\r\n <${address}>`;
}

/**
 * Headers and body with CRLF line ends, not yet dot-stuffed.
 * @param {{ from: Mailbox, to: Mailbox, subject: string, text: string, messageId: string, now: number,
 *   eightBit: boolean }} parts   `eightBit`: the server accepts bytes above 127
 */
function buildMessage({ from, to, subject, text, messageId, now, eightBit }) {
  const body = text.toWellFormed().replaceAll('\0', '').replace(/\r\n?|\n/g, '\r\n');
  const ascii = /^[\x01-\x7f]*$/.test(body);
  const tooLong = body.split('\r\n').some((/** @type {string} */ line) => Buffer.byteLength(line) > MAX_LINE_BYTES);
  const encoding = tooLong || (!ascii && !eightBit) ? 'base64' : ascii ? '7bit' : '8bit';
  const content = encoding === 'base64'
    ? (Buffer.from(body).toString('base64').match(/.{1,76}/g) ?? []).join('\r\n') : body;
  return [
    `Date: ${new Date(now).toUTCString().replace('GMT', '+0000')}`,
    `From: ${formatMailbox(from)}`,
    `To: ${formatMailbox(to)}`,
    `Subject: ${encodeHeaderText(subject)}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Transfer-Encoding: ${encoding}`,
    // Keeps out-of-office replies from answering.
    'Auto-Submitted: auto-generated',
    '',
    content,
  ].join('\r\n');
}

/** RFC 5321 §4.5.2: a line that begins with a dot gets another one; the end is a line with a single dot.
 * @param {string} message */
const toDataBlock = (message) => `${message.replace(/\r\n$/, '').replace(/^\./gm, '..')}\r\n.\r\n`;

/* ---------------------------------------------------------------------------------- the connection */

/** One SMTP conversation. Every wait ends with an answer, an error, the timeout or the abort signal. */
class Connection {
  /** @type {net.Socket | null} */
  #socket = null;
  #buffer = Buffer.alloc(0);
  /** @type {string[]} lines of a reply that is not complete yet */
  #lines = [];
  /** @type {Reply[]} */
  #replies = [];
  /** @type {Error | null} */
  #failure = null;
  /** @type {(() => void) | null} */
  #wake = null;
  #abort = () => this.#fail(new SmtpError('Sending the e-mail was cancelled.', { code: 'E_ABORTED' }));

  #closed = () => this.#fail(new SmtpError(`The mail server ${this.where} closed the connection.`,
    { code: 'E_CONNECTION' }));

  /** @param {{ host: string, port: number, timeoutMs: number, tls: tls.ConnectionOptions, signal?: AbortSignal,
   *   secrets: string[] }} options */
  constructor(options) {
    this.options = options;
    /** e.g. `mail.example.com:587`, for error messages */
    this.where = `${options.host}:${options.port}`;
    options.signal?.addEventListener('abort', this.#abort, { once: true });
    if (options.signal?.aborted) this.#abort();
  }

  get usable() {
    return this.#failure === null && this.#socket !== null;
  }

  /** @param {boolean} secure */
  async open(secure) {
    const { host, port } = this.options;
    if (this.#failure) throw this.#failure;
    if (secure) await this.#startTls(undefined);
    else {
      const socket = net.connect({ host, port });
      this.#attach(socket);
      await this.#until(() => !socket.connecting, 'connecting');
    }
  }

  /** Switch the open connection to TLS after the server agreed to it. */
  async upgrade() {
    const plain = /** @type {net.Socket} */ (this.#socket);
    // Anything that arrived before the encryption may have been inserted by somebody on the way.
    if (this.#buffer.length > 0 || this.#lines.length > 0 || this.#replies.length > 0) {
      throw new SmtpError(`The mail server ${this.where} sent unexpected data before the encryption started.`,
        { code: 'E_PROTOCOL' });
    }
    plain.off('data', this.#receive);
    plain.off('close', this.#closed);
    await this.#startTls(plain);
  }

  /** @param {net.Socket | undefined} socket  existing connection to upgrade */
  async #startTls(socket) {
    const { host, port } = this.options;
    const secured = tls.connect({
      ...this.options.tls,
      ...(socket ? { socket } : { host, port }),
      // Certificates are checked against this name; an IP address is not allowed in the SNI extension.
      ...(net.isIP(host) ? { host } : { servername: host }),
    });
    let ready = false;
    secured.once('secureConnect', () => {
      ready = true;
      this.#wake?.();
    });
    this.#attach(secured);
    await this.#until(() => ready, 'setting up the encryption');
  }

  /** @param {net.Socket} socket */
  #attach(socket) {
    this.#socket = socket;
    socket.on('connect', () => this.#wake?.());
    socket.on('data', this.#receive);
    socket.on('error', (err) => this.#fail(new SmtpError(describeNetworkError(err, this.where),
      { code: 'E_CONNECTION', cause: err })));
    socket.on('close', this.#closed);
  }

  /** @param {Error} err the first problem is the cause of all others */
  #fail(err) {
    this.#failure ??= err;
    this.#wake?.();
  }

  /** @param {Buffer} chunk */
  #receive = (chunk) => {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (let end = this.#buffer.indexOf(10); end >= 0; end = this.#buffer.indexOf(10)) {
      const line = this.#buffer.subarray(0, end).toString('utf8').replace(/\r$/, '');
      this.#buffer = this.#buffer.subarray(end + 1);
      const match = /^(\d{3})(?:([ -])(.*))?$/s.exec(line);
      if (!match) {
        this.#fail(new SmtpError(`${this.where} does not answer like a mail server: ${printable(line)}`,
          { code: 'E_PROTOCOL' }));
        return;
      }
      this.#lines.push(match[3] ?? '');
      if (match[2] === '-') continue;
      const lines = this.#lines;
      this.#lines = [];
      this.#replies.push({ code: Number(match[1]), lines, text: `${match[1]} ${lines.join(' ')}`.trim() });
    }
    const pending = this.#buffer.length + this.#lines.reduce((sum, line) => sum + line.length + 1, 0);
    if (pending > MAX_REPLY_BYTES || this.#replies.length > 100) {
      this.#fail(new SmtpError(`The mail server ${this.where} sent far too much data.`, { code: 'E_PROTOCOL' }));
    }
    this.#wake?.();
  };

  /** @param {() => boolean} isDone @param {string} doing @param {number} [timeoutMs] */
  async #until(isDone, doing, timeoutMs = this.options.timeoutMs) {
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    try {
      await new Promise((resolve, reject) => {
        const check = () => {
          if (isDone()) resolve(undefined);
          else if (this.#failure) reject(this.#failure);
        };
        this.#wake = check;
        timer = setTimeout(() => {
          this.#fail(new SmtpError(
            `The mail server ${this.where} did not answer within ${Math.ceil(timeoutMs / 1000)} s (${doing}).`,
            { code: 'E_TIMEOUT' },
          ));
        }, timeoutMs);
        check();
      });
    } finally {
      clearTimeout(timer);
      this.#wake = null;
    }
  }

  /** @param {string} doing @param {number} [timeoutMs] @returns {Promise<Reply>} */
  async reply(doing, timeoutMs) {
    await this.#until(() => this.#replies.length > 0, doing, timeoutMs);
    return /** @type {Reply} */ (this.#replies.shift());
  }

  /**
   * @param {string} data complete with its line end @param {string} doing for error messages, instead of the data
   * @param {number} [timeoutMs]
   */
  async send(data, doing, timeoutMs) {
    if (this.#failure) throw this.#failure;
    this.#socket?.write(data);
    return this.reply(doing, timeoutMs);
  }

  /**
   * @param {Reply} reply @param {readonly number[]} expected @param {string} doing @param {string} [code]
   * @returns {Reply}
   */
  expect(reply, expected, doing, code = 'E_REFUSED') {
    if (expected.includes(reply.code)) return reply;
    let response = reply.text;
    for (const secret of this.options.secrets) response = response.replaceAll(secret, '••••');
    response = printable(response);
    throw new SmtpError(`The mail server refused ${doing}: ${response}`, {
      code, responseCode: reply.code, response, permanent: code === 'E_REFUSED' && reply.code >= 500,
    });
  }

  async close() {
    try {
      if (this.usable) {
        await this.send('QUIT\r\n', 'saying goodbye', Math.min(QUIT_TIMEOUT_MS, this.options.timeoutMs));
      }
    } catch {
      // Whether the message was accepted is decided already; a rude goodbye changes nothing.
    } finally {
      this.options.signal?.removeEventListener('abort', this.#abort);
      this.#socket?.destroy();
    }
  }
}

/** Server text for error messages: one short line. @param {string} text */
const printable = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 300);

/** @param {Error & { code?: string }} err @param {string} where */
function describeNetworkError(err, where) {
  const reason = err.message || err.code || 'unknown reason'; // several failed addresses come without a message
  if (err.code === 'ERR_SSL_WRONG_VERSION_NUMBER' || err.code === 'ERR_SSL_PACKET_LENGTH_TOO_LONG') {
    return `The mail server ${where} does not speak TLS from the start; use port 587 without SMTP_SECURE.`;
  }
  return `The connection to the mail server ${where} failed: ${reason}`;
}

/** @param {string} host whether data to it stays on this machine */
const isLoopback = (host) => /^(?:localhost|127(?:\.\d{1,3}){3}|::1)$/i.test(host);

/** Our name for EHLO: a full host name, else an address literal as RFC 5321 §4.1.4 asks. */
function ownName() {
  const name = os.hostname();
  return /^(?=.{3,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(name) ? name : '[127.0.0.1]';
}

/**
 * Introduce ourselves and learn what the server can do.
 * @param {Connection} connection @param {string} name
 * @returns {Promise<Map<string, string[]>>} upper-case keyword → parameters
 */
async function greet(connection, name) {
  const doing = 'our introduction';
  const reply = await connection.send(`EHLO ${name}\r\n`, 'EHLO');
  if ([500, 502, 504].includes(reply.code)) {
    connection.expect(await connection.send(`HELO ${name}\r\n`, 'HELO'), [250], doing, 'E_HELLO');
    return new Map();
  }
  connection.expect(reply, [250], doing, 'E_HELLO');
  /** @type {Map<string, string[]>} */
  const features = new Map();
  for (const line of reply.lines.slice(1)) {
    // Some old servers write "AUTH=LOGIN" in addition to "AUTH LOGIN".
    const [keyword, ...params] = line.trim().toUpperCase().replace(/^AUTH=/, 'AUTH ').split(/\s+/);
    if (keyword) features.set(keyword, [...(features.get(keyword) ?? []), ...params]);
  }
  return features;
}

/** @param {string} text */
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

/** @param {Connection} connection @param {string[]} methods @param {string} user @param {string} pass */
async function logIn(connection, methods, user, pass) {
  const doing = 'the login';
  if (methods.includes('PLAIN')) {
    const token = base64(`\0${user}\0${pass}`);
    let reply = await connection.send(`AUTH PLAIN ${token}\r\n`, doing);
    // Servers that ignore the initial response ask for it.
    if (reply.code === 334) reply = await connection.send(`${token}\r\n`, doing);
    connection.expect(reply, [235], doing, 'E_AUTH');
  } else if (methods.includes('LOGIN')) {
    connection.expect(await connection.send('AUTH LOGIN\r\n', doing), [334], doing, 'E_AUTH');
    connection.expect(await connection.send(`${base64(user)}\r\n`, doing), [334], doing, 'E_AUTH');
    connection.expect(await connection.send(`${base64(pass)}\r\n`, doing), [235], doing, 'E_AUTH');
  } else {
    const offered = methods.length > 0 ? `only offers ${methods.join(', ')}` : 'offers no login';
    throw new SmtpError(`The mail server ${connection.where} ${printable(offered)}; PLAIN or LOGIN is needed.`,
      { code: 'E_AUTH' });
  }
}

/**
 * @param {SmtpOptions} options
 * @returns {{ send(email: Email): Promise<SendReceipt> }} `send` rejects with an `SmtpError`
 */
export function createSmtpClient(options) {
  const { host, secure = false, user = '', pass = '', timeoutMs = TIMEOUT_MS, clock = Date } = options;
  const port = options.port ?? (secure ? 465 : 587);
  const name = options.name ?? ownName();
  const secrets = pass ? [base64(`\0${user}\0${pass}`), base64(pass), pass] : [];

  return {
    async send({ from, to, subject, text, signal }) {
      const sender = parseMailbox(from, 'sender');
      const recipient = parseMailbox(to, 'recipient');
      const title = headerText(subject, 'subject');
      if (typeof text !== 'string') throw badMessage('The text of the e-mail is missing.');
      const messageId = `<${randomUUID()}@${sender.address.slice(sender.address.lastIndexOf('@') + 1)}>`;

      const connection = new Connection({ host, port, timeoutMs, tls: options.tls ?? {}, signal, secrets });
      try {
        await connection.open(secure);
        connection.expect(await connection.reply('the greeting'), [220], 'the connection', 'E_HELLO');
        let features = await greet(connection, name);
        let encrypted = secure;
        if (!secure && features.has('STARTTLS')) {
          connection.expect(await connection.send('STARTTLS\r\n', 'STARTTLS'), [220], 'the encryption', 'E_TLS');
          await connection.upgrade();
          encrypted = true;
          features = await greet(connection, name); // what was said before the encryption does not count
        }
        if (user) {
          if (!encrypted && !isLoopback(host)) {
            throw new SmtpError(`The mail server ${connection.where} offers no encryption, so the password was not `
              + 'sent. Use port 465 with SMTP_SECURE=1 or another server.', { code: 'E_TLS' });
          }
          await logIn(connection, features.get('AUTH') ?? [], user, pass);
        }

        const eightBit = features.has('8BITMIME');
        const international = !isAscii(sender.address + recipient.address);
        if (international && !features.has('SMTPUTF8')) {
          throw badMessage(`The mail server ${connection.where} cannot handle addresses with special characters.`);
        }
        const parameters = `${eightBit ? ' BODY=8BITMIME' : ''}${international ? ' SMTPUTF8' : ''}`;
        /** @param {string} line @param {number[]} expected @param {string} doing */
        const command = async (line, expected, doing) => (
          connection.expect(await connection.send(`${line}\r\n`, doing), expected, doing));
        await command(`MAIL FROM:<${sender.address}>${parameters}`, [250], `the sender ${sender.address}`);
        await command(`RCPT TO:<${recipient.address}>`, [250, 251], `the recipient ${recipient.address}`);
        await command('DATA', [354], 'the message');
        const message = buildMessage({
          from: sender, to: recipient, subject: title, text, messageId, now: clock.now(), eightBit,
        });
        const accepted = await connection.send(toDataBlock(message), 'the message', timeoutMs * ACCEPT_TIMEOUT_FACTOR);
        connection.expect(accepted, [250], 'the message');
        return { messageId, response: printable(accepted.text) };
      } finally {
        await connection.close();
      }
    },
  };
}

/* ------------------------------------------------------------------------------------- the channel */

/**
 * @typedef {object} EmailService
 * @property {() => boolean} enabled   whether a mail server is configured
 * @property {(email: Omit<Email, 'from'> & { from?: string }) => Promise<SendReceipt>} send
 *   `from` defaults to SMTP_FROM, else the login name when that is an address; rejects with an `SmtpError`
 */

/**
 * Attaches `app.services.email`. Settings are read for every message, so changes apply at once.
 * @param {App} app
 */
export function install(app) {
  const read = () => app.settings.effective('email');
  /** @type {EmailService} */
  const service = {
    enabled: () => read().host !== '',
    async send(email) {
      const { host, port, secure, user, pass, from } = read();
      if (!host) throw new SmtpError('No mail server is configured (SMTP_HOST).', { code: 'E_CONFIG' });
      const sender = email.from || from || (user.includes('@') ? user : '');
      if (!sender) {
        throw new SmtpError('The sender of e-mails is not configured. Set SMTP_FROM.', { code: 'E_CONFIG' });
      }
      return createSmtpClient({ host, port, secure, user, pass, clock: app.clock }).send({ ...email, from: sender });
    },
  };
  app.services.email = service;
}
