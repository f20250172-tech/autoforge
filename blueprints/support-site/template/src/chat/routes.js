// @ts-check
/**
 * STUB: Visitor chat routes.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §5
 *   | `GET /api/chat` | → `{ conversation: { id, mode, status }, messages }` (creates the conversation + greeting on first call) |
 *   | `POST /api/chat/messages` | `{ text, clientId }` → `{ message, replies }` ; text 1–2000 chars; duplicate `clientId` is idempotent |
 *   | `GET /api/chat/stream` | SSE: `message`, `typing`, `mode` events for this visitor's conversation; heartbeat every 25 s |
 *
 * SPEC §5
 *   Errors are `{ error: { code, message, fields? } }` with a fitting status (400 validation, 401, 403, 404, 413, 429,
 *   500). Rate limits (per visitor id and per IP, sliding window, in memory): chat messages 20/min, interest form
 *   5/10 min, tracking lookups 30/min, visit 60/min, admin login 5/min. Bodies are JSON only, ≤ 64 KB (the WhatsApp webhook route alone accepts up to 3 MB and keeps the raw bytes for signature checks).
 *
 * Building blocks:
 *   Limits: `rateLimit(app.limiter, 'chat', { limit: 20, windowMs: 60_000 }, (ctx) => [ctx.ipKey, visitorId])`.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will register the routes above.
 * @param {App} _app
 */
export function install(_app) {}
