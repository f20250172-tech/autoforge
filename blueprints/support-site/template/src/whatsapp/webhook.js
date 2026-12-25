// @ts-check
/**
 * STUB: Meta Cloud API webhook.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §5
 *   | `GET /webhooks/whatsapp`, `POST /webhooks/whatsapp` | Meta Cloud API verification and notifications (§8) |
 *
 * SPEC §8
 *   - *Webhook handshake*: `GET` with `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge` → 200 and the
 *       challenge as plain text when the token matches (constant-time), otherwise 403.
 *     - *Webhook notifications*: `POST` (raw body up to 3 MB). When the app secret is configured the
 *       `X-Hub-Signature-256: sha256=<hex>` header must equal HMAC-SHA256(raw body, app secret) (constant-time) or the
 *       request is rejected with 401; without a configured secret notifications are accepted and the admin page warns.
 *       The handler answers 200 immediately and processes asynchronously. It walks `entry[].changes[]` with
 *       `field == "messages"`, and for each `value`:
 *       `messages[]` — sender is `from` (digits) and/or `from_user_id` (**`from` and `contacts[].wa_id` may be absent**
 *       for people with usernames), display name from `contacts[].profile.name`, id `id`, `timestamp` (string, unix
 *       seconds); text is `text.body` for `type: "text"`, `interactive.button_reply.title` / `interactive.list_reply.title`
 *       for `type: "interactive"`, `button.text` for `type: "button"`; any other type gets one polite "I can only read
 *       text messages" reply. Messages are de-duplicated by id (Meta retries for up to 7 days).
 *       `statuses[]` — `{ id, status: sent|delivered|read|failed|played, errors? }` update the matching `wa_messages` row,
 *       never moving backwards (`sent < delivered < read`; `failed` is final and stores the error text).
 *
 * Building blocks:
 *   Raw bytes for the signature: `await ctx.readRaw({ limit: WEBHOOK_BODY_LIMIT })`, then `parseJsonBytes(raw)`, both from
 *   src/http/body.js.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will register the routes above.
 * @param {App} _app
 */
export function install(_app) {}
