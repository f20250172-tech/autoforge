// @ts-check
/**
 * STUB: Chat conversations and the reply engine (with rules.js, ai.js, state.js).
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §4
 *   **chat** — `getOrCreateWebConversation(visitor) → conversation` (stores the greeting as the first bot message),
 *   `getOrCreateWhatsappConversation({ phone?, userId?, name? }) → conversation`, `getConversation(id)`,
 *   `listConversations({ status?, channel?, q?, limit?, offset? })`, `listMessages(conversationId, { afterId?, limit? })`,
 *   `async handleInbound({ conversationId, text, sender, clientId?, meta? }) → { inbound, replies }` (the engine, §6),
 *   `async sendAdminMessage(conversationId, text, { adminId?, via }) → message` (delivers to the visitor by SSE or to the
 *   customer by WhatsApp; switches the conversation to `human` mode), `addBotMessage(conversationId, text, meta?)`,
 *   `setMode(conversationId, mode)`, `setStatus(conversationId, status)`, `markRead(conversationId)`.
 *
 * SPEC §6
 *   `handleInbound` runs these stages in order and stops at the first that produces replies:
 *
 *   1. **Store** the inbound message (idempotent on `clientId` / provider id), update `last_inbound_at`; first inbound
 *      message of a conversation emits `chat.started`.
 *   2. **Human mode** — when `mode = human`: no automatic reply; admins are notified through SSE and the owner by
 *      WhatsApp at most once per 10 minutes per conversation.
 *   3. **Deterministic intents** (`rules.js`, language-light keyword rules, tested):
 *      - *opt-out* (WhatsApp only: `stop`, `unsubscribe`) → clear `wa_opt_in`, confirm once;
 *      - *hand-off* (`human`, `agent`, `person`, `representative`, `talk to someone`, `call me`) → `mode = human`,
 *        `status = pending_human`, reply `chat.handoffMessage`, emit `chat.handoff`;
 *      - *order tracking* — a token shaped like a tracking code, or tracking words (`track`, `where is my order`,
 *        `order status`): with a code → reply with stage and latest public note (unknown code → say so and ask to
 *        re-check); without → ask for the code (`state.awaiting = 'order_code'`);
 *      - *awaited contact details* — when `state.awaiting = 'contact'`: extract phone / e-mail / name from the message;
 *        with a usable phone or e-mail → upsert the customer, link visitor and conversation, create the pending
 *        interest, confirm; otherwise ask once more, then drop the request politely.
 *   4. **AI reply** (when an endpoint is configured): one chat-completion call (12 s timeout, `AI_MODEL`) with a system
 *      prompt built from the business block, offerings, the 4 best knowledge-base matches, the conversation's last 10
 *      messages and strict rules (answer only from the provided facts; never invent prices, stock or policies; keep it
 *      under 80 words; offer a person when unsure). The model is asked for JSON
 *      `{ "reply": string, "interest": null | { "offeringKey": string|null, "summary": string }, "needsHuman": boolean }`;
 *      output is parsed tolerantly (fenced or bare JSON; plain text is treated as the reply). Timeouts, errors and empty
 *      answers fall through to stage 5 — the visitor always gets an answer.
 *   5. **Rule-based reply** — greeting/thanks/bye, opening hours, contact/location, offerings list, price/lead time of a
 *      mentioned offering, best knowledge-base match above a score threshold; otherwise a helpful fallback offering a
 *      person or a call-back.
 *   6. **Interest capture** — when stage 4 reported an interest or the rules detect buying intent (order, buy, quote,
 *      price for, interested in, book) with or without a named offering: if the customer's contact is known → create
 *      the interest (emits `interest.created`); else remember it in `state.pendingInterest`, set
 *      `state.awaiting = 'contact'` and append a short request for name and WhatsApp number or e-mail including the
 *      consent text.
 *
 *   Replies are stored as `bot` messages, pushed over SSE (web) or queued on WhatsApp (channel `whatsapp`), and a
 *   `typing` event brackets the AI call. The engine never throws to the caller for model or delivery problems.
 *
 * Building blocks:
 *   Use `app.fetch` for the AI call and `app.settings.effective('ai')` for its endpoint.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will attach `app.services.chat`.
 * @param {App} _app
 */
export function install(_app) {}
