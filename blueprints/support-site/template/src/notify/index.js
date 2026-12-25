// @ts-check
/**
 * STUB: Bus events to WhatsApp and e-mail messages (with templates.js, digest.js, owner-commands.js).
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §4
 *   **notify** — subscribes to bus events and turns them into WhatsApp (and e-mail) messages (§7);
 *   `async sendTest() → waMessage`, `preview(eventType, payload) → { owner?, customer? }`.
 *
 * SPEC §4
 *   `visitor.new { visitor }`, `chat.started { conversation, message }` (first inbound message of a conversation),
 *   `chat.message { conversation, message }`, `chat.handoff { conversation, reason }`, `interest.created { interest,
 *   customer }`, `order.created { order, customer }`, `order.status { order, customer, previous, note, notifyCustomer }`,
 *   `wa.inbound { message }`, `wa.status { id, status }`, `settings.changed { section }`. Every event is also appended to
 *   `event_log`.
 *
 * SPEC §7
 *   `notify` listens to bus events and enqueues messages according to `notifications` in the config (overridable in
 *   admin settings):
 *
 *   | Event | Owner (WhatsApp → `OWNER_WHATSAPP`) | Customer (needs phone + opt-in) |
 *   |---|---|---|
 *   | `visitor.new` | `instant`: one alert per visitor, at most 1/min and 30/day (overflow joins the digest); `digest`: hourly summary (visitors, chats, interests, orders) only when non-zero; `off` | — |
 *   | `chat.started` | visitor's first message + admin link | — |
 *   | `chat.handoff` | "wants a person" + admin link | — |
 *   | `interest.created` | name, contact, offering, message, admin link | confirmation (`interestConfirmation`) |
 *   | `order.created` | code, title, customer, admin link | confirmation with tracking link |
 *   | `order.status` | — | the stage's `customerMessage` + note + tracking link (`orderUpdates`, and `notifyCustomer` not false) |
 *
 *   Templates live in `notify/templates.js`, are plain text, ≤ 1 000 characters, and render placeholders with missing
 *   values as empty strings. E-mail (when SMTP is configured) mirrors owner alerts to `OWNER_EMAIL` and customer
 *   confirmations/updates to customers with an e-mail address.
 *
 *   **Owner commands** — inbound WhatsApp messages from `OWNER_WHATSAPP` are commands, never customer chat:
 *   `help`; `orders` (open orders); `leads` (new interests); `status <code> <stage key | label prefix | number> [note]`;
 *   `reply <conversation id> <text>`; `ai on|off <conversation id>`. Unknown input → the help text. Every command
 *   answers with a short confirmation or a precise error.
 *
 * Building blocks:
 *   `app.settings.effective('notifications')` already merges the admin's choices over the configuration.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will attach `app.services.notify`.
 * @param {App} _app
 */
export function install(_app) {}
