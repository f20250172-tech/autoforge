// @ts-check
/**
 * STUB: WhatsApp manager: outbox, driver selection, inbound routing.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §4
 *   **whatsapp** — `status() → { driver, state: 'ready'|'connecting'|'disconnected'|'unconfigured'|'error', detail,
 *   canReceive, ownerConfigured }`, `enqueue({ to?, userId?, text, purpose, related?, conversationId?, template? }) → waMessage`
 *   (`to` = phone, `userId` = WhatsApp user id; stores `queued`; the outbox worker sends), `async processOutbox() → { sent, failed }`, `listMessages(filter)`,
 *   `async simulateInbound({ from, text, name? })` (mock driver), `isWindowOpen(phone) → boolean`,
 *   `async handleInbound({ from?, userId?, text, name?, providerId?, fromOwnerDevice?, kind? })` (called by drivers and the webhook),
 *   `async restart()` (re-read settings and reconnect), driver-specific `pair({ phone })` / `logout()` for Baileys.
 *
 * SPEC §8
 *   `whatsapp/index.js` owns the outbox and selects one driver. Drivers implement
 *   `{ name, async start(handlers), async stop(), status(), async send({ to, text, template? }) → { providerId } }` and
 *   call `handlers.onInbound({ from, text, name?, providerId?, fromOwnerDevice? })` / `handlers.onStatus({ providerId,
 *   status, error? })`.
 *
 *   - **Outbox** — `enqueue` validates and normalises the number, stores the row, and the worker (every 5 s and right
 *     after enqueue) sends due rows. Failures retry with back-off (30 s, 2 min, 10 min, 1 h; 5 attempts) unless the
 *     error is permanent (invalid number, not on WhatsApp, template missing, outside the 24-hour window without a
 *     template, authentication). Customer messages are only sent to customers with `wa_opt_in = 1`, except replies
 *     inside a conversation the customer started. At most 1 message per second leaves the process, and at most one every 6 seconds to the same recipient after a burst of 5.
 *   - **mock** (default) — nothing leaves the machine; rows become `simulated`; `simulateInbound` feeds the same path
 *     as a real message so the whole flow can be demonstrated and tested from the admin "WhatsApp" page.
 *   - **cloud** — Meta WhatsApp Cloud API (facts verified in `docs/research/whatsapp-cloud-api-facts.md` of the
 *     AutoForge repository; the driver follows them exactly):
 *     - *Send*: `POST {base}/{version}/{PHONE_NUMBER_ID}/messages`, `Authorization: Bearer <token>`, JSON
 *       `{ messaging_product: "whatsapp", recipient_type: "individual", to: "+<digits>", type: "text",
 *       text: { preview_url: false, body } }` (body ≤ 4096 chars; longer text is split on paragraph boundaries).
 *       The number is always sent **with a leading `+` and country code** (without the plus Meta prepends the business
 *       number's own country code). When only a WhatsApp user id is known the message uses `recipient: "<id>"` instead
 *       of `to`. Success: `messages[0].id`. Templates: `type: "template"`, `template: { name, language: { code },
 *       components: [{ type: "body", parameters: [{ type: "text", text }] }] }`; parameter text is sanitised (no
 *       new-lines or tabs, no run of more than 4 spaces, ≤ 1000 chars).
 *     - *Errors*: `{ error: { message, type, code, error_data: { details }, fbtrace_id } }`. Permanent (no retry):
 *       190 (token expired/invalid), 100 and 131009 (bad parameter), 131026 (undeliverable / not on WhatsApp), 131030
 *       (recipient not in the test number's allowed list), 131047 (outside the 24-hour window), 131051, 131058,
 *       132000 / 132001 / 132015 (template problems), 368. Retry with back-off: 130429 (throughput), 131056 (pair rate
 *       limit: wait 4^n seconds), 131048 / 131049, 131000, 2, any 5xx and network errors. Every failure stores Meta's
 *       `details` text in `wa_messages.error` in plain words the owner can act on.
 *     - *Webhook handshake*: `GET` with `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge` → 200 and the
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
 *     - *Window and cost rules*: free-form text is only allowed within 24 hours of the person's last message
 *       (`isWindowOpen` = last inbound from that number/user id < 24 h ago). Outside it the driver sends the configured
 *       template (`WA_CLOUD_TEMPLATE_UPDATE` for customers, `WA_CLOUD_TEMPLATE_OWNER` for owner alerts) with the message
 *       text as its single body parameter, or fails the row permanently with a clear explanation when no template is
 *       configured. Since 1 Oct 2026 Meta bills free-form replies beyond 1 000 service messages per month per number and
 *       all template messages; the admin WhatsApp page shows this month's counts so the owner can stay inside the
 *       free tier.
 *     - After a successful reply the driver marks the inbound message read; while the AI is composing it sends the
 *       read + typing indicator (`{ messaging_product, status: "read", message_id, typing_indicator: { type: "text" } }`).
 *   - **callmebot** — owner alerts only (free personal gateway, `GET https://api.callmebot.com/whatsapp.php?phone=+<digits>&text=…&apikey=…`);
 *     refuses customer messages with a clear error. The service answers HTTP 2xx even for failures, so the driver reads
 *     the response text: success only when it contains "message queued"; known failure phrases (invalid key, paused,
 *     not activated, spam, too many requests) are stored as the error. Its sign-up is sometimes closed ("bot is full").
 *   - **baileys** — optional, unofficial WhatsApp-Web link (package `baileys` ≥ 7.2.2; older versions have known
 *     security advisories and are refused). Loaded with dynamic `import('baileys')` only when selected; if the package
 *     is not installed the status explains how to install it (`npm install baileys`). Uses pairing-code login (no QR
 *     rendering), stores its session under `DATA_DIR/whatsapp-session`, reconnects with back-off, and applies the
 *     safety rules below.
 *   - **Inbound routing** (`handleInbound`): owner number → owner commands; otherwise find/create the customer by
 *     phone and the WhatsApp conversation; a message containing an order tracking code links that order's customer to
 *     this phone and sets opt-in; then, depending on `WA_AUTOREPLY` (`customers_only` = only numbers already known as
 *     customers or carrying a tracking code / site reference; `all`; `off`), pass the text to the chat engine.
 *   - **Personal-number safety (Baileys)** — never reply in group chats or to status broadcasts; default
 *     `customers_only`; when the account owner answers a customer manually from their phone (a `fromMe` message not
 *     sent by this app), store it as an admin message and switch that conversation to `human` mode; messages typed in
 *     the "message yourself" chat are owner commands.
 *   - **Site → WhatsApp link** — when `business.whatsappNumber` is set, pages and the form confirmation show
 *     `https://wa.me/<number>?text=…` links with a prefilled message that carries the tracking code, so the customer's
 *     first message opens the 24-hour window, proves opt-in and links the phone to the order.
 *
 * Building blocks:
 *   Start the driver in `app.onStart(...)`, stop it in `app.onStop(...)`; run the worker with `app.jobs.every(...)` and
 *   `app.jobs.runNow(...)`. Until this module exists `/healthz` reports `whatsapp: 'unconfigured'`.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will attach `app.services.whatsapp`.
 * @param {App} _app
 */
export function install(_app) {}
