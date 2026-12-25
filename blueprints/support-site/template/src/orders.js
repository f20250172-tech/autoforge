// @ts-check
/**
 * STUB: Interests (leads), orders, stages and tracking codes.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §3
 *   Order tracking codes: 8 characters from an unambiguous alphabet (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`), shown as
 *   `XXXX-XXXX`, generated with `crypto.randomInt`, unique. Input is accepted case-insensitively with or without the dash.
 *
 * SPEC §4
 *   **orders** — `stages() → [{ key, label, customerMessage }]`,
 *   `createInterest({ customerId, visitorId?, conversationId?, kind, offeringKey?, message, quantity?, sourceChannel }) → interest`
 *   (emits `interest.created`; the same customer + offering + kind within 24 h from chat updates the existing row),
 *   `getInterest(id)`, `listInterests({ status?, q?, limit?, offset? }) → { items, total }`, `updateInterest(id, patch)`,
 *   `createOrder({ customerId, interestId?, title, details?, amount?, eta?, by }) → order` (status = first stage, writes
 *   the first `order_events` row, marks the interest `converted`, emits `order.created`),
 *   `getOrder(id)`, `getOrderByCode(code)`, `listOrders({ status?, q?, limit?, offset? })`, `updateOrder(id, patch)`,
 *   `setStatus(id, statusKey, { note?, notifyCustomer?, by }) → order` (validates the key, appends an event, emits
 *   `order.status`), `publicTracking(code) → { code, title, status, statusLabel, stageIndex, stages: [{ key, label,
 *   reachedAt }], events: [{ label, note, at }], eta, cancelled } | null` (public-safe fields only).
 *
 * Building blocks:
 *   `isUniqueViolation(err)` from src/db.js tells a duplicate tracking code from other errors.
 */

/** @typedef {import('./app.js').App} App */

/**
 * Will attach `app.services.orders`.
 * @param {App} _app
 */
export function install(_app) {}
