// @ts-check
/**
 * STUB: Public JSON API except chat.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §5
 *   | `POST /api/visit` | `{ path, referrer?, utm? }` → `{ isNew, chatEnabled }` (identifies the visitor, records the page view) |
 *   | `GET /api/site` | → public config subset for the widget (business name, assistant name, quick replies, offerings `{ key, name }`, WhatsApp link when a number is set) |
 *   | `POST /api/interest` | `{ name, phone?, email?, offeringKey?, kind, message?, quantity?, consent, website? }` → `{ ok, interestId, orderCode?, trackUrl?, whatsappLink? }` ; requires a phone or an e-mail; `consent` must be true; `website` is a honeypot (non-empty → pretend success, store nothing); `kind: 'order'` also creates the order |
 *   | `GET /api/orders/track?code=` | → `publicTracking` result or 404 `{ error }` |
 *
 * SPEC §5
 *   Errors are `{ error: { code, message, fields? } }` with a fitting status (400 validation, 401, 403, 404, 413, 429,
 *   500). Rate limits (per visitor id and per IP, sliding window, in memory): chat messages 20/min, interest form
 *   5/10 min, tracking lookups 30/min, visit 60/min, admin login 5/min. Bodies are JSON only, ≤ 64 KB (the WhatsApp webhook route alone accepts up to 3 MB and keeps the raw bytes for signature checks).
 *
 * Building blocks:
 *   `throw validationError({ field: 'message' })` from src/util.js produces the 400 answer with `fields`.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will register the routes above.
 * @param {App} _app
 */
export function install(_app) {}
