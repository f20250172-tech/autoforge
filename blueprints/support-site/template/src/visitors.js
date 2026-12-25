// @ts-check
/**
 * STUB: Visitor identification and page views.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §4
 *   **visitors** — `identify(req, res) → visitor` (reads or sets the `vid` cookie: HttpOnly, SameSite=Lax, 1 year, Secure
 *   when the request is HTTPS), `recordVisit(visitor, { path, referrer, utm }) → { isNew }` (emits `visitor.new` once per
 *   new non-bot visitor), `get(id)`, `list({ limit, offset })`, `linkCustomer(visitorId, customerId)`.
 *
 * Building blocks:
 *   `ctx.ipHash` and `ctx.secure` hold what `identify(req, res)` needs; from a raw request use `app.requestInfo(req)`.
 *   Cookie helpers: `parseCookies`, `setCookie` in src/http/security.js.
 */

/** @typedef {import('./app.js').App} App */

/**
 * Will attach `app.services.visitors`.
 * @param {App} _app
 */
export function install(_app) {}
