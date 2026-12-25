# Blueprint: support-site

A complete, deployable small-business website with built-in customer support:

- public site rendered from one config file (offerings, FAQ, contact, interest / quote / order form, order tracking);
- a live chat widget that greets **every new visitor**, answers automatically (AI when configured, rules otherwise)
  and hands over to a person on request;
- **WhatsApp**: alerts to the owner (new visitor, chat, interest, order, hand-off), confirmations and order-progress
  updates to customers, automatic replies to customers who write to the business number, and owner commands;
- a **database** holding every visitor, customer, conversation, interest and order with full history;
- an admin dashboard (inbox, leads, orders, customers, WhatsApp, knowledge base, settings);
- free deployment: runs with `node server.js`, in Docker, behind a free tunnel or on a free host.

The template in `template/` is a standalone project: plain ES-module JavaScript for **Node.js ≥ 22.13 with zero npm
dependencies** (`node:http`, `node:sqlite`, `node:crypto`, global `fetch`, `node:test`). It must never import from
AutoForge. The engineering standards in the repository's `CONTRIBUTING.md` apply (JSDoc + `// @ts-check`, named
exports, no work at import time, cross-platform paths, hermetic tests); the template has its own small helpers
instead of AutoForge's `src/core`.

## 1. Layout

```
template/
  package.json            scripts: start, test, test:e2e, smoke, backup, set-password ; no dependencies
  server.js               entry: load env + config, createApp(), listen, graceful shutdown
  site.config.json        all business content (the file the builder generates)
  .env.example            every runtime setting, documented
  src/
    app.js                composition root: createApp(options) → App ; installs modules in order
    env.js                .env loader + typed runtime settings
    config.js             load + validate + normalise site.config.json
    db.js  schema.js      node:sqlite wrapper (WAL, tx, migrations) and DDL
    log.js  util.js       logger; ids, escapeHtml, clamp, time helpers
    settings.js           runtime settings (DB) merged with env
    http/                 router.js, body.js, static.js, sse.js, security.js (headers, rate limit, csrf, cookies)
    auth.js               admin users, password hashing (scrypt), sessions, login throttling
    events.js             in-process event bus
    jobs.js               interval jobs registry (outbox worker, digests, cleanup, backups)
    visitors.js           visitor identification + page views
    customers.js          customers, merge by phone/email, timeline, anonymise
    orders.js             interests (leads), orders, stages, tracking codes
    kb.js                 knowledge base articles + search
    chat/                 engine.js, rules.js, ai.js, state.js
    whatsapp/             index.js (manager), phone.js, outbox.js, mock.js, cloud.js, callmebot.js, baileys.js, webhook.js
    notify/               index.js (event → messages), templates.js, digest.js, owner-commands.js
    email/                smtp.js (optional channel)
    pages/                render.js (layout + escaping), home.js, track.js, privacy.js, seo.js
    api/                  public.js, admin.js
  public/                 css/site.css, js/site.js, js/chat-widget.js, favicon.svg
  admin/                  index.html, admin.css, admin.js
  scripts/                smoke.js, backup.js, set-admin-password.js, tunnel.js (opens the tunnel and starts the site)
  test/                   helpers.js, *.test.js, e2e/*.e2e.js
  Dockerfile  docker-compose.yml  .dockerignore
  deploy/                 render.yaml, fly.toml, support-site.service, com.support-site.plist, ecosystem.config.cjs,
                          Caddyfile, start.bat, start.sh, first-run.cjs, container.js
  .env.example  .gitignore  (secrets and data never go into a repository)
  README.md  docs/WHATSAPP.md  docs/DEPLOY.md  docs/ADMIN.md
```

### Module system

`createApp(options)` builds an `App` object and installs modules in a fixed order. Every module file exports
`install(app)`; it attaches its service to `app.services.<name>`, registers routes, event listeners and jobs.
Modules call each other only through `app.services.*` **at call time** (never at install time), so install order
only matters for `core` things.

```js
/** @typedef {object} App
 *  @property {object} config      normalised site.config.json (frozen)
 *  @property {object} env         runtime settings from the environment (frozen)
 *  @property {Db} db
 *  @property {{ now(): number }} clock
 *  @property {Logger} log
 *  @property {EventBus} bus       emit(type, payload) / on(type, fn)
 *  @property {Router} router      get/post/patch/put/delete(path, ...handlers) ; path params `:id`
 *  @property {SseHub} sse         channel(name).send(event, data) ; subscribe(req, res, channelNames)
 *  @property {Jobs} jobs          every(name, ms, fn) ; runNow(name)
 *  @property {Settings} settings  get(key, fallback) / set(key, value) / effective(section)
 *  @property {Record<string, any>} services
 *  @property {typeof fetch} fetch injected fetch (tests replace it)
 *  @property {() => Promise<{ port: number, url: string }>} start
 *  @property {() => Promise<void>} stop
 */
```

`createApp({ dataDir, config?, configFile?, env?, clock?, fetch?, logger?, port?, host? })` must be fully usable in
tests: in-memory or temp-dir database, port 0, injected clock and fetch, no timers left running after `stop()`.

## 2. Configuration

### 2.1 `site.config.json` (content — generated by the builder, editable by hand)

```jsonc
{
  "business": {
    "name": "Maple & Oak Workshop",          // required, 2–60 chars
    "tagline": "Made-to-order furniture",    // ≤ 90
    "description": "…",                      // 1–3 sentences, ≤ 400
    "industry": "custom furniture",
    "email": "", "phone": "", "address": "", // shown when non-empty
    "whatsappNumber": "",                    // business number, digits with country code; empty hides wa.me links
    "hours": "Mon–Sat 9:00–18:00",
    "currency": "USD",                       // ISO 4217
    "locale": "en"                           // BCP 47, used for number/date formatting
  },
  "brand": { "primaryColor": "#0f766e", "accentColor": "#b45309", "logoText": "Maple & Oak" },
  "hero": { "headline": "…", "subheadline": "…", "ctaLabel": "Request a quote", "secondaryCtaLabel": "Track an order" },
  "offerings": [                             // 1–12
    { "key": "dining-table", "name": "Dining tables", "description": "…", "priceFrom": 450, "priceNote": "from",
      "leadTime": "3–4 weeks", "tags": ["oak", "walnut"] }
  ],
  "process": [ { "title": "Tell us what you need", "text": "…" } ],      // 0–6 "how it works" steps
  "testimonials": [],                        // only real ones supplied by the owner; never invented
  "faq": [ { "q": "…", "a": "…" } ],         // 0–20 ; also seeds the knowledge base
  "orderStages": [                           // 3–10, in order; "cancelled" is implicit
    { "key": "received",    "label": "Order received", "customerMessage": "We have received your order {code}." },
    { "key": "confirmed",   "label": "Confirmed",      "customerMessage": "Your order {code} is confirmed." },
    { "key": "in_progress", "label": "In progress",    "customerMessage": "We are working on your order {code}." },
    { "key": "ready",       "label": "Ready",          "customerMessage": "Your order {code} is ready." },
    { "key": "shipped",     "label": "On its way",     "customerMessage": "Your order {code} is on its way." },
    { "key": "delivered",   "label": "Delivered",      "customerMessage": "Your order {code} was delivered. Thank you!" }
  ],
  "chat": {
    "enabled": true, "assistantName": "Maya",
    "greeting": "Hi! I'm Maya from Maple & Oak. Ask me anything, or tell me what you're looking for.",
    "quickReplies": ["What do you offer?", "Get a quote", "Track my order", "Talk to a person"],
    "handoffMessage": "I'm bringing in a member of our team. They'll reply here as soon as they can.",
    "tone": "friendly and concise"
  },
  "notifications": {
    "owner": { "newVisitor": "digest", "chatStarted": true, "interest": true, "order": true, "handoff": true },
    "customer": { "interestConfirmation": true, "orderUpdates": true }
  },
  "legal": { "consentText": "I agree to be contacted about my enquiry, including on WhatsApp.", "privacyContact": "" }
}
```

`config.js` validates types, lengths, colours (`#rrggbb`), unique offering keys (`[a-z0-9-]`), unique stage keys
(`[a-z_]`), fills defaults for every optional field, and fails at start-up with a message naming the exact field.
`newVisitor` is `"instant" | "digest" | "off"`. Message placeholders: `{code}`, `{name}`, `{business}`, `{status}`,
`{link}`.

### 2.2 Runtime settings (environment / `.env`, overridable in the admin UI where noted)

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `8080`, `127.0.0.1` | listen address (`0.0.0.0` in Docker) |
| `PUBLIC_URL` | `http://localhost:<PORT>` | absolute base used in links sent by WhatsApp / e-mail |
| `DATA_DIR` | `./data` | SQLite file, backups, WhatsApp session |
| `TRUST_PROXY` | `0` | `0` = the connection's address counts. A number N = behind proxies: `X-Forwarded-Proto` is believed and the visitor is the Nth public address from the right of `X-Forwarded-For` (internal addresses are skipped; `1` for one tunnel or reverse proxy). A header name (`Fly-Client-IP`, `X-Real-IP`, `CF-Connecting-IP`) = the host passes the visitor's address there. The admin settings show the result (`GET /admin/api/connection`). |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | `admin`, *(empty)* | first start with no admin user: creates one; when the password is empty a random one is generated and printed once |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` ★ | *(empty)*, *(empty)*, `auto` | any OpenAI-compatible endpoint (FreeLLMAPI: `http://localhost:3001/v1`); empty = rule-based replies only |
| `WHATSAPP_DRIVER` ★ | `mock` | `mock` \| `cloud` \| `baileys` \| `callmebot` |
| `OWNER_WHATSAPP` ★ | *(empty)* | owner's number for alerts and owner commands |
| `WA_DEFAULT_COUNTRY` ★ | *(empty)* | country calling code (digits) applied to local numbers without one |
| `WA_AUTOREPLY` ★ | `customers_only` | `customers_only` \| `all` \| `off` — who gets automatic WhatsApp replies |
| `WA_CLOUD_PHONE_NUMBER_ID`, `WA_CLOUD_ACCESS_TOKEN`, `WA_CLOUD_APP_SECRET`, `WA_CLOUD_VERIFY_TOKEN` ★ | | Meta Cloud API credentials |
| `WA_CLOUD_API_VERSION`, `WA_CLOUD_API_BASE` ★ | `v27.0`, `https://graph.facebook.com` | Graph API version and base URL (the base is overridable so tests and the smoke script can point at a local fake) |
| `WA_CLOUD_TEMPLATE_OWNER`, `WA_CLOUD_TEMPLATE_UPDATE`, `WA_CLOUD_TEMPLATE_LANG` ★ | *(empty)*, *(empty)*, `en` | approved template names used outside the 24-hour window |
| `CALLMEBOT_API_KEY` ★ | | CallMeBot (owner alerts only) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `OWNER_EMAIL` ★ | | optional e-mail channel |

★ = can also be set in the admin UI (stored in the `settings` table). Precedence: environment variable when set and
non-empty, else admin setting, else default. Secrets are never returned by any API (masked to the last 4 characters).

## 3. Data model (SQLite)

All timestamps are epoch milliseconds (INTEGER); JSON columns hold valid JSON; booleans are 0/1; foreign keys on.

| Table | Columns (PK first) |
|---|---|
| `visitors` | `id` TEXT (random 128-bit, the cookie value is this id), `first_seen`, `last_seen`, `visits`, `landing_path`, `referrer`, `utm` JSON, `ua`, `ip_hash`, `is_bot`, `customer_id` NULL |
| `page_views` | `id` INTEGER, `visitor_id`, `path`, `referrer`, `ts` |
| `customers` | `id` INTEGER, `name`, `phone` (digits with country code) UNIQUE NULL, `wa_user_id` (WhatsApp business-scoped user id) UNIQUE NULL, `email` (lower case) UNIQUE NULL, `wa_opt_in`, `wa_opt_in_at`, `wa_opt_out_at`, `notes`, `source`, `anonymized_at` NULL, `created_at`, `updated_at` |
| `conversations` | `id` INTEGER, `channel` (`web`\|`whatsapp`), `visitor_id` NULL, `customer_id` NULL, `wa_phone` NULL, `wa_user_id` NULL, `status` (`open`\|`pending_human`\|`closed`), `mode` (`ai`\|`human`), `state` JSON, `unread_admin`, `last_message_at`, `last_inbound_at`, `created_at`, `updated_at` |
| `messages` | `id` INTEGER, `conversation_id`, `direction` (`in`\|`out`), `sender` (`visitor`\|`customer`\|`bot`\|`admin`\|`system`), `body`, `meta` JSON, `client_id` NULL (dedupe), `created_at` |
| `interests` | `id` INTEGER, `customer_id`, `visitor_id` NULL, `conversation_id` NULL, `kind` (`inquiry`\|`quote`\|`order`), `offering_key` NULL, `offering_name`, `message`, `quantity` NULL, `status` (`new`\|`contacted`\|`qualified`\|`converted`\|`lost`), `source_channel` (`web_form`\|`web_chat`\|`whatsapp`\|`admin`), `order_id` NULL, `note`, `created_at`, `updated_at` |
| `orders` | `id` INTEGER, `code` TEXT UNIQUE, `customer_id`, `interest_id` NULL, `title`, `details`, `amount` NULL, `currency`, `status` (stage key or `cancelled`), `eta` NULL, `created_at`, `updated_at` |
| `order_events` | `id` INTEGER, `order_id`, `status`, `note`, `is_public`, `created_by` (`system`\|`admin`\|`owner_whatsapp`), `created_at` |
| `wa_messages` | `id` INTEGER, `direction`, `phone` NULL, `wa_user_id` NULL (at least one of the two), `body`, `kind` (`text`\|`template`), `template` JSON NULL, `purpose` (`owner_alert`\|`customer_update`\|`chat_reply`\|`test`\|`inbound`), `status` (`queued`\|`sending`\|`sent`\|`delivered`\|`read`\|`failed`\|`simulated`\|`received`), `provider_id` NULL UNIQUE, `error` NULL, `attempts`, `next_attempt_at`, `related_type` NULL, `related_id` NULL, `conversation_id` NULL, `created_at`, `updated_at` |
| `customer_identities` | (`customer_id`, `kind`, `value`), `added_at` — former and additional names and addresses (section 15) |
| `customer_claims` | `customer_id`, `claimed_at` — an address of this customer was typed by somebody without proof (section 15) |
| `kb_articles` | `id` INTEGER, `question`, `answer`, `tags`, `enabled`, `source` (`config`\|`admin`), `created_at`, `updated_at` |
| `settings` | `key` TEXT, `value` JSON, `updated_at` |
| `admin_users` | `id` INTEGER, `username` UNIQUE, `password_hash`, `created_at`, `last_login_at` |
| `admin_sessions` | `token_hash` TEXT, `admin_id`, `csrf_token`, `created_at`, `expires_at`, `ua` |
| `audit_log` | `id` INTEGER, `admin_id` NULL, `action`, `target`, `detail` JSON, `ts` |
| `event_log` | `id` INTEGER, `type`, `payload` JSON, `ts` (feeds digests and the activity feed) |

Order tracking codes: 8 characters from an unambiguous alphabet (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`), shown as
`XXXX-XXXX`, generated with `crypto.randomInt`, unique. Input is accepted case-insensitively with or without the dash.

## 4. Services (the contract between modules)

Each is attached as `app.services.<name>`. Methods are synchronous unless marked `async`.

**visitors** — `identify(req, res) → visitor` (reads or sets the `vid` cookie: HttpOnly, SameSite=Lax, 1 year, Secure
when the request is HTTPS), `recordVisit(visitor, { path, referrer, utm }) → { isNew }` (emits `visitor.new` once per
new non-bot visitor), `get(id)`, `list({ limit, offset })`, `linkCustomer(visitorId, customerId)`.

**customers** — `upsertByContact({ name?, phone?, email?, waOptIn?, source }) → customer` (match by phone, then
e-mail; fills empty fields, never overwrites a non-empty name with an empty one; setting `waOptIn: true` stamps
`wa_opt_in_at`), `get(id)`, `getByPhone(phone)`, `find({ q?, limit?, offset? }) → { items, total }`,
`update(id, patch)`, `timeline(id) → entries[]` (page views, messages, interests, orders, order events, WhatsApp
messages merged newest first), `exportData(id)`, `anonymize(id)` (removes name, phone, e-mail, notes; keeps order
records).

**orders** — `stages() → [{ key, label, customerMessage }]`,
`createInterest({ customerId, visitorId?, conversationId?, kind, offeringKey?, message, quantity?, sourceChannel }) → interest`
(emits `interest.created`; the same customer + offering + kind within 24 h from chat updates the existing row),
`getInterest(id)`, `listInterests({ status?, q?, limit?, offset? }) → { items, total }`, `updateInterest(id, patch)`,
`createOrder({ customerId, interestId?, title, details?, amount?, eta?, by }) → order` (status = first stage, writes
the first `order_events` row, marks the interest `converted`, emits `order.created`),
`getOrder(id)`, `getOrderByCode(code)`, `listOrders({ status?, q?, limit?, offset? })`, `updateOrder(id, patch)`,
`setStatus(id, statusKey, { note?, notifyCustomer?, by }) → order` (validates the key, appends an event, emits
`order.status`), `publicTracking(code) → { code, title, status, statusLabel, stageIndex, stages: [{ key, label,
reachedAt }], events: [{ label, note, at }], eta, cancelled } | null` (public-safe fields only).

**kb** — `search(query, limit) → [{ id, question, answer, score }]`, `list()`, `create()`, `update()`, `remove()`,
`syncFromConfig()` (FAQ entries from the config become `source = 'config'` articles; admin articles are untouched).

**chat** — `getOrCreateWebConversation(visitor) → conversation` (stores the greeting as the first bot message),
`getOrCreateWhatsappConversation({ phone?, userId?, name? }) → conversation`, `getConversation(id)`,
`listConversations({ status?, channel?, q?, limit?, offset? })`, `listMessages(conversationId, { afterId?, limit? })`,
`async handleInbound({ conversationId, text, sender, clientId?, meta? }) → { inbound, replies }` (the engine, §6),
`async sendAdminMessage(conversationId, text, { adminId?, via }) → message` (delivers to the visitor by SSE or to the
customer by WhatsApp; switches the conversation to `human` mode), `addBotMessage(conversationId, text, meta?)`,
`setMode(conversationId, mode)`, `setStatus(conversationId, status)`, `markRead(conversationId)`.

**whatsapp** — `status() → { driver, state: 'ready'|'connecting'|'disconnected'|'unconfigured'|'error', detail,
canReceive, ownerConfigured }`, `enqueue({ to?, userId?, text, purpose, related?, conversationId?, template? }) → waMessage`
(`to` = phone, `userId` = WhatsApp user id; stores `queued`; the outbox worker sends), `async processOutbox() → { sent, failed }`, `listMessages(filter)`,
`async simulateInbound({ from, text, name? })` (mock driver), `isWindowOpen(phone) → boolean`,
`async handleInbound({ from?, userId?, text, name?, providerId?, fromOwnerDevice?, kind? })` (called by drivers and the webhook),
`async restart()` (re-read settings and reconnect), driver-specific `pair({ phone })` / `logout()` for Baileys.

**notify** — subscribes to bus events and turns them into WhatsApp (and e-mail) messages (§7);
`async sendTest() → waMessage`, `preview(eventType, payload) → { owner?, customer? }`.

**settings** — `get(key, fallback)`, `set(key, value)`, `effective(section) → object` (env over DB over default),
`publicView() → object` (secrets masked).

### Bus events

`visitor.new { visitor }`, `chat.started { conversation, message }` (first inbound message of a conversation),
`chat.message { conversation, message }`, `chat.handoff { conversation, reason }`, `interest.created { interest,
customer }`, `order.created { order, customer }`, `order.status { order, customer, previous, note, notifyCustomer }`,
`wa.inbound { message }`, `wa.status { id, status }`, `settings.changed { section }`. Every event is also appended to
`event_log`.

## 5. HTTP surface

### Public pages (server-rendered, work without JavaScript, enhanced with it)

`GET /` home (hero, offerings, process, testimonials when present, FAQ, interest form, contact, footer),
`GET /track` order tracking (optional `?code=`), `GET /privacy`, `GET /theme.css` (CSS variables from `brand`;
text colour on brand backgrounds is chosen for ≥ 4.5:1 contrast), `GET /robots.txt`, `GET /sitemap.xml`,
`GET /healthz` → `{ ok, version, uptimeSec, db, whatsapp }`, static files under `/assets/` (from `public/`) and the
admin app under `/admin/`. Pages include title, meta description, Open Graph tags and LocalBusiness JSON-LD from the
config. All dynamic text is HTML-escaped.

### Public API (JSON)

| Method + path | Body → response |
|---|---|
| `POST /api/visit` | `{ path, referrer?, utm? }` → `{ isNew, chatEnabled }` (identifies the visitor, records the page view) |
| `GET /api/site` | → public config subset for the widget (business name, assistant name, quick replies, offerings `{ key, name }`, WhatsApp link when a number is set) |
| `GET /api/chat` | → `{ conversation: { id, mode, status }, messages }` (creates the conversation + greeting on first call) |
| `POST /api/chat/messages` | `{ text, clientId }` → `{ message, replies }` ; text 1–2000 chars; duplicate `clientId` is idempotent |
| `GET /api/chat/stream` | SSE: `message`, `typing`, `mode` events for this visitor's conversation; heartbeat every 25 s |
| `POST /api/interest` | `{ name, phone?, email?, offeringKey?, kind, message?, quantity?, consent, website? }` → `{ ok, interestId, orderCode?, trackUrl?, whatsappLink? }` ; requires a phone or an e-mail; `consent` must be true; `website` is a honeypot (non-empty → pretend success, store nothing); `kind: 'order'` also creates the order |
| `GET /api/orders/track?code=` | → `publicTracking` result or 404 `{ error }` |
| `GET /webhooks/whatsapp`, `POST /webhooks/whatsapp` | Meta Cloud API verification and notifications (§8) |

Errors are `{ error: { code, message, fields? } }` with a fitting status (400 validation, 401, 403, 404, 413, 429,
500). Rate limits (per visitor id and per IP, sliding window, in memory): chat messages 20/min, interest form
5/10 min, tracking lookups 30/min, visit 60/min, admin login 5/min. Bodies are JSON only, ≤ 64 KB (the WhatsApp webhook route alone accepts up to 3 MB and keeps the raw bytes for signature checks).

### Admin API (`/admin/api/*`; session cookie + `X-CSRF-Token` header on every non-GET)

`POST login`, `POST logout`, `GET me`, `GET overview`, `GET stream` (SSE),
`GET conversations`, `GET conversations/:id`, `POST conversations/:id/messages`, `POST conversations/:id/mode`,
`POST conversations/:id/status`, `POST conversations/:id/read`,
`GET interests`, `GET interests/:id`, `PATCH interests/:id`, `POST interests/:id/convert`,
`GET orders`, `POST orders`, `GET orders/:id`, `PATCH orders/:id`, `POST orders/:id/status`,
`GET customers`, `GET customers/:id`, `PATCH customers/:id`, `GET customers/:id/export`, `DELETE customers/:id`,
`GET whatsapp/status`, `GET whatsapp/messages`, `POST whatsapp/test`, `POST whatsapp/simulate-inbound`,
`POST whatsapp/retry/:id`, `POST whatsapp/pair`, `POST whatsapp/logout`,
`GET kb`, `POST kb`, `PATCH kb/:id`, `DELETE kb/:id`,
`GET settings`, `PUT settings`, `POST password`,
`GET export/:entity.csv` (`customers` \| `interests` \| `orders`), `POST backup`.

List endpoints accept `limit` (≤ 100), `offset`, and their filters, and return `{ items, total }`.

## 6. Chat engine

`handleInbound` runs these stages in order and stops at the first that produces replies:

1. **Store** the inbound message (idempotent on `clientId` / provider id), update `last_inbound_at`; first inbound
   message of a conversation emits `chat.started`.
2. **Human mode** — when `mode = human`: no automatic reply; admins are notified through SSE and the owner by
   WhatsApp at most once per 10 minutes per conversation.
3. **Deterministic intents** (`rules.js`, language-light keyword rules, tested):
   - *opt-out* (WhatsApp only: `stop`, `unsubscribe`) → clear `wa_opt_in`, remember it (`customers.wa_opt_out_at`),
     confirm once; *opt-in* (`start`, `subscribe`) from somebody who had opted out → consent again, confirm;
   - *hand-off* (`human`, `agent`, `person`, `representative`, `talk to someone`, `call me`) → `mode = human`,
     `status = pending_human`, reply `chat.handoffMessage`, emit `chat.handoff`;
   - *order tracking* — a token shaped like a tracking code, or tracking words (`track`, `where is my order`,
     `order status`): with a code → reply with stage and latest public note (unknown code → say so and ask to
     re-check); without → ask for the code (`state.awaiting = 'order_code'`);
   - *awaited contact details* — when `state.awaiting = 'contact'`: extract phone / e-mail / name from the message;
     with a usable phone or e-mail → upsert the customer, link visitor and conversation, create the pending
     interest, confirm; otherwise ask once more, then drop the request politely.
4. **AI reply** (when an endpoint is configured): one chat-completion call (12 s timeout, `AI_MODEL`) with a system
   prompt built from the business block, offerings, the 4 best knowledge-base matches, the conversation's last 10
   messages and strict rules (answer only from the provided facts; never invent prices, stock or policies; keep it
   under 80 words; offer a person when unsure). The model is asked for JSON
   `{ "reply": string, "interest": null | { "offeringKey": string|null, "summary": string }, "needsHuman": boolean }`;
   output is parsed tolerantly (fenced or bare JSON; plain text is treated as the reply). Timeouts, errors and empty
   answers fall through to stage 5 — the visitor always gets an answer.
5. **Rule-based reply** — greeting/thanks/bye, opening hours, contact/location, offerings list, price/lead time of a
   mentioned offering, best knowledge-base match above a score threshold; otherwise a helpful fallback offering a
   person or a call-back.
6. **Interest capture** — when stage 4 reported an interest or the rules detect buying intent (order, buy, quote,
   price for, interested in, book) with or without a named offering: if the customer's contact is known → create
   the interest (emits `interest.created`); else remember it in `state.pendingInterest`, set
   `state.awaiting = 'contact'` and append a short request for name and WhatsApp number or e-mail including the
   consent text.

Replies are stored as `bot` messages, pushed over SSE (web) or queued on WhatsApp (channel `whatsapp`), and a
`typing` event brackets the AI call. The engine never throws to the caller for model or delivery problems.

## 7. Notifications

`notify` listens to bus events and enqueues messages according to `notifications` in the config (overridable in
admin settings):

| Event | Owner (WhatsApp → `OWNER_WHATSAPP`) | Customer (needs phone + opt-in) |
|---|---|---|
| `visitor.new` | `instant`: one alert per visitor, at most 1/min and 30/day (overflow joins the digest); `digest`: hourly summary (visitors, chats, interests, orders) only when non-zero; `off` | — |
| `chat.started` | visitor's first message + admin link | — |
| `chat.handoff` | "wants a person" + admin link | — |
| `interest.created` | name, contact, offering, message, admin link | confirmation (`interestConfirmation`) |
| `order.created` | code, title, customer, admin link | confirmation with tracking link |
| `order.status` | — | the stage's `customerMessage` + note + tracking link (`orderUpdates`, and `notifyCustomer` not false) |

**Alert budgets** (`notify/alerts.js`) — a burst of events must never become a burst of messages on the owner's phone,
and no visitor may be able to silence the alerts that matter. Three budgets that do not use each other up:
(a) news about chats (`chat.started`, enquiries noted in a chat): 12 in 10 minutes, then a pause of 30 minutes for these
only, announced once, and at most 200 in 24 hours; when a pause ends, one message lists the chats still waiting for a
person; (b) hand-offs and human-mode reminders are never dropped: beyond 12 in 10 minutes they are bundled into one
message at most every 10 minutes that lists the waiting chats with links (one chat counts once per 10 minutes);
(c) orders and enquiries from the form: 200 in 24 hours, beyond that one message per hour that lists them with codes and
links, never dropped. The state holds times and record numbers only and survives a restart; the job `notify.bundles`
sends what is due. **Confirmation ceiling** — confirmations to customers for new enquiries and orders (not status
updates, and not for records the team entered) are limited to 20 per hour and 100 per day for the whole site; held-back
ones are logged and counted in the next summary to the owner. **Names in messages** — a typed name that contains a
link, something like a domain or an e-mail address, or five or more digits is not repeated in any message to a customer.

Templates live in `notify/templates.js`, are plain text, ≤ 1 000 characters, and render placeholders with missing
values as empty strings. E-mail (when SMTP is configured) mirrors owner alerts to `OWNER_EMAIL` and customer
confirmations/updates to customers with an e-mail address.

**Owner commands** — inbound WhatsApp messages from `OWNER_WHATSAPP` are commands, never customer chat:
`help`; `orders` (open orders); `leads` (new interests); `status <code> <stage key | label prefix | number> [note]`;
`reply <conversation id> <text>`; `ai on|off <conversation id>`. Unknown input → the help text. Every command
answers with a short confirmation or a precise error.

## 8. WhatsApp

`whatsapp/index.js` owns the outbox and selects one driver. Drivers implement
`{ name, async start(handlers), async stop(), status(), async send({ to, text, template? }) → { providerId } }` and
call `handlers.onInbound({ from, text, name?, providerId?, fromOwnerDevice? })` / `handlers.onStatus({ providerId,
status, error? })`.

- **Outbox** — `enqueue` validates and normalises the number, stores the row, and the worker (every 5 s and right
  after enqueue) sends due rows. Failures retry with back-off (30 s, 2 min, 10 min, 1 h; 5 attempts) unless the
  error is permanent (invalid number, not on WhatsApp, template missing, outside the 24-hour window without a
  template, authentication). Customer messages are only sent to customers with `wa_opt_in = 1`, except replies
  inside a conversation the customer started. At most 1 message per second leaves the process, and at most one every 6 seconds to the same recipient after a burst of 5.
- **mock** (default) — nothing leaves the machine; rows become `simulated`; `simulateInbound` feeds the same path
  as a real message so the whole flow can be demonstrated and tested from the admin "WhatsApp" page.
- **cloud** — Meta WhatsApp Cloud API (facts verified in `docs/research/whatsapp-cloud-api-facts.md` of the
  AutoForge repository; the driver follows them exactly):
  - *Send*: `POST {base}/{version}/{PHONE_NUMBER_ID}/messages`, `Authorization: Bearer <token>`, JSON
    `{ messaging_product: "whatsapp", recipient_type: "individual", to: "+<digits>", type: "text",
    text: { preview_url: false, body } }` (body ≤ 4096 chars; longer text is split on paragraph boundaries).
    The number is always sent **with a leading `+` and country code** (without the plus Meta prepends the business
    number's own country code). When only a WhatsApp user id is known the message uses `recipient: "<id>"` instead
    of `to`. Success: `messages[0].id`. Templates: `type: "template"`, `template: { name, language: { code },
    components: [{ type: "body", parameters: [{ type: "text", text }] }] }`; parameter text is sanitised (no
    new-lines or tabs, no run of more than 4 spaces, ≤ 1000 chars).
  - *Errors*: `{ error: { message, type, code, error_data: { details }, fbtrace_id } }`. Permanent (no retry):
    190 (token expired/invalid), 100 and 131009 (bad parameter), 131026 (undeliverable / not on WhatsApp), 131030
    (recipient not in the test number's allowed list), 131047 (outside the 24-hour window), 131051, 131058,
    132000 / 132001 / 132015 (template problems), 368. Retry with back-off: 130429 (throughput), 131056 (pair rate
    limit: wait 4^n seconds), 131048 / 131049, 131000, 2, any 5xx and network errors. Every failure stores Meta's
    `details` text in `wa_messages.error` in plain words the owner can act on.
  - *Webhook handshake*: `GET` with `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge` → 200 and the
    challenge as plain text when the token matches (constant-time), otherwise 403.
  - *Webhook notifications*: `POST` (raw body up to 3 MB). When the app secret is configured the
    `X-Hub-Signature-256: sha256=<hex>` header must equal HMAC-SHA256(raw body, app secret) (constant-time) or the
    request is rejected with 401; without a configured secret notifications are accepted and the admin page warns.
    The handler answers 200 immediately and processes asynchronously. It walks `entry[].changes[]` with
    `field == "messages"`, and for each `value`:
    `messages[]` — sender is `from` (digits) and/or `from_user_id` (**`from` and `contacts[].wa_id` may be absent**
    for people with usernames), display name from `contacts[].profile.name`, id `id`, `timestamp` (string, unix
    seconds); text is `text.body` for `type: "text"`, `interactive.button_reply.title` / `interactive.list_reply.title`
    for `type: "interactive"`, `button.text` for `type: "button"`; any other type gets one polite "I can only read
    text messages" reply. Messages are de-duplicated by id (Meta retries for up to 7 days).
    `statuses[]` — `{ id, status: sent|delivered|read|failed|played, errors? }` update the matching `wa_messages` row,
    never moving backwards (`sent < delivered < read`; `failed` is final and stores the error text).
  - *Window and cost rules*: free-form text is only allowed within 24 hours of the person's last message
    (`isWindowOpen` = last inbound from that number/user id < 24 h ago). Outside it the driver sends the configured
    template (`WA_CLOUD_TEMPLATE_UPDATE` for customers, `WA_CLOUD_TEMPLATE_OWNER` for owner alerts) with the message
    text as its single body parameter, or fails the row permanently with a clear explanation when no template is
    configured. Since 1 Oct 2026 Meta bills free-form replies beyond 1 000 service messages per month per number and
    all template messages; the admin WhatsApp page shows this month's counts so the owner can stay inside the
    free tier.
  - After a successful reply the driver marks the inbound message read; while the AI is composing it sends the
    read + typing indicator (`{ messaging_product, status: "read", message_id, typing_indicator: { type: "text" } }`).
- **callmebot** — owner alerts only (free personal gateway, `GET https://api.callmebot.com/whatsapp.php?phone=+<digits>&text=…&apikey=…`);
  refuses customer messages with a clear error. The service answers HTTP 2xx even for failures, so the driver reads
  the response text: success only when it contains "message queued"; known failure phrases (invalid key, paused,
  not activated, spam, too many requests) are stored as the error. Its sign-up is sometimes closed ("bot is full").
- **baileys** — optional, unofficial WhatsApp-Web link (package `baileys` ≥ 7.2.2; older versions have known
  security advisories and are refused). Loaded with dynamic `import('baileys')` only when selected; if the package
  is not installed the status explains how to install it (`npm install baileys`). Uses pairing-code login (no QR
  rendering), stores its session under `DATA_DIR/whatsapp-session`, reconnects with back-off, and applies the
  safety rules below.
- **Inbound routing** (`handleInbound`): owner number → owner commands; otherwise find/create the customer by
  phone and the WhatsApp conversation; a message containing an order tracking code links that order's customer to
  this phone and sets opt-in, **unless that person asked to stop before** (then the number is linked and the question
  answered, but updates stay off until `start`, the consent box of a form, or the admin records consent); then, depending on `WA_AUTOREPLY` (`customers_only` = only numbers already known as
  customers or carrying a tracking code / site reference; `all`; `off`), pass the text to the chat engine.
- **Personal-number safety (Baileys)** — never reply in group chats or to status broadcasts; default
  `customers_only`; when the account owner answers a customer manually from their phone (a `fromMe` message not
  sent by this app), store it as an admin message and switch that conversation to `human` mode; messages typed in
  the "message yourself" chat are owner commands.
- **Site → WhatsApp link** — when `business.whatsappNumber` is set, pages and the form confirmation show
  `https://wa.me/<number>?text=…` links with a prefilled message that carries the tracking code, so the customer's
  first message opens the 24-hour window, proves opt-in and links the phone to the order.

## 9. Security and privacy

- Admin: scrypt-hashed passwords, random 256-bit session tokens stored hashed, cookie `HttpOnly; SameSite=Lax`
  (+ `Secure` on HTTPS), 12-hour expiry, CSRF token header on every state-changing request, login throttling,
  audit log of admin actions.
- Every response: `Content-Security-Policy` (`default-src 'self'`; no inline scripts), `X-Content-Type-Options`,
  `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy`; HSTS when served over HTTPS.
- Input validation on every endpoint, bound SQL parameters only, HTML escaping everywhere, static files confined to
  their directory, request bodies capped, per-IP and per-visitor rate limits, honeypot on the public form.
- IP addresses are stored only as salted hashes. WhatsApp messages to customers require consent. The privacy page
  states what is stored. Admins can export or anonymise a customer.
- `TRUST_PROXY` controls whether forwarding headers are believed. The server never fetches user-supplied URLs.

## 10. Front end

- No framework, no build, no external requests (system font stack, inline SVG icons). Responsive from 320 px.
- Accessible: labelled controls, visible focus, sufficient contrast, `aria-live` for chat messages, the widget is a
  dialog reachable and closable by keyboard, `prefers-reduced-motion` respected.
- Chat widget: launcher bubble on every page; for a new visitor a greeting teaser appears after ~3 s; opening loads
  history, connects SSE (auto-reconnect with back-off, falls back to polling), shows quick replies, typing
  indicator, delivery state and an inline retry for failed sends; state survives page navigation.
- Interest form: inline validation, offering preselected from the card that was clicked, consent checkbox, success
  panel with tracking link and the "continue on WhatsApp" button.
- Admin app: single page with hash routes — Overview, Inbox (live), Leads, Orders (stage stepper, status update
  with customer notification toggle), Customers (timeline), WhatsApp (status, simulator in mock mode, outbox),
  Knowledge base, Settings. Works on a phone.

## 11. Operations

- `node server.js` starts everything; SIGINT/SIGTERM shut down gracefully (stop jobs, close SSE, close DB).
- `scripts/smoke.js` boots the app on a free port with a temporary data directory, exercises the main public and
  admin endpoints end to end (visit → chat → interest/order → status update → tracking → WhatsApp outbox in mock
  mode) and exits non-zero on any mismatch.
- `src/backup.js` writes a consistent, verified copy of the database to `DATA_DIR/backups/`, keeping the newest 7.
  The job `backup.daily` checks hourly and makes one when the newest is older than 24 hours (so a computer that was
  switched off catches up); `scripts/backup.js` and the admin button make one at once.
- `server.js` also stops on the process message `shutdown` (process managers that cannot send signals).
- `scripts/tunnel.js` opens a Cloudflare quick tunnel and, when the site is not running yet, starts it with
  `PUBLIC_URL` set to the tunnel address and `TRUST_PROXY=1`, and stops it with the tunnel.
- `Dockerfile` (non-root, `/data` volume, healthcheck), `docker-compose.yml`, and `deploy/` files for a free tunnel
  and free hosts; guides in `docs/`.

## 12. Tests

`npm test` (= `node --test`) runs unit and HTTP integration tests with no network and no browser; it is the
blueprint's verification gate together with the smoke script. `npm run test:e2e` runs the Playwright journeys when
Playwright is installed and exits successfully with a "skipped" notice when it is not.

## 13. Foundation notes (decisions made while building `src/app.js` and friends — binding for all modules)

- `createApp()` is **async** (`await createApp(options)`); a module's `install(app)` may be async too.
- Route handlers receive ONE context object: `async (ctx) => …` with `ctx.req`, `ctx.res`, `ctx.params`, `ctx.query`,
  body helpers and reply helpers as implemented in `src/http/router.js` and `src/http/body.js` — read those files and
  `test/helpers.js` before writing routes or tests. Services that the spec describes as taking `(req, res)` take the
  raw objects: call them with `ctx.req, ctx.res`.
- `App` also exposes `limiter`, `dataDir`, `rootDir`, `version`, `publicUrl`, `requestInfo`, `onStart(fn)`,
  `onStop(fn)` (use these hooks for anything that must start/stop with the server, e.g. WhatsApp drivers, workers).
  Job timers only run after `app.start()`.
- `src/auth.js` already registers `POST /admin/api/login`, `POST /admin/api/logout`, `GET /admin/api/me` and
  `POST /admin/api/password`; `api/admin.js` must not register them again (duplicate routes throw at start-up).
- `pages/index.js` mounts the static files (`/assets/*` from `public/`, `/admin/*` from `admin/`) and sets the HTML
  error page; nothing else serves them.
- Tables are STRICT (wrong value types are errors; `orders.eta` is epoch milliseconds). Customers, conversations and
  orders that have dependants cannot be deleted — anonymise instead.
- Order codes are stored WITHOUT the dash (`ABCD2345`), always shown WITH it (`ABCD-2345`), and accepted in either
  form, any letter case.
- Testimonials are `{ quote, name, role }`.
- `customers.anonymize` also scrubs the person's data from `event_log` payloads and replaces the phone / user id in
  `wa_messages` with the placeholder `anonymized`.
- `/healthz` reports `whatsapp` as the driver state string from `app.services.whatsapp.status().state`.

## 14. Integration decisions (binding; they settle questions raised while the modules were built in parallel)

- **Owner messages belong to `notify` only.** The chat engine never enqueues owner alerts itself; `notify` sends the
  hand-off alert (`chat.handoff`) and the human-mode reminder (`chat.message` while `mode = human`, at most once per
  10 minutes per conversation).
- **One web order = one set of messages.** When an interest of `kind: 'order'` comes from the web form, `notify`
  sends nothing for `interest.created`; the owner alert and the customer confirmation come from `order.created`.
  An order wish noted in a chat (`source_channel` `web_chat` or `whatsapp`) has no order yet, so its
  `interest.created` messages are sent.
- **The same form twice is one request.** An identical form from the same visitor within 10 minutes (a retry after a
  lost answer, a double click, a reloaded confirmation page) gets the first answer again; nothing is stored or
  announced twice.
- **Messages without an automatic reply still reach the inbox.** When `WA_AUTOREPLY` does not allow an answer,
  `whatsapp.handleInbound` calls `chat.handleInbound({ …, meta: { autoReply: false } })`: the message is stored,
  `unread_admin` rises and the events fire, but nothing is answered.
- **Opt-out wins over human mode.** `stop` / `unsubscribe` on WhatsApp is processed before the human-mode check.
- **Conversations follow the customer.** When a WhatsApp number is linked to another customer (tracking-code
  linking), the existing WhatsApp conversation for that number is re-linked to that customer.
- **One person, one customer.** `whatsapp` exposes `phoneVariants(digits) → string[]` (the known spelling variants of
  the same number: Argentina 54/549, Mexico 52/521, Brazil ninth digit) and `customers.getByPhone` /
  `upsertByContact` match on any variant.
- **Exports carry no visitor ids.** `customers.exportData` replaces visitor ids (cookie values) with labels.
- Further services: `customers.linkWhatsapp(id, sender, isShell)`, `customers.recordOptOut(id)`,
  `chat.formSubmitted(visitorId, customerId, interest)`, `notify.forgetCustomer(customerId, scrub)`,
  `backupDatabase({ dataDir, keep, now })` in `src/backup.js`.
- Service additions that exist and may be used: `whatsapp.normalizePhone(raw)`, `whatsapp.phoneVariants(digits)`,
  `whatsapp.retry(id)`, `whatsapp.handleStatus(update)`, `whatsapp.status().usage` (this month's free-form and
  template counts), `whatsapp.handleInbound` inputs `timestamp` and `selfChat`; `customers.normalizePhone(raw)`,
  `upsertByContact({ …, waUserId })`; `chat.aiStatus()` (last AI error, circuit-breaker state),
  `chat.sendAdminMessage(…, { via: 'owner_device' })`; `orders.listEvents(orderId)`, `orders.formatCode(code)`.
- `publicTracking().events` is newest first.
- Order codes shown to people (pages, messages, admin UI, CSV) always go through `formatCode()`.
- `notifications.dailySummaryHour` (integer 0–23 or `null`, default `null` = off) is a known, editable setting.
- Admin app hash routes: `#/overview`, `#/inbox`, `#/inbox/<conversationId>`, `#/leads`, `#/leads/<interestId>`,
  `#/orders`, `#/orders/<orderId>`, `#/customers`, `#/customers/<customerId>`, `#/whatsapp`, `#/kb`, `#/settings`.
  Links inside WhatsApp and e-mail messages use these.
- The admin SSE stream (`GET /admin/api/stream`) relays the bus events `chat.started`, `chat.message`,
  `chat.handoff`, `interest.created`, `order.created`, `order.status`, `wa.inbound`, `wa.status` (ids and short
  previews only); the admin app refreshes the affected view.
- Automated clients that should count as visitors (the smoke script, end-to-end tests) send a normal browser
  `User-Agent`; an empty one, `node`, `curl` and headless markers are classified as bots.
- Tests that assert bus events filter to the event names they care about (other modules emit more).

## 15. Decisions after the independent review (binding; where they differ from earlier sections, these apply)

The review and its findings are in `docs/reviews/` of the AutoForge repository.

**Who a customer is**
- `customers.upsertByContact(contact, { actingCustomerId, trusted })`. `actingCustomerId`: the customer the current
  visitor or conversation is already linked to. `trusted`: the caller proves the address itself (the admin area, or a
  WhatsApp message from that very number). An existing record is extended (an empty phone, e-mail or user id filled,
  consent recorded) only when `trusted` is true or the matched record is the acting customer. Anonymous input that
  matches a record through one address and brings another one becomes a separate customer that holds only the
  addresses nobody else has, with a note for the owner ("Gave the e-mail address of customer #12; possibly the same
  person."). Consent is recorded only for an address the record itself holds.
- `customer_claims (customer_id, claimed_at)` marks a customer whose address was typed by somebody without proof.
  For a marked customer an acting link no longer permits extension, `linkWhatsapp` attaches no new address, and
  `visitors.linkCustomer` links no further browsers. A browser or web chat that belongs to a living customer is never
  moved to another customer by typed details.
- `customer_identities (customer_id, kind name|phone|email|wa_user_id, value, added_at)` remembers every former and
  additional detail of a customer. `anonymize` removes all of them everywhere, also from chats, enquiries, orders and
  notes of other customers where the person is named, and `exportData` lists them.
- `customers.wa_opt_out_at`: set by "stop"; only the person's own word switches updates on again (section 8).
- **Delivery binding.** `interests` and `orders` carry `contact_phone`, `contact_email` and `contact_bound`. A message
  to a customer about a bound enquiry or order goes only to an address that was typed with that very request and
  that the customer record holds. Requests from the form and from chats are bound; orders the team enters are not; the
  owner can release an order in the admin area. Sending the tracking code of a bound order from WhatsApp makes that
  sender the order's contact, under the rules of `linkWhatsapp`.

**Numbers**
- Without `WA_DEFAULT_COUNTRY`, a number typed by a person is accepted only with `+`, `00` or `011` in front; with it,
  national numbers are completed. Numbers that WhatsApp itself reports are complete. The owner's number follows the
  same rule. Internally numbers are passed with `+`; "digits exactly as on file" are accepted only by internal lookups.
- In a chat, digits without `+` or an international prefix count as a phone number only when a number was asked for
  or a phone word stands near; digits after invoice, ticket, case, serial, reference, tracking, account, customer
  number or `#` never count.

**Chat and WhatsApp**
- Automatic replies on WhatsApp: at most 15 per hour and 40 per day per person; the third identical message in a row
  and the third "not sure" answer in a row end them. Then the message is stored, the chat waits for a person and the
  owner is told once. Messages from the owner's own number that are not commands get at most 10 answers per hour.
- Chat and form share one limit for new contact details (5 per 10 minutes per address and per visitor). Over it the
  request is still stored, without consent, and nothing is sent to the address.
- Opt-out also understands "stop contacting me", "remove me from your list", "don't message me again", "no more
  messages"; unclear wording gets "Send STOP to end all updates."
- Outbox: per recipient only the oldest waiting message is sent, so nothing overtakes a message that is being retried
  and the parts of a long text stay in order; a newer status update of the same order replaces an older unsent one
  (`enqueue({ replaces })`). Delivery texts promise a retry only when one is scheduled. The e-mail queue follows the
  same two rules. `whatsapp.outlook(person)` tells whether a message could be delivered now (24-hour window, template,
  connection); the owner command `reply` uses it and reports honestly.

**Access**
- Login: 5 attempts per minute per address; when a user name has 30 failures in the window, each address still gets
  one attempt per minute, so an attack cannot lock out the owner.
- Live connections: at most 30 open visitor streams per address (`429` beyond), 2 000 in all; the admin stream has
  its own allowance of 20.
- A session is created only if the password hash is still the one that was checked.

