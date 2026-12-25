// @ts-check
/**
 * STUB: Customers, merge by phone / e-mail, timeline, anonymise.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §4
 *   **customers** — `upsertByContact({ name?, phone?, email?, waOptIn?, source }) → customer` (match by phone, then
 *   e-mail; fills empty fields, never overwrites a non-empty name with an empty one; setting `waOptIn: true` stamps
 *   `wa_opt_in_at`), `get(id)`, `getByPhone(phone)`, `find({ q?, limit?, offset? }) → { items, total }`,
 *   `update(id, patch)`, `timeline(id) → entries[]` (page views, messages, interests, orders, order events, WhatsApp
 *   messages merged newest first), `exportData(id)`, `anonymize(id)` (removes name, phone, e-mail, notes; keeps order
 *   records).
 */

/** @typedef {import('./app.js').App} App */

/**
 * Will attach `app.services.customers`.
 * @param {App} _app
 */
export function install(_app) {}
