// @ts-check
/**
 * What the chat engine remembers about a conversation between two messages (`conversations.state`, a JSON object).
 *
 * All functions are pure: they take a state and return a new one. Reading is tolerant, because the row may have been
 * written by an older version of the site.
 */
import { normalizeEmail } from '../customers.js';
import { isPlainObject, safeJsonParse } from '../util.js';

/**
 * @typedef {'contact' | 'phone_check' | 'order_code'} Awaiting   what the last bot message asked for; `phone_check`:
 *   whether a completed number is the right one
 * @typedef {{ phone: string, shown: string, typed: string, name: string, asks: number }} PhoneGuess
 *   digits, the spelling the person was asked about, what they typed, the name typed with it, and how often was asked;
 *   `asks` above MAX_PHONE_ASKS: the team has got the request with the number as it was typed
 * @typedef {'inquiry' | 'quote' | 'order'} InterestKind
 * @typedef {{ kind: InterestKind, offeringKey: string | null, message: string, name: string }} PendingInterest
 *   a request that cannot be stored yet because nobody knows how to reach the visitor
 * @typedef {{ kind: InterestKind, offeringKey: string | null, at: number }} CapturedInterest
 *
 * @typedef {object} ConversationState
 * @property {Awaiting | null} awaiting
 * @property {PendingInterest | null} pendingInterest
 * @property {CapturedInterest | null} capturedInterest  the last request that was stored, to avoid storing it twice
 * @property {number} contactAsks        how often contact details were asked for; stays after the visitor declined
 * @property {boolean} optedOut          the opt-out was already confirmed
 * @property {string | null} stopped     why the assistant stopped answering by itself (see limits.js); null after
 *   somebody of the team took care of the conversation
 * @property {number} stoppedAt         when that was
 * @property {number} stoppedBy         id of the message that brought the assistant to the limit
 * @property {number} countFrom          id of the last message before the assistant was switched on again
 * @property {boolean} unconfirmed       the contact details were typed after too many others: they are stored for the
 *   team, but no message is sent to them
 * @property {PhoneGuess | null} phoneGuess   a number whose country code had to be added. Nobody uses it before "yes"
 * @property {[number, number][]} borrowed   requests from this conversation that were stored with addresses of an earlier
 *   request of the same browser, each with the number of that one: the first details typed here take their place
 * @property {boolean} contactTyped      the addresses below were typed in this conversation; false: they came with the
 *   form of the same browser, so the first ones typed here take their place
 * @property {string | null} contactPhone  digits; the visitor's own claim. Messages about requests from here go only to
 *   these two addresses
 * @property {string | null} contactEmail  the same for the e-mail address
 * @property {string} contactName        the name typed with them
 * @property {boolean} contactConsent    the consent text was shown before `contactPhone` was typed
 * @property {string} typedNumber      the first digits typed as a number that cannot be used, as they were written: the team
 *   gets them with the request, whatever is typed later
 * @property {number} customersMade      customer records that details typed in this conversation have created
 */

const KINDS = ['inquiry', 'quote', 'order'];

/** The visitor is asked twice at most for contact details. */
export const MAX_CONTACT_ASKS = 2;

/** How often a completed number is shown with the question whether it is right. */
export const MAX_PHONE_ASKS = 2;

/** More requests than this from one conversation are not completed later. */
const MAX_BORROWED = 20;

/** An interest reported again within this time is the same one. */
export const SAME_INTEREST_MS = 24 * 60 * 60 * 1000;

/** @returns {ConversationState} */
export function emptyState() {
  return {
    awaiting: null, pendingInterest: null, capturedInterest: null, contactAsks: 0, optedOut: false,
    stopped: null, countFrom: 0, unconfirmed: false, contactPhone: null, contactEmail: null,
    stoppedAt: 0, stoppedBy: 0, contactName: '', contactConsent: false, customersMade: 0,
    phoneGuess: null, contactTyped: false, borrowed: [], typedNumber: '',
  };
}

/** @param {unknown} value @returns {number} */
const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** @param {unknown} value @returns {string} */
const text = (value) => (typeof value === 'string' ? value : '');

/** @param {unknown} value @returns {InterestKind} */
const kindOf = (value) => /** @type {InterestKind} */ (KINDS.includes(text(value)) ? value : 'inquiry');

/**
 * @param {unknown} raw column text or an already parsed object
 * @returns {ConversationState} always complete; anything unusable is replaced by its default
 */
export function readState(raw) {
  const data = typeof raw === 'string' ? safeJsonParse(raw, {}) : raw;
  if (!isPlainObject(data)) return emptyState();
  const { pendingInterest: pending, capturedInterest: captured, phoneGuess: guess } = data;
  return {
    awaiting: ['contact', 'phone_check', 'order_code'].includes(text(data.awaiting)) ? /** @type {Awaiting} */ (data.awaiting) : null,
    pendingInterest: isPlainObject(pending) ? {
      kind: kindOf(pending.kind),
      offeringKey: text(pending.offeringKey) || null,
      message: text(pending.message),
      name: text(pending.name),
    } : null,
    capturedInterest: isPlainObject(captured) ? {
      kind: kindOf(captured.kind), offeringKey: text(captured.offeringKey) || null, at: count(captured.at),
    } : null,
    // Something else is there after the customer was anonymised.
    phoneGuess: isPlainObject(guess) && /^\d{5,15}$/.test(text(guess.phone)) ? {
      phone: text(guess.phone), shown: text(guess.shown), typed: text(guess.typed), name: text(guess.name), asks: count(guess.asks),
    } : null,
    contactTyped: data.contactTyped === true,
    borrowed: (Array.isArray(data.borrowed) ? data.borrowed : []).filter((/** @type {unknown} */ pair) => (
      Array.isArray(pair) && pair.length === 2 && pair.every(Number.isSafeInteger))).slice(-MAX_BORROWED),
    typedNumber: text(data.typedNumber),
    contactAsks: count(data.contactAsks),
    optedOut: data.optedOut === true,
    stopped: text(data.stopped) || null,
    stoppedAt: count(data.stoppedAt),
    stoppedBy: count(data.stoppedBy),
    countFrom: count(data.countFrom),
    unconfirmed: data.unconfirmed === true,
    // Something else is there after the customer was anonymised.
    contactPhone: /^\d{5,15}$/.test(text(data.contactPhone)) ? text(data.contactPhone) : null,
    contactEmail: normalizeEmail(data.contactEmail),
    contactName: text(data.contactName),
    contactConsent: data.contactConsent === true,
    customersMade: count(data.customersMade),
  };
}

/**
 * Remember a request and wait for contact details. A later, vaguer mention never erases what was already known.
 * @param {ConversationState} state
 * @param {{ kind: InterestKind, offeringKey: string | null, message: string }} interest
 * @returns {ConversationState}
 */
export function askForContact(state, interest) {
  const known = state.pendingInterest;
  const order = (/** @type {InterestKind} */ kind) => KINDS.indexOf(kind);
  return {
    ...state,
    awaiting: 'contact',
    phoneGuess: null,
    contactAsks: state.awaiting === 'contact' ? state.contactAsks + 1 : 1,
    pendingInterest: {
      kind: known && order(known.kind) > order(interest.kind) ? known.kind : interest.kind,
      offeringKey: interest.offeringKey ?? known?.offeringKey ?? null,
      message: interest.message || (known?.message ?? ''),
      name: known?.name ?? '',
    },
  };
}

/**
 * Ask whether a completed number is the right one. The request goes on waiting meanwhile.
 * @param {ConversationState} state
 * @param {{ kind: InterestKind, offeringKey: string | null, message: string }} interest
 * @param {{ phone: string, shown: string, typed: string, name: string }} guess
 * @returns {ConversationState}
 */
export function askAboutPhone(state, interest, guess) {
  const asks = state.phoneGuess?.phone === guess.phone ? state.phoneGuess.asks + 1 : 1;
  const contactAsks = Math.max(1, state.contactAsks);
  return { ...askForContact(state, interest), awaiting: 'phone_check', contactAsks, phoneGuess: { ...guess, asks } };
}

/**
 * Forget the open request; `contactAsks` stays, so that the visitor is not bothered again without a reason.
 * @param {ConversationState} state
 * @returns {ConversationState}
 */
export function dropContactRequest(state) {
  return { ...state, awaiting: null, pendingInterest: null, phoneGuess: null, typedNumber: '' };
}

/**
 * The request was stored.
 * @param {ConversationState} state
 * @param {{ kind: InterestKind, offeringKey: string | null }} interest
 * @param {number} now
 * @returns {ConversationState}
 */
export function interestCaptured(state, { kind, offeringKey }, now) {
  return {
    ...state,
    awaiting: state.awaiting === 'order_code' ? state.awaiting : null,
    pendingInterest: null,
    phoneGuess: null,
    typedNumber: '',
    contactAsks: 0,
    capturedInterest: { kind, offeringKey, at: now },
  };
}

/**
 * @param {ConversationState} state
 * @param {{ kind: InterestKind, offeringKey: string | null }} interest
 * @param {number} now
 * @param {{ ignoreKind?: boolean }} [options] for guesses of the model, which has no reliable idea of the kind
 * @returns {boolean} whether this is the request stored last, seen again
 */
export function isSameInterest(state, interest, now, { ignoreKind = false } = {}) {
  const last = state.capturedInterest;
  if (!last || now - last.at >= SAME_INTEREST_MS) return false;
  const sameOffering = interest.offeringKey === null || interest.offeringKey === last.offeringKey;
  return sameOffering && (ignoreKind || interest.kind === last.kind);
}
