// @ts-check
/**
 * CallMeBot: a free personal gateway that can only write to the phone that activated the key, so it carries owner
 * alerts and nothing else. It answers most failures with a 2xx status, therefore the page text decides.
 */
import { errorMessage } from '../util.js';
import { DeliveryError } from './outbox.js';
import { formatPhone } from './phone.js';

const ENDPOINT = 'https://api.callmebot.com/whatsapp.php';
const TIMEOUT_MS = 20_000;

/** Phrases of the answer page (lower case), what they mean for the owner, and whether trying again can help. */
const FAILURES = /** @type {const} */ ([
  ['apikey is invalid', true, 'CallMeBot does not accept the API key. Check CALLMEBOT_API_KEY and the owner number.'],
  ['account is paused', true, 'Your CallMeBot account is paused. Send "resume" to the CallMeBot contact on WhatsApp.'],
  ['not activated', true, 'This number is not activated at CallMeBot. Send it the activation message first.'],
  ['permission denied', true, 'CallMeBot refused the message: permission denied for this number.'],
  ['as spam', true, 'CallMeBot treated the message as spam.'],
  ['parameter is missing', true, 'CallMeBot reports a missing phone number, text or API key.'],
  ['too many requests', false, 'CallMeBot received too many messages; it will be tried again later.'],
  ['messages left', false, 'The CallMeBot message allowance is used up; it will be tried again later.'],
  ['there was an error', false, 'CallMeBot reported an error on its side.'],
]);

/**
 * @param {object} deps
 * @param {string} deps.apiKey
 * @param {typeof fetch} deps.fetch
 * @param {(phone: string | null) => boolean} deps.isOwner
 * @returns {import('./outbox.js').WaDriver}
 */
export function createCallmebotDriver({ apiKey, fetch, isOwner }) {
  /** @type {AbortController | null} */
  let stopping = null;
  let lastError = '';

  return {
    name: 'callmebot',
    // The text travels in the address of the request, which servers cut at about 8000 bytes.
    maxTextLength: 1000,
    canSend: () => apiKey !== '',
    async start() {
      stopping = new AbortController();
    },
    async stop() {
      stopping?.abort();
      stopping = null;
    },
    status() {
      if (!apiKey) {
        return {
          state: 'unconfigured', canReceive: false, detail: 'Set CALLMEBOT_API_KEY. You get the key from CallMeBot '
            + '(callmebot.com); its sign-up is sometimes closed ("bot is full").',
        };
      }
      return {
        state: lastError ? 'error' : 'ready',
        detail: lastError || 'CallMeBot sends alerts to the owner only; customers get no WhatsApp messages.',
        canReceive: false,
      };
    },
    async send({ to, text, template, purpose }) {
      if ((purpose !== 'owner_alert' && purpose !== 'test') || !isOwner(to)) {
        throw new DeliveryError('CallMeBot can only write to the owner. Choose another WhatsApp connection to send '
          + 'messages to customers.', { permanent: true });
      }
      if (template) throw new DeliveryError('CallMeBot cannot send templates.', { permanent: true });
      const query = new URLSearchParams({ phone: formatPhone(to), text, apikey: apiKey });
      let response;
      let html;
      try {
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        const signal = stopping ? AbortSignal.any([stopping.signal, timeout]) : timeout;
        response = await fetch(`${ENDPOINT}?${query}`, { signal });
        html = (await response.text()).replaceAll(apiKey, '•••');
      } catch (err) {
        // Never repeat the address in the message: it contains the key.
        const reason = errorMessage(err).replaceAll(apiKey, '•••').replace(/https?:\/\/\S+/g, 'the server');
        throw new DeliveryError(`CallMeBot could not be reached: ${reason}`);
      }
      const failure = readAnswer(response.status, html, text);
      lastError = failure?.permanent ? failure.message : '';
      if (failure) throw failure;
      return { providerId: null };
    },
  };
}

/** @param {string} html @returns {string} lower-case text with single spaces */
function plain(html) {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(lt|gt|quot|apos|nbsp|#0?39);/g, (_, name) => (
      { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[/** @type {'lt'} */ (name)] ?? "'"
    ))
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * @param {number} status @param {string} html @param {string} text the message, which the page repeats
 * @returns {DeliveryError | null} null when the message was accepted
 */
function readAnswer(status, html, text) {
  let page = plain(html);
  // The page shows our own text again; a customer who writes "not activated" must not look like an error. The text may
  // come back with or without its markup-like parts.
  for (const echo of [text.replace(/\s+/g, ' ').trim().toLowerCase(), plain(text)]) {
    if (echo) page = page.replaceAll(echo, ' ');
  }
  const known = FAILURES.find(([phrase]) => page.includes(phrase));
  if (known) return new DeliveryError(known[2], { permanent: known[1] });
  // 203 and 208 mean "not sent". "Added into the queue" is what the service answers above its rate limit: the message
  // is sent later, so repeating it would only produce duplicates.
  const accepted = page.includes('message queued') || page.includes('added into the queue');
  if (status >= 200 && status < 300 && status !== 203 && status !== 208 && accepted) return null;
  if (status === 503 || status === 429) return new DeliveryError('CallMeBot is busy; it will be tried again later.');
  const excerpt = page.replace(/\s+/g, ' ').trim().slice(0, 160);
  return new DeliveryError(`CallMeBot did not confirm the message (HTTP ${status})${excerpt ? `: ${excerpt}` : ''}`);
}
