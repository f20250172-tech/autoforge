// @ts-check
/**
 * What the chat engine remembers about a conversation between two messages (`conversations.state`, a JSON object).
 *
 * All functions are pure: they take a state and return a new one. Reading is tolerant, because the row may have been
 * written by an older version of the site.
 */
import { isPlainObject, safeJsonParse } from '../util.js';

/**
 * @typedef {'contact' | 'order_code'} Awaiting    what the last bot message asked for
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
 * @property {number} lastOwnerAlertAt   epoch ms of the last alert about this conversation, 0 = never
 * @property {boolean} optedOut          the opt-out was already confirmed
 */

const KINDS = ['inquiry', 'quote', 'order'];

/** The visitor is asked twice at most for contact details. */
export const MAX_CONTACT_ASKS = 2;

/** The owner hears about waiting visitors at most this often per conversation (SPEC §6 stage 2). */
export const OWNER_ALERT_INTERVAL_MS = 10 * 60 * 1000;

/** An interest reported again within this time is the same one. */
export const SAME_INTEREST_MS = 24 * 60 * 60 * 1000;

/** @returns {ConversationState} */
export function emptyState() {
  return {
    awaiting: null, pendingInterest: null, capturedInterest: null, contactAsks: 0, lastOwnerAlertAt: 0, optedOut: false,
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
  const { pendingInterest: pending, capturedInterest: captured } = data;
  return {
    awaiting: data.awaiting === 'contact' || data.awaiting === 'order_code' ? data.awaiting : null,
    pendingInterest: isPlainObject(pending) ? {
      kind: kindOf(pending.kind),
      offeringKey: text(pending.offeringKey) || null,
      message: text(pending.message),
      name: text(pending.name),
    } : null,
    capturedInterest: isPlainObject(captured) ? {
      kind: kindOf(captured.kind), offeringKey: text(captured.offeringKey) || null, at: count(captured.at),
    } : null,
    contactAsks: count(data.contactAsks),
    lastOwnerAlertAt: count(data.lastOwnerAlertAt),
    optedOut: data.optedOut === true,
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
 * Forget the open request; `contactAsks` stays, so that the visitor is not bothered again without a reason.
 * @param {ConversationState} state
 * @returns {ConversationState}
 */
export function dropContactRequest(state) {
  return { ...state, awaiting: null, pendingInterest: null };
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
    awaiting: state.awaiting === 'contact' ? null : state.awaiting,
    pendingInterest: null,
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

/** @param {ConversationState} state @param {number} now @returns {boolean} */
export function mayAlertOwner(state, now) {
  return state.lastOwnerAlertAt === 0 || now - state.lastOwnerAlertAt >= OWNER_ALERT_INTERVAL_MS;
}
