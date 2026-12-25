// @ts-check
/**
 * Meta WhatsApp Cloud API (Graph API v27.0, November 2026).
 *
 * Rules of the platform that shape this file: a number must be sent with "+" or Meta puts the business number's own
 * country code in front; free text is allowed only within 24 hours of the person's last message, afterwards only an
 * approved template; people with a WhatsApp user name may be known by their user id alone.
 */
import { errorMessage, isPlainObject, safeJsonParse } from '../util.js';
import { DeliveryError } from './outbox.js';
import { formatPhone } from './phone.js';

/** @typedef {import('./outbox.js').OutgoingMessage} OutgoingMessage */

const TIMEOUT_MS = 20_000;
const MAX_PARAMETER = 1000;
const REENGAGEMENT = 131047;

/** No connection was made, so Meta cannot have accepted the message. */
const NO_CONNECTION = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT',
]);

/** "Too many messages to this person": Meta asks to wait 4^n seconds. */
const PAIR_LIMIT_DELAYS_MS = Object.freeze([4000, 16_000, 64_000, 256_000]);

/** Trying again later can help. Everything else that Meta refuses needs a person to change something. */
const RETRYABLE = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131048, 131049, 131056, 131057, 133004]);
const PERMANENT = new Set([
  0, 3, 10, 100, 190, 368, 131005, 131008, 131009, 131021, 131026, 131030, 131031, 131047, 131051, 131058, 131062,
  132000, 132001, 132005, 132007, 132012, 132015, 132016, 133010,
]);
const AUTH = new Set([0, 3, 10, 190]);

const TEMPLATE_HINT = 'Check the template in WhatsApp Manager: it needs exactly one variable, {{1}}, in its body.';

/**
 * What the owner can do about it. Whether it is tried again is not known here: the outbox adds that.
 * @type {Readonly<Record<number, string>>}
 */
const EXPLANATIONS = Object.freeze({
  0: 'Meta does not accept the access token. Create a new one and save it in the settings.',
  3: 'The access token lacks the permission whatsapp_business_messaging.',
  10: 'The access token lacks the permission whatsapp_business_messaging.',
  190: 'The WhatsApp access token has expired or is invalid. Create a new one and save it in the settings.',
  100: 'Meta rejected the request. Check the phone number ID and the recipient.',
  368: 'Meta has temporarily blocked this WhatsApp account because of a policy violation.',
  130429: 'Too many messages were sent at once.',
  131000: 'WhatsApp had a problem on its side.',
  131009: 'Meta rejected a value in the request.',
  131021: 'The recipient is the business number itself.',
  131026: 'The message cannot be delivered. The number is probably not on WhatsApp.',
  131030: 'This recipient is not on the list of allowed numbers of your WhatsApp test number. Add it in the Meta app '
    + 'dashboard under API Setup, or use a real business number.',
  131031: 'Meta has locked this WhatsApp business account.',
  131047: 'More than 24 hours have passed since this person last wrote, so WhatsApp only allows an approved template.',
  131048: 'WhatsApp limits this number because messages were reported as spam.',
  131049: 'WhatsApp held the message back to protect the recipient from too many messages.',
  131051: 'WhatsApp does not support this type of message.',
  131056: 'Too many messages to the same person in a short time.',
  131058: 'The template hello_world works only with Meta’s test numbers.',
  131062: 'This message cannot be sent to a WhatsApp user name; the phone number is needed.',
  132000: `The number of template variables is wrong. ${TEMPLATE_HINT}`,
  132001: 'The template does not exist in this language or is not approved yet. Check its name and language.',
  132015: 'Meta has paused the template because of low quality. Edit it in WhatsApp Manager.',
  132016: 'Meta has disabled the template. Create a new one in WhatsApp Manager.',
});

/**
 * Turn one of Meta's error objects (from an answer or a webhook) into words the owner can act on.
 * @param {any} error `{ code, message, title?, error_data?: { details } }`
 * @param {number} [httpStatus]
 */
export function explainMetaError(error, httpStatus) {
  const code = Number.isInteger(error?.code) ? error.code : null;
  const details = [error?.error_data?.details, error?.message, error?.title]
    .find((text) => typeof text === 'string' && text.trim() !== '');
  // 200–299 are Meta's codes for missing permissions.
  const known = code === null ? undefined : EXPLANATIONS[code >= 200 && code < 300 ? 10 : code];
  const source = [code === null ? '' : `error ${code}`, httpStatus && code === null ? `HTTP ${httpStatus}` : '']
    .filter(Boolean).join(', ');
  const quote = details ? String(details).replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (known) return `${known} (Meta ${source}${quote ? `: ${quote}` : ''})`;
  return `WhatsApp refused the message (${source || 'no reason given'})${quote ? `: ${quote}` : ''}`;
}

/** Variables may not contain line breaks, tabs or more than 4 spaces in a row, nor be empty. @param {unknown} value */
export function sanitizeTemplateParam(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_PARAMETER) return text || '-';
  return `${text.slice(0, MAX_PARAMETER - 1).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
}

/**
 * @param {object} deps
 * @param {import('../settings.js').WhatsappSettings} deps.settings
 * @param {typeof fetch} deps.fetch
 * @param {import('../log.js').Logger} deps.log
 * @param {(phone: string | null, userId: string | null) => boolean} deps.isWindowOpen
 * @returns {import('./outbox.js').WaDriver}
 */
export function createCloudDriver({ settings, fetch, log, isWindowOpen }) {
  const { cloudPhoneNumberId, cloudAccessToken, cloudApiBase, cloudApiVersion } = settings;
  // Named as on the settings page of the admin area, with the name for the .env file behind it.
  const missing = [
    [cloudPhoneNumberId, 'Phone number ID (WA_CLOUD_PHONE_NUMBER_ID)'],
    [cloudAccessToken, 'Access token (WA_CLOUD_ACCESS_TOKEN)'],
  ].filter(([value]) => !value).map(([, name]) => name);
  const url = `${cloudApiBase}/${cloudApiVersion}/${encodeURIComponent(cloudPhoneNumberId)}/messages`;
  let stopping = new AbortController();
  let accountProblem = '';

  /** @param {Record<string, unknown>} body @returns {Promise<any>} Meta's answer */
  const post = async (body) => {
    let status;
    let text;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cloudAccessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
        redirect: 'error',
        signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      status = response.status;
      text = await response.text();
    } catch (err) {
      const reason = err instanceof Error && err.cause ? errorMessage(err.cause) : errorMessage(err);
      throw new DeliveryError(`WhatsApp (Meta) could not be reached: ${reason}`, {
        cause: err, offline: NO_CONNECTION.has(/** @type {any} */ (err)?.cause?.code),
      });
    }
    const answer = safeJsonParse(text, null);
    if (status >= 200 && status < 300 && isPlainObject(answer) && !answer.error) {
      accountProblem = '';
      return answer;
    }
    throw metaError(status, isPlainObject(answer) ? answer.error : null);
  };

  /** @param {number} status @param {any} error @returns {DeliveryError & { code?: number }} */
  const metaError = (status, error) => {
    const code = Number.isInteger(error?.code) ? error.code : undefined;
    // An answer without Meta's error object comes from something in between, such as a proxy or a captive portal.
    const permanent = code === undefined
      ? status >= 400 && status < 500 && status !== 408 && status !== 429
      : PERMANENT.has(code) || (code >= 200 && code < 300)
        || (!RETRYABLE.has(code) && status >= 400 && status < 500 && status !== 429);
    const message = explainMetaError(error, status);
    if (code !== undefined && (AUTH.has(code) || (code >= 200 && code < 300))) accountProblem = message;
    const failure = new DeliveryError(message, {
      permanent, retryDelaysMs: code === 131056 ? PAIR_LIMIT_DELAYS_MS : undefined,
    });
    return Object.assign(failure, { code });
  };

  /** @param {OutgoingMessage} message @returns {Record<string, string>} */
  const recipient = ({ to, userId }) => {
    if (to) return { recipient_type: 'individual', to: formatPhone(to) };
    if (userId && !userId.includes('@')) return { recipient_type: 'individual', recipient: userId };
    throw new DeliveryError('The phone number of this person is not known, and their id belongs to another WhatsApp '
      + 'connection.', { permanent: true });
  };

  /**
   * @param {OutgoingMessage} message @param {import('./outbox.js').WaTemplate} template
   * @returns {Promise<import('./outbox.js').SendResult>}
   */
  const sendTemplate = async (message, template) => {
    const params = (template.params ?? []).map((text) => ({ type: 'text', text: sanitizeTemplateParam(text) }));
    const language = template.language || settings.templateLang;
    const answer = await post({
      ...recipient(message),
      type: 'template',
      template: {
        name: template.name,
        language: { code: language },
        ...(params.length > 0 ? { components: [{ type: 'body', parameters: params }] } : {}),
      },
    });
    return {
      providerId: messageId(answer),
      template: { name: template.name, language, params: params.map(({ text }) => text) },
    };
  };

  /** @param {any} answer @returns {string | null} */
  const messageId = (answer) => {
    const id = Array.isArray(answer.messages) ? answer.messages[0]?.id : null;
    if (typeof id === 'string' && id !== '') return id;
    // Accepted all the same: sending it again would only produce a duplicate.
    log.warn('WhatsApp accepted a message without returning its id; delivery reports for it will be missing');
    return null;
  };

  /** @param {Pick<OutgoingMessage, 'purpose' | 'text'>} message */
  const fallbackTemplate = ({ purpose, text }) => {
    const forOwner = purpose === 'owner_alert' || purpose === 'test';
    const name = forOwner ? settings.templateOwner : settings.templateUpdate;
    return name ? { name, params: [text] } : null;
  };

  return {
    name: 'cloud',
    maxTextLength: 4096,
    // Longer texts would lose their end in the variable of the template.
    maxTextLengthFor: ({ to, userId, purpose }) => (
      isWindowOpen(to, userId) || !fallbackTemplate({ purpose, text: '' }) ? 4096 : MAX_PARAMETER),
    outlook({ phone, userId }) {
      if (isWindowOpen(phone, userId)) return {};
      return settings.templateUpdate ? {
        note: 'This person has not written in the last 24 hours, so it goes out in your approved template.',
      } : {
        problem: 'This person has not written to you on WhatsApp in the last 24 hours, so WhatsApp only allows an '
          + 'approved template. Create one and set WA_CLOUD_TEMPLATE_UPDATE.',
      };
    },
    canSend: () => missing.length === 0,
    async start() {
      stopping = new AbortController();
    },
    async stop() {
      stopping.abort();
    },
    status() {
      if (missing.length > 0) {
        return { state: 'unconfigured', detail: `Still missing: ${missing.join(', ')}.`, canReceive: false };
      }
      const canReceive = settings.cloudVerifyToken !== '';
      if (accountProblem) return { state: 'error', detail: accountProblem, canReceive };
      const hints = [
        canReceive ? '' : 'Enter a Verify token (WA_CLOUD_VERIFY_TOKEN) to receive messages.',
        settings.cloudAppSecret ? '' : 'The App secret (WA_CLOUD_APP_SECRET) is not set, so incoming notifications '
          + 'cannot be verified and anyone could forge them.',
      ].filter(Boolean);
      return { state: 'ready', detail: ['Connected to the WhatsApp Cloud API.', ...hints].join(' '), canReceive };
    },
    async send(message) {
      if (missing.length > 0) throw new DeliveryError(`Still missing: ${missing.join(', ')}.`);
      if (message.template) return sendTemplate(message, message.template);
      const fallback = fallbackTemplate(message);
      if (isWindowOpen(message.to, message.userId)) {
        try {
          const answer = await post({
            ...recipient(message), type: 'text', text: { preview_url: false, body: message.text },
          });
          return { providerId: messageId(answer) };
        } catch (err) {
          // Meta's clock decides; ours may be a little behind.
          if (/** @type {any} */ (err).code !== REENGAGEMENT || !fallback) throw err;
        }
      }
      if (fallback) return sendTemplate(message, fallback);
      const variable = message.purpose === 'owner_alert' || message.purpose === 'test'
        ? 'WA_CLOUD_TEMPLATE_OWNER' : 'WA_CLOUD_TEMPLATE_UPDATE';
      throw new DeliveryError('This person has not written to you on WhatsApp in the last 24 hours, so WhatsApp only '
        + `allows an approved template. Create one and set ${variable}.`, { permanent: true });
    },
    async markRead(id, { typing = false } = {}) {
      await post({
        status: 'read', message_id: id, ...(typing ? { typing_indicator: { type: 'text' } } : {}),
      });
    },
  };
}
