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

The template in `template/` is a standalone project: plain ES-module JavaScript for **Node.js ≥ 22.16 (not 23) with zero npm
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
    customers.js          customers: matching, links between records, merging, timeline, export, anonymise
    orders.js             interests (leads), orders, stages, tracking codes
    kb.js                 knowledge base articles + search
    backup.js             database backups
    chat/                 engine.js, rules.js, limits.js (reply limits), ai.js, state.js, routes.js
    whatsapp/             index.js (manager), phone.js, outbox.js, mock.js, cloud.js, callmebot.js, baileys.js, webhook.js
    notify/               index.js (event → messages), recipients.js (who may get a message about a request),
                          alerts.js (alert budgets), confirmations.js (limits), templates.js, digest.js,
                          owner-commands.js
    email/                smtp.js (optional channel)
    pages/                index.js, render.js (layout + escaping), home.js, request-form.js, track.js, privacy.js,
                          seo.js, theme.js
    api/                  public.js, admin.js and one admin-*.js per area
  public/                 css/site.css, js/site.js, js/chat-widget.js, favicon.svg
  admin/                  index.html, admin.css, admin.js, js/ (views and helpers)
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
| `TRUST_PROXY` | `0` | `0` = the connection's address counts. A number N = behind proxies: `X-Forwarded-Proto` is believed and the visitor is the Nth entry from the right of `X-Forwarded-For`, taken as it stands (`1` for one tunnel or reverse proxy; every further proxy in a row, internal ones included, one more; no entry is skipped, because a visitor in the same office has an internal address too and skipping it would lead to an invented one). A header name (`Fly-Client-IP`, `X-Real-IP`, `CF-Connecting-IP`) = the host passes the visitor's address there; it is believed from everybody, so only when nobody can reach the server around that proxy. `X-Forwarded-For` and `Forwarded` are refused as names. The admin settings show the result (`GET /admin/api/connection`). |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | `admin`, *(empty)* | first start with no admin user: creates one; when the password is empty a random one is generated and printed once |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` ★ | *(empty)*, *(empty)*, `auto` | any OpenAI-compatible endpoint (FreeLLMAPI: `http://localhost:3001/v1`); empty = rule-based replies only |
| `WHATSAPP_DRIVER` ★ | `mock` | `mock` \| `cloud` \| `baileys` \| `callmebot` |
| `OWNER_WHATSAPP` ★ | *(empty)* | owner's number for alerts and owner commands |
| `WA_DEFAULT_COUNTRY` ★ | *(empty)* | country calling code (digits) that completes local numbers; empty = numbers without `+`, `00` or `011` are refused (section 15) |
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
| `visitors` | `id` TEXT (random 128-bit, the cookie value is this id), `first_seen`, `last_seen`, `visits`, `landing_path`, `referrer`, `utm` JSON, `ua`, `ip_hash` (salted; for IPv6 of the /64 network, like the rate limits), `ip_wide_hash` (the same for the /48 network that one IPv6 connection can own; for IPv4 the address), `is_bot`, `customer_id` NULL |
| `page_views` | `id` INTEGER, `visitor_id`, `path`, `referrer`, `ts` |
| `customers` | `id` INTEGER, `name`, `phone` (digits with country code) UNIQUE NULL, `wa_user_id` (WhatsApp business-scoped user id) UNIQUE NULL, `email` (lower case) UNIQUE NULL, `wa_opt_in`, `wa_opt_in_at`, `wa_opt_out_at`, `notes`, `source`, `anonymized_at` NULL, `phone_confirmed_at` NULL, `email_confirmed_at` NULL, `phone_origin`, `phone_origin_at` NULL, `email_origin`, `email_origin_at` NULL, `more_links`, `created_at`, `updated_at` |
| `conversations` | `id` INTEGER, `channel` (`web`\|`whatsapp`), `visitor_id` NULL, `customer_id` NULL, `wa_phone` NULL, `wa_user_id` NULL, `status` (`open`\|`pending_human`\|`closed`), `mode` (`ai`\|`human`), `state` JSON, `unread_admin`, `last_message_at`, `last_inbound_at`, `created_at`, `updated_at` |
| `messages` | `id` INTEGER, `conversation_id`, `direction` (`in`\|`out`), `sender` (`visitor`\|`customer`\|`bot`\|`admin`\|`system`), `body`, `meta` JSON, `client_id` NULL (dedupe), `created_at` |
| `interests` | `id` INTEGER, `customer_id`, `visitor_id` NULL, `conversation_id` NULL, `kind` (`inquiry`\|`quote`\|`order`), `offering_key` NULL, `offering_name`, `message`, `quantity` NULL, `status` (`new`\|`contacted`\|`qualified`\|`converted`\|`lost`), `source_channel` (`web_form`\|`web_chat`\|`whatsapp`\|`admin`), `order_id` NULL, `note`, `contact_phone` NULL, `contact_email` NULL, `contact_wa_user_id` NULL, `contact_bound`, `contact_name`, `contact_consent`, `created_at`, `updated_at` |
| `orders` | `id` INTEGER, `code` TEXT UNIQUE, `customer_id`, `interest_id` NULL, `title`, `details`, `amount` NULL, `currency`, `status` (stage key or `cancelled`), `eta` NULL, `contact_phone` NULL, `contact_email` NULL, `contact_wa_user_id` NULL, `contact_bound`, `contact_name`, `contact_consent`, `created_at`, `updated_at` |
| `order_events` | `id` INTEGER, `order_id`, `status`, `note`, `is_public`, `created_by` (`system`\|`admin`\|`owner_whatsapp`), `created_at` |
| `wa_messages` | `id` INTEGER, `direction`, `phone` NULL, `wa_user_id` NULL (at least one of the two), `body`, `kind` (`text`\|`template`), `template` JSON NULL, `purpose` (`owner_alert`\|`customer_update`\|`chat_reply`\|`test`\|`inbound`), `status` (`queued`\|`sending`\|`sent`\|`delivered`\|`read`\|`failed`\|`simulated`\|`received`), `provider_id` NULL UNIQUE, `error` NULL, `attempts`, `next_attempt_at`, `related_type` NULL, `related_id` NULL, `conversation_id` NULL, `created_at`, `updated_at` |
| `customer_identities` | (`customer_id`, `kind` (`name`\|`phone`\|`email`\|`wa_user_id`), `value`), `active`, `added_at`, `given_up_at` NULL, `wa_opt_in_at` NULL, `wa_opt_out_at` NULL — former and additional names and addresses; `active` = 1: a second address of a merged customer, which goes on finding them; `given_up_at`: the owner corrected or removed it; the last two: what this very number agreed to or stopped (section 15) |
| `customer_claims` | `customer_id`, `claimed_at` — somebody without proof typed only addresses that this customer has (section 15) |
| `customer_links` | (`customer_id`, `other_id`) with `customer_id` < `other_id`, `how` (`new`\|`both`\|`owner`), `source`, `times`, `created_at`, `last_at` — two records that are possibly one person, why and since when |
| `kb_articles` | `id` INTEGER, `question`, `answer`, `tags`, `enabled`, `source` (`config`\|`admin`), `created_at`, `updated_at` |
| `settings` | `key` TEXT, `value` JSON, `updated_at` |
| `admin_users` | `id` INTEGER, `username` UNIQUE, `password_hash`, `created_at`, `last_login_at` |
| `admin_sessions` | `token_hash` TEXT, `admin_id`, `csrf_token`, `created_at`, `expires_at`, `ua` |
| `admin_devices` | `token_hash` TEXT, `admin_id`, `created_at`, `last_used_at` — browsers in which this admin signed in before (section 15) |
| `admin_links` | `token_hash` TEXT, `admin_id`, `created_at`, `expires_at`, `used_at` NULL — one-time sign-in links of `npm run set-password` (section 15) |
| `audit_log` | `id` INTEGER, `admin_id` NULL, `action`, `target`, `detail` JSON, `ts` |
| `event_log` | `id` INTEGER, `type`, `payload` JSON, `ts` (feeds digests and the activity feed) |

`phone_confirmed_at` is set when the owner enters the number or the person writes from it on WhatsApp,
`email_confirmed_at` when the owner enters the address. NULL means that only a visitor typed it. `*_origin` is `owner`,
`whatsapp`, `web_form` or `web_chat`; what the owner entered stays `owner`.

`contact_*` in `interests` and `orders` hold the name and the addresses that came with this very request (phone in
digits, e-mail in lower case). While `contact_bound` is 1, messages about it go to these addresses and to no others; 0
means that no addresses were stored with it or that the owner released it. `contact_consent` is 1 when the person agreed
to WhatsApp messages with this request. The rule is in section 15, "Where messages about a request go".

Order tracking codes: 8 characters from an unambiguous alphabet (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`), shown as
`XXXX-XXXX`, generated with `crypto.randomInt`, unique. Input is accepted case-insensitively with or without the dash.

## 4. Services (the contract between modules)

Each is attached as `app.services.<name>`. Methods are synchronous unless marked `async`.

**visitors** — `identify(req, res) → visitor` (reads or sets the `vid` cookie: HttpOnly, SameSite=Lax, 1 year, Secure
when the request is HTTPS), `recordVisit(visitor, { path, referrer, utm }) → { isNew }` (emits `visitor.new` once per
new non-bot visitor), `get(id)`, `list({ limit, offset })`, `linkCustomer(visitorId, customerId)` (does nothing for a
browser that belongs to a living customer, or when the customer is marked in `customer_claims`).

**customers** — `upsertByContact({ name?, phone?, email?, waUserId?, waOptIn?, source }, { actingCustomerId?, trusted?,
createNew? }) → customer | null` (matches by phone, then WhatsApp user id, then e-mail; what it may change is in
section 15; `createNew: false` returns null and stores nothing when a new customer would have been needed),
`matches(contact) → [{ customer, further }]` (who has these addresses, without storing anything), `get(id)`,
`getByPhone(phone)`, `find({ q?, limit?, offset? }) → { items, total }` (also finds typed names and addresses of
enquiries and orders, and former or second addresses), `update(id, patch, { follow?, sender? })` (`waOptIn: true` is "start",
`waStop: true` is "stop"), `followers(id, patch)` and `mergeFollowers(id, into)` (open requests that a correction could
take along), `linked(id, { limit? }) → customers[]` (possibly the same person, each with `link`), `linkCount(id)`,
`merge(id, into, { follow? }) → customer`, `addressesOf(customer) → { addresses, mixed }`, `stopsOf(id)`,
`consentOf({ phone?, userId? }) → 'agreed' | 'stopped' | 'none'` (what this very number said), `unconfirmed(customer) → ('phone' | 'email')[]` (typed by a visitor, never
confirmed), `consentFor(request) → 'agreed' | 'stopped' | 'none'`, `timeline(id) → entries[]` (page views, messages,
interests, orders, order events, WhatsApp messages merged newest first), `exportData(id)`,
`anonymize(id, { together?, keep? })` (removes name, phone, e-mail, notes; keeps order records; `together`: linked
records to delete as well, `keep`: linked records that stay exactly as they are).

**orders** — `stages() → [{ key, label, customerMessage }]`, `createInterest({ customerId, visitorId?, conversationId?,
kind, offeringKey?, message, quantity?, contact?, sourceChannel }) → interest` (emits `interest.created`; the same
customer + offering + kind within 24 h from the same chat updates the existing row; requests from different chats are
never joined), `getInterest(id)`, `listInterests({ status?, q?, limit?, offset? }) → { items, total }`,
`updateInterest(id, patch)`, `createOrder({ customerId, interestId?, title, details?, amount?, eta?, contact?, by }) →
order` (status = first stage, writes the first `order_events` row, marks the interest `converted`, emits
`order.created`; without `contact` it takes over the `contact_*` columns of its interest). `contact` is
`{ name?, phone?, email?, waUserId?, consent? }` and binds the record to exactly these addresses; an empty object binds
it to none. `getOrder(id)`, `getOrderByCode(code)` (these two and `getInterest` add `contact_wa`, the result of
`customers.consentFor`), `listOrders({ status?, q?, limit?, offset? })`, `updateOrder(id, patch)`
(`contactBound: false` releases the order; it cannot be bound again), `addSender(id, { phone?, userId? })` (somebody
sent the code of this order from WhatsApp, section 15),
`setStatus(id, statusKey, { note?, notifyCustomer?, by }) → order` (validates the key, appends an event, emits
`order.status`), `publicTracking(code) → { code, title, status, statusLabel, stageIndex, stages: [{ key, label,
reachedAt }], events: [{ label, note, at }], eta, cancelled } | null` (public-safe fields only).

**kb** — `search(query, limit) → [{ id, question, answer, score }]`, `list()`, `create()`, `update()`, `remove()`,
`syncFromConfig()` (FAQ entries from the config become `source = 'config'` articles; admin articles are untouched).

**chat** — `getOrCreateWebConversation(visitor) → conversation` (stores the greeting as the first bot message),
`getOrCreateWhatsappConversation({ phone?, userId?, name? }) → conversation`, `getConversation(id)`,
`listConversations({ status?, channel?, q?, limit?, offset? })`, `listMessages(conversationId, { afterId?, limit? })`,
`async handleInbound({ conversationId, text, sender, clientId?, meta?, mayStoreContact? }) → { inbound, replies }` (the
engine, §6),
`async sendAdminMessage(conversationId, text, { adminId?, via }) → message` (delivers to the visitor by SSE or to the
customer by WhatsApp; switches the conversation to `human` mode), `addBotMessage(conversationId, text, meta?)`,
`setMode(conversationId, mode)`, `setStatus(conversationId, status)`, `markRead(conversationId)`. The status filter
`pending_human` of `listConversations` finds everybody who waits for a person (`chat/waiting.js`, section 15), and each
item says so in `waiting`.

**whatsapp** — `status() → { driver, state: 'ready'|'connecting'|'disconnected'|'unconfigured'|'error', detail,
canReceive, ownerConfigured }`, `enqueue({ to?, userId?, text, purpose, related?, conversationId?, template?, replaces?
}) → waMessage` (`to` = phone, `userId` = WhatsApp user id; stores `queued`; the outbox worker sends),
`async processOutbox() → { sent, failed }`, `listMessages(filter)`, `async simulateInbound({ from, text, name? })`
(mock driver), `isWindowOpen(phone) → boolean`, `async handleInbound({ from?, userId?, text, name?, providerId?,
fromOwnerDevice?, kind? })` (called by drivers and the webhook), `ownerTextLength()` (characters that reach the owner
in one piece now), `phoneProblem(input)` (what to tell somebody whose number was refused), `async restart()` (re-read
settings and reconnect), driver-specific `pair({ phone })` / `logout()` for Baileys.

**notify** — subscribes to bus events and turns them into WhatsApp (and e-mail) messages (§7);
`async sendTest() → waMessage`, `preview(eventType, payload) → { owner?, customer? }`, `mayExplain()` (whether one more
message of the owner that is no command may be answered), `mergeCustomer(fromId, intoId)`,
`forgetCustomer(id, scrub, { addresses }?)` (`addresses`: e-mail addresses that belonged only to the deleted person; what
waits for them is removed whatever record it names), `isConfirmationWaiting(orderId)` (for the page that shows the code).

**settings** — `get(key, fallback)`, `set(key, value)`, `effective(section) → object` (env over DB over default),
`publicView() → object` (secrets masked).

### Bus events

`visitor.new { visitor }`, `chat.started { conversation, message }` (first inbound message of a conversation),
`chat.message { conversation, message }`, `chat.handoff { conversation, reason, text, number? }`, `chat.waiting { conversation,
message, isNew }` (a message got no answer and none is coming), `interest.created { interest,
customer }`, `interest.contact { interest, customer, changed: { phone, email }, from }` (details typed in the chat took the place of
those of an earlier request), `order.created { order, customer }`, `order.status { order, customer, previous, note, notifyCustomer }`,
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
| `POST /api/interest` | `{ name, phone?, email?, offeringKey?, kind, message?, quantity?, consent, website? }` → `{ ok, interestId, orderCode?, trackUrl?, whatsappLink?, whatsappNote? }` ; requires a phone or an e-mail; `consent` must be true; `website` is a honeypot (non-empty → pretend success, store nothing); `kind: 'order'` also creates the order |
| `GET /api/orders/track?code=` | → `publicTracking` result or 404 `{ error }` |
| `GET /webhooks/whatsapp`, `POST /webhooks/whatsapp` | Meta Cloud API verification and notifications (§8) |

Errors are `{ error: { code, message, fields? } }` with a fitting status (400 validation, 401, 403, 404, 413, 429,
500). Rate limits (per visitor id and per IP, sliding window, in memory): chat messages 20/min, interest form 5/10 min,
tracking lookups 30/min, visit 60/min, admin login 5/min (more on the login in section 15). Rejected forms have a wider
limit of their own, 30/10 min. Bodies are JSON only, ≤ 64 KB (the WhatsApp webhook route alone accepts up to 3 MB and
keeps the raw bytes for signature checks).

### Admin API (`/admin/api/*`; session cookie + `X-CSRF-Token` header on every non-GET)

`POST login`, `POST login-link`, `POST logout`, `POST logout-everywhere`, `GET me`, `GET overview`, `GET stream` (SSE),
`GET conversations`, `GET conversations/:id`, `POST conversations/:id/messages`, `POST conversations/:id/mode`,
`POST conversations/:id/status`, `POST conversations/:id/read`,
`GET interests`, `GET interests/:id`, `PATCH interests/:id`, `POST interests/:id/convert`,
`GET orders`, `POST orders`, `GET orders/:id`, `PATCH orders/:id`, `POST orders/:id/status`,
`GET customers`, `GET customers/:id`, `PATCH customers/:id`, `GET customers/:id/export`,
`POST customers/:id/merge`, `DELETE customers/:id`,
`GET whatsapp/status`, `GET whatsapp/messages`, `POST whatsapp/test`, `POST whatsapp/simulate-inbound`,
`POST whatsapp/retry/:id`, `POST whatsapp/pair`, `POST whatsapp/logout`, `POST whatsapp/reconnect`,
`GET kb`, `POST kb`, `PATCH kb/:id`, `DELETE kb/:id`,
`GET settings`, `PUT settings`, `GET connection`, `POST password`,
`GET export/:entity.csv` (`customers` \| `interests` \| `orders`), `POST backup`.

List endpoints accept `limit` (≤ 100), `offset`, and their filters, and return `{ items, total }`.

- `POST orders` takes `customerId` with `sendTo: { phone, email, whatsappAccount }` (the addresses the owner ticked; an
  empty or missing one was left out, `{}` means nobody; without `sendTo` only `preselected` addresses count, and when
  the record has addresses but none is preselected the answer is `409 choose_addresses`) and `waOptIn` (consent for this
  order), or `customer: { name, phone, email, waOptIn }`. It answers `409` before
  anything is stored: `customer_exists` when typed details belong to a record with further addresses or to several
  records (`error.details.matches`; repeat with `confirmCustomerId`), `contact_changed` when an address in `sendTo` is
  no longer the one on the record (`error.details.customer`).
- `PATCH orders/:id` also accepts `contactBound: false` (release; audit action `order.contact_released`).
  `GET orders/:id` returns `released`: where messages would go after a release, or null when a release changes nothing.
- The `notify` object of orders, enquiries and customers is `{ whatsapp, email, reason, whatsappTo, emailTo,
  emailReason }`. `GET customers/:id` also returns `unconfirmed`, `addresses` (`{ kind, value, origin, at, used,
  preselected }`), `mixed`, `stops` (`{ phone, at }` per number), `linked` (the first 10, each with `link`) and
  `linkCount: { total, unlisted }`.
- `PATCH customers/:id` also accepts `waStop: true`. It answers `409` before anything is stored: `stopped` when
  `waOptIn: true` would end a "stop" (repeat with `clearStop: true`; audit action `customer.stop_cleared`), and
  `requests_elsewhere` when open requests on other records carry a corrected address (`error.details.requests`; repeat
  with `follow: false`, or with the list of every `key` in it; when the list is another one by then, it asks again).
- `POST customers/:id/merge` takes `{ into }`; the record in the address disappears. It asks `requests_elsewhere` in the
  same way. `DELETE customers/:id` accepts `?together=<ids>&keep=<ids>&strip=<ids>`, only for records that are linked to
  this one, `rest=together|keep|strip` for all linked records that are not named (default `strip`), and `total=<n>`, the
  number of linked records the owner was shown (`409 links_changed` when it is another one now).
- `POST login-link` takes `{ token }`, signs in and needs no session; `400 bad_link` for a used, expired or wrong link.

## 6. Chat engine

`handleInbound` runs these stages in order and stops at the first that produces replies:

1. **Store** the inbound message (idempotent on `clientId` / provider id), update `last_inbound_at`; first inbound
   message of a conversation emits `chat.started`.
2. **Human mode and reply limits** — when `mode = human`: no automatic reply. Whoever stays without an answer,
   for this or any other reason, waits for a person: the engine emits `chat.waiting`, and the owner is told at most once
   per 10 minutes per conversation (section 15, "Waiting for a person"). On WhatsApp a person also gets only a limited number
   of automatic replies; how a stop is announced and how it ends is in section 15. Opt-out and opt-in are handled before
   these checks, so both words work in every state of the chat.
3. **Deterministic intents** (`rules.js`, language-light keyword rules, tested):
   - *opt-out* (WhatsApp only: `stop`, `unsubscribe`, and whole sentences that say it, section 15) → clear `wa_opt_in`,
     remember it (`customers.wa_opt_out_at`), confirm once; *opt-in* (`start`, `subscribe`) from somebody who had opted
     out → consent again, confirm. At most 6 such confirmations per chat in 24 hours; the wish itself is always carried
     out. Unclear wording gets "Send STOP to end all updates.", together with the answer of the rules to whatever else
     the message asks;
   - *hand-off* (`human`, `agent`, `person`, `representative`, `talk to someone`, `call me`) → `mode = human`,
     `status = pending_human`, reply `chat.handoffMessage`, emit `chat.handoff`;
   - *order tracking* — a token shaped like a tracking code, or tracking words (`track`, `where is my order`,
     `order status`): with a code → reply with stage and latest public note (unknown code → say so and ask to
     re-check); without → ask for the code (`state.awaiting = 'order_code'`);
   - *contact details* — an e-mail address or a phone number (which digits count: section 15), asked for or not:
     upsert the customer, link visitor and conversation when nobody is linked yet, create the pending interest, confirm.
     A number whose country code had to be added is shown first (`state.awaiting = 'phone_check'`) and used only after
     "yes".
     When details were asked for (`state.awaiting = 'contact'`) and the message has none, ask once more, then drop the
     request politely; when any message had digits that may be a number, the team gets the request instead (section 15).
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
   price for, interested in, book) with or without a named offering: if this browser gave an address, in this
   chat or with an earlier request (section 15) → create the interest (emits `interest.created`); else remember it in `state.pendingInterest`, set
   `state.awaiting = 'contact'` and append a short request for name and WhatsApp number or e-mail including the
   consent text.

Replies are stored as `bot` messages, pushed over SSE (web) or queued on WhatsApp (channel `whatsapp`), and a
`typing` event brackets the AI call. The engine never throws to the caller for model or delivery problems.

## 7. Notifications

`notify` listens to bus events and enqueues messages according to `notifications` in the config (overridable in
admin settings):

| Event | Owner (WhatsApp → `OWNER_WHATSAPP`) | Customer (WhatsApp needs a number and consent) |
|---|---|---|
| `visitor.new` | `instant`: one alert per visitor, at most 1/min and 30/day (overflow joins the digest); `digest`: hourly summary (visitors, chats, interests, orders) only when non-zero; `off`. A summary is also sent when confirmations were held back, whatever this is set to | — |
| `chat.started` | visitor's first message + admin link | — |
| `chat.waiting` | "waiting for you": the message that got no answer + admin link | — |
| `chat.handoff` | "wants a person" with the last message, why the assistant stopped, or that contact details were not stored + admin link | — |
| `interest.created` | name, `Requested by` when another name was typed, contact, offering, message, admin link | confirmation (`interestConfirmation`) |
| `order.created` | code, title, customer, `Requested by` when another name was typed, admin link | confirmation with tracking link |
| `order.status` | — | the stage's `customerMessage` + note + tracking link (`orderUpdates`, and `notifyCustomer` not false) |

**Who gets it** — a message to a customer about an enquiry or order goes to the addresses that came with that very
request (`notify/recipients.js`; section 15, "Where messages about a request go").

**One source** (`notify/networks.js`) — limits count per source first and only then in total, so that nobody can use up what
everybody needs. A source is an internet connection or, on WhatsApp, the number that wrote. For IPv6 the /48 counts
(`visitors.ip_wide_hash`), which one ordinary customer of many providers has for themselves; the count of a /64 in it can
never be higher. Records of the team, and those of unknown origin, are a source of their own each. *Who pays:* people who share
one address (an office, some mobile networks), and all visitors of a site behind a proxy without `TRUST_PROXY`.

**Alert budget** (`notify/alerts.js`) — one rule: an event gets an alert of its own while its source and the site have
room; otherwise it is listed in the next bundle, one entry per source in turn. Events are orders, enquiries (from the form
or a chat) and chats that wait for a person.

- *What everybody gets.* The first 12 events of a source in 24 hours are named within 10 minutes (plus the 30 seconds
  between two checks), alone or in a bundle, whatever other sources do, also after a restart and while the owner's
  24-hour window is closed. The bound of this promise is the size of one bundle: about 60 sources with something new in the
  same 10 minutes in the short form (950 characters), about 300 in the long one. With more, those that came first are named first.
- *What one source can cause at most in 24 hours:* 12 single alerts and 48 bundles, together **60 messages**: a bundle for each
  of its first 12 events and 12 reminders, and one an hour. A bundle that holds nothing but events
  beyond the first 12 of their sources comes once an hour. Of those events 12 per source wait to be listed; what does not
  fit is counted ("And 388 more from the same connection") and not carried on. Reminders about chats in which the team
  wrote within 24 hours have a share of their own per source: the first 12 in 24 hours are on time, the others come once an hour.
- *What all together can cause at most in 24 hours:* 12 single alerts in any 10 minutes and 200 a day, and one bundle in
  10 minutes: 200 + 144 = **344 messages**. Alerts about each new visitor (30, only when switched on), summaries (24, and the
  daily one) and answers to commands come on top.
- *News about chats that the assistant answers* may use half of each number of single alerts. Beyond it they are only
  counted, in the next bundle and in the hourly summary. *Why:* opening a chat costs a stranger nothing.
- *In a bundle* each turn begins with customers whose earlier order is more than a day old and with chats on WhatsApp.
  Every entry has its own link when all fit; otherwise orders are listed by code, enquiries and chats by number, with one link
  per kind. What does not fit follows in the next bundle. An entry leaves the list when it was named, or when the team has
  taken care of it (the enquiry is no longer *new*, the chat no longer waits), never because the customer wrote again.
- An alert that no channel accepted is tried again with the bundles.

A bundle is written for the length that arrives in one piece now (`whatsapp.ownerTextLength()`: 950 characters when a
template would be used or the 24-hour window closes within 2 hours), at most 3 500. The state holds times and record numbers
only and survives a restart; the job `notify.bundles` (every 30 seconds) sends what is due. *Who pays:* during a flood the owner
reads of further events up to 10 minutes late, and of the 13th and later ones of one connection up to an hour late or
only as a number; all of them are in the admin area at once.

**Limits for confirmations** (`notify/confirmations.js`) — anybody can type somebody else's address, and the
confirmation goes there. Confirmations of new enquiries and orders together: 5 per hour and 10 per 24 hours per
source, 5 per 24 hours per phone number or e-mail address, of which one source can cause 3. For the whole site: 20 per hour
and 100 per 24 hours for enquiries.

- *What everybody gets:* the first 3 orders of a source in 24 hours are confirmed at once, whatever other sources do and
  however many enquiries came from the same one, until 100 different sources had an order confirmed that day.
- *What can be caused at most in 24 hours:* 13 confirmations by one source (10, or 10 enquiries and then 3 orders), 100
  for enquiries and 400 for orders by all together (3 for each of 100 sources, and 100 beyond the first 3 of their source).

Status updates and records the team entered or converted are not limited. Held back means:

- an *enquiry*: no confirmation is sent, also not later; the next summary says how many;
- an *order*: the confirmation waits and is sent as soon as there is room, checked every 30 seconds, one per source in
  turn and customers with earlier orders first. The page that shows the order code says "Keep this code; the confirmation
  message may arrive later" (`notify.isConfirmationWaiting`). The next summary names the orders that wait. It is no longer
  sent, and no longer named, when a status update went out in the meantime. After 3 days without room it is given up, and
  the summary names the order, so that the owner can write to the customer.

*Who pays:* people behind one shared address from the fourth order on, and somebody whose address strangers on two
connections typed five times that day: their confirmation waits. State: `internal.notify.confirmations`, record numbers and
times only.

**Names in messages** — a message about a bound enquiry or order greets with the name typed with it (`contact_name`),
never with `customers.name`: whoever only typed the address must not learn a name from it. A typed name that contains a
link, something like a domain or an e-mail address, or five or more digits is not repeated in any message to a customer.

Templates live in `notify/templates.js`, are plain text, ≤ 1 000 characters, and render placeholders with missing
values as empty strings. E-mail (when SMTP is configured) mirrors owner alerts to `OWNER_EMAIL` and customer
confirmations/updates to customers. A waiting e-mail is tried 3 times and dropped after 24 hours; e-mails to one address
keep their order. E-mails about a bound request keep the address they were written for.

**Owner commands** — inbound WhatsApp messages from `OWNER_WHATSAPP` are commands, never customer chat:
`help`; `orders` (open orders); `leads` (new interests); `status <code> <stage key | label prefix | number> [note]`;
`reply <conversation id> <text>`; `ai on|off <conversation id>`. Unknown input → the help text. Every command
answers with a short confirmation or a precise error. Messages that are no commands, pictures included, get at most 10
answers per hour and 40 per 24 hours: the owner's phone may have an away message of its own.

## 8. WhatsApp

`whatsapp/index.js` owns the outbox and selects one driver. Drivers implement
`{ name, async start(handlers), async stop(), status(), async send({ to, text, template? }) → { providerId } }` and
call `handlers.onInbound({ from, text, name?, providerId?, fromOwnerDevice? })` / `handlers.onStatus({ providerId,
status, error? })`.

- **Outbox** — `enqueue` validates and normalises the number, stores the row, and the worker (every 5 s and right
  after enqueue) sends due rows. Failures retry with back-off (30 s, 2 min, 10 min, 1 h; 5 attempts) unless the
  error is permanent (invalid number, not on WhatsApp, template missing, outside the 24-hour window without a
  template, authentication). Messages to customers are only sent with consent: `wa_opt_in = 1` on the record that holds
  the number, or consent given with the enquiry or order the message is about (`contact_wa = 'agreed'`) when the address
  is the one of that request. Replies inside a conversation the customer started need none. At most 1 message per second
  leaves the process, and at most one every 6 seconds to the same recipient after a burst of 5.
- **Order in the outbox** — only messages that belong together wait for each other: replies in one conversation, updates
  about one order, parts of one text. Everything else passes a message that is waiting for another attempt. A newer
  status update replaces an unsent one and takes over its public notes; when they do not fit into one message, both are
  sent in order (`enqueue({ replaces })`).
- **No connection** — the whole queue pauses for 60 seconds per try, no attempts are counted, and messages are given up
  after 24 hours.
- **Long texts** are split at the length the driver can deliver now (`maxTextLengthFor`), also when a template with its
  1 000 characters has to be used; each part is a billed message.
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
  phone and the WhatsApp conversation; a message containing an order tracking code brings the updates of this order to
  the sender when it came without a number, and links the order's customer to this phone and sets opt-in when the rules
  of section 15 allow it, **unless that person asked to stop before** (then the number is linked and the question
  answered, but updates stay off until `start` from this number, or the admin switches them on again); then, depending on `WA_AUTOREPLY` (`customers_only` = only numbers already known as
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
  (+ `Secure` on HTTPS), 12-hour expiry, CSRF token header on every state-changing request, login throttling
  that knows the browsers an admin used before (section 15), sign-out everywhere, audit log of admin actions.
- Every response: `Content-Security-Policy` (`default-src 'self'`; no inline scripts), `X-Content-Type-Options`,
  `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy`; HSTS when served over HTTPS.
- Input validation on every endpoint, bound SQL parameters only, HTML escaping everywhere, static files confined to
  their directory, request bodies capped, per-IP and per-visitor rate limits, honeypot on the public form.
- IP addresses are stored only as salted hashes. WhatsApp messages to customers require consent. The privacy page
  states what is stored. Admins can export, merge or anonymise a customer.
- A customer record may have been created by a stranger with somebody else's address. Being on the record is therefore
  never enough to receive messages about a request from the public (section 15).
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
- Admin app: single page with hash routes — Overview, Inbox (live), Leads, Orders (stage stepper, status update with
  customer notification toggle, where updates go), Customers (timeline, possibly the same person), WhatsApp (status,
  simulator in mock mode, outbox), Knowledge base, Settings. Works on a phone.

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
- `src/auth.js` already registers `POST /admin/api/login`, `POST /admin/api/login-link`, `POST /admin/api/logout`,
  `POST /admin/api/logout-everywhere`, `GET /admin/api/me` and `POST /admin/api/password`; `api/admin.js` must not
  register them again (duplicate routes throw at start-up).
- `pages/index.js` mounts the static files (`/assets/*` from `public/`, `/admin/*` from `admin/`) and sets the HTML
  error page; nothing else serves them.
- Tables are STRICT (wrong value types are errors; `orders.eta` is epoch milliseconds). Customers, conversations and
  orders that have dependants cannot be deleted — anonymise instead.
- Order codes are stored WITHOUT the dash (`ABCD2345`), always shown WITH it (`ABCD-2345`), and accepted in either
  form, any letter case.
- Testimonials are `{ quote, name, role }`.
- `customers.anonymize` also scrubs the person's data from `event_log` payloads and replaces the phone / user id in
  `wa_messages` with the placeholder `anonymized`. It clears the `contact_*` addresses and the typed name of the
  person's enquiries and orders, and removes the person's addresses from requests of other customers; `contact_bound`
  stays.
- `/healthz` reports `whatsapp` as the driver state string from `app.services.whatsapp.status().state`.

## 14. Integration decisions (binding; they settle questions raised while the modules were built in parallel)

- **Owner messages belong to `notify` only.** The chat engine never enqueues owner alerts itself; `notify` sends the
  hand-off alert (`chat.handoff`) and the reminder about a message nobody answers (`chat.waiting`, at most once per
  10 minutes per conversation).
- **One web order = one set of messages.** When an interest of `kind: 'order'` comes from the web form, `notify`
  sends nothing for `interest.created`; the owner alert and the customer confirmation come from `order.created`.
  An order wish noted in a chat (`source_channel` `web_chat` or `whatsapp`) has no order yet, so its
  `interest.created` messages are sent.
- **The same form twice is one request.** An identical form, including the typed name, phone number and e-mail address,
  from the same visitor within 10 minutes (a retry after a lost answer, a double click, a reloaded confirmation page)
  gets the first answer again; nothing is stored or announced twice. With another name or address it is a request of
  its own, because at a shared computer it may be another person. Somebody who sends an order again to add a forgotten
  phone number therefore creates a second order.
- **Messages without an automatic reply still reach the inbox.** When `WA_AUTOREPLY` does not allow an answer,
  `whatsapp.handleInbound` calls `chat.handleInbound({ …, meta: { autoReply: false } })`: the message is stored,
  `unread_admin` rises and the events fire, and the chat waits for a person (section 15). `answered: true` says that the
  caller answers itself ("I can only read text messages").
- **Opt-out and opt-in win over human mode.** `stop` / `unsubscribe` and `start` on WhatsApp are processed before the
  human-mode check and the reply limits.
- **Conversations follow the customer.** When a WhatsApp number is linked to another customer (tracking-code
  linking), the existing WhatsApp conversation for that number is re-linked to that customer.
- **One person, one customer.** `whatsapp` exposes `phoneVariants(digits) → string[]` (the known spelling variants of
  the same number: Argentina 54/549, Mexico 52/521, Brazil ninth digit) and `customers.getByPhone` /
  `upsertByContact` match on any variant.
- **Exports carry no visitor ids.** `customers.exportData` replaces visitor ids (cookie values) with labels.
- Further services: `customers.linkWhatsapp(id, sender, isShell)`, `customers.recordOptOut(id, sender?)`,
  `chat.formSubmitted(visitorId, customerId, interest)`,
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

The review, its findings and the check of the fixes are in `docs/reviews/` of the AutoForge repository. Every rule below
says why it exists and who pays for it. Whoever changes one should know both.

**The starting point.** Nothing in a form or a web chat proves who sent it. Anybody can type anybody's address, before
or after the real person does. A WhatsApp message proves the number it comes from, and nothing else that its text
mentions. What the owner enters counts as proved.

**Who a customer is**
- `customers.upsertByContact(contact, { actingCustomerId, trusted, createNew })`. `actingCustomerId`: the customer the
  current visitor or conversation is already linked to. `trusted`: the caller proves the address itself (the admin
  area, or a WhatsApp message from that very number). An existing record is extended (an empty name, phone, e-mail or
  user id filled) only when `trusted` is true or the matched record is the acting customer. Anonymous input that
  matches a record through one address and brings another one becomes a separate customer that holds only the addresses
  nobody else has. Stored details are never replaced by what a visitor types. *Why:* otherwise a stranger who knows an
  address could add an own number to somebody's record, or learn the name on it. *Who pays:* an honest customer who
  adds a second address on another device has two records, until the owner merges them.
- **Possibly the same person.** Two records whose addresses were typed together get a row in `customer_links`; a
  separate customer made for this reason also gets a note, and so does the record it matched ("Gave the e-mail address
  of customer #12; possibly the same person."). At most 5 such automatic lines are written per record. The link says why
  it arose (`new`: a record was made because a known address came with a new one; `both`: addresses of two existing
  records came together) and when; `times` grows at most once a day per pair. A record has at most 20 `both` links; after
  that only `customers.more_links` grows. `new` links have no limit of their own, because each needs a new record: 5 per
  10 minutes per address. The page shows 10 linked records and the total: the same name first, then those with orders or
  a proved address. Every check uses all links. *Why:* the owner can judge it, the site cannot, and a stranger must not
  be able to push the real second record out of the list. *Who pays:* the owner, who has to look, and who finds a pair
  beyond the 20 only by searching for the address.
- **Merging** (`customers.merge(id, into)`) is for the owner only and cannot be undone. Visitors, chats, enquiries,
  orders, former details, marks and links move to `into`, and record `id` disappears. The kept record wins where both
  have a value; the second phone, e-mail or user id is remembered as `active` and goes on finding the customer. The
  merge copies neither a "stop" nor a consent from one number to another: whichever record is kept, each number has the
  word it had before, and a WhatsApp account stays with its number (`customer_identities` for the second one). Records whose data
  was deleted cannot be merged. *Who pays:* a person merged by mistake, and a person with two numbers, who has to say
  "stop" from each (from an account without a visible number it counts for all of them). The dialog therefore shows both records and marks what was never confirmed.
- `customer_claims (customer_id, claimed_at)` marks a customer when somebody without proof typed only addresses that
  are on file already, so that the request was stored with that customer. For a marked customer an acting link no
  longer permits extension, `linkWhatsapp` attaches no new address to a record without a number, and
  `visitors.linkCustomer` links no further browsers. A browser or web chat that belongs to a living customer is never
  moved to another customer by typed details. *Why:* the stranger's browser, or a tracking code in the stranger's
  hands, would otherwise count as proof afterwards. *Who pays:* a returning customer in a new browser, whose browser is
  not linked and whose number is not added.
- `phone_confirmed_at`, `email_confirmed_at`: an address without this time, and for a phone without any WhatsApp message
  from it, is shown as "typed in the website form on …, never confirmed". It is only a mark, because nearly all honest
  web customers have it. A WhatsApp message proves that the number belongs to its sender, and nothing about the e-mail
  address on the same record (`addressesOf`, `mixed`).
- `customer_identities` remembers every former and additional detail of a
  customer. `exportData` lists them.
- **Deleting.** `anonymize` removes all details of the person from the person's own records, chats and messages. In
  records of other customers a phone number, e-mail address or user id of the person is removed unless it belongs to
  somebody else by now. A name is removed there only where the same text or chat (in notes: the same line) also
  contains an address of the person, and only in exactly this spelling; order titles, order notes and outgoing messages
  lose an address, never a name. *Why:* a name is free text from a form, and somebody called "Thank you" must not blank
  these words everywhere. *Who pays:* the deleted person, whose bare name can stay in a text of somebody else.
- **Linked records when deleting.** For each linked record the owner chooses in the admin area: delete it as well
  (`together`), take this person's addresses out of it (`strip`), or keep it exactly as it is (`keep`). Beyond the 10 that
  are shown, one choice counts for all others (`rest`); they are deleted one at a time, so the site goes on answering.
  E-mails that wait for an address which belonged only to the deleted person are dropped, whichever record they name.
  `exportData` names linked records by number only (`possiblySamePerson`), because the person gets this file and the
  other record may belong to somebody else. *Why:* the linked record may be a duplicate of the person, or the real
  owner of the address on a record that a stranger made. *Who pays:* a customer whose address is taken out of their
  record by a wrong choice gets no more updates there; and a deleted person, whose "stop" is deleted with the number.

**Where messages about a request go**
- A message about a bound enquiry or order goes to every address that came with that very request, whichever record
  holds it, and to no other (`notify/recipients.js`). This covers confirmations and every status update, whoever
  triggers it.
  - The form passes the name and the addresses typed in it, with consent when a phone number was typed.
  - A web chat passes the addresses typed in that chat; when none was typed there, those of the newest earlier enquiry
    or order of the same browser (form or chat, with the name and the consent given there). The first details typed in a
    chat are the visitor's own claim and take the place of what came with the form, because at a shared computer another
    person may be writing now. Later ones count when they are on the record of the chat's customer; others may be a
    colleague's and are only noted for the team. With no address at all the assistant promises nothing: it asks how the
    team can reach the visitor, also when the browser is linked to a customer whose record has addresses.
  - A request that was stored with addresses of an earlier one gets the first details typed in the chat after it (and a
    number confirmed there) as its own, while it is open and at most one hour old: name, phone, e-mail and consent are
    replaced, the confirmation goes to the new address, and the note of the request names the former name and addresses. An
    older one keeps its addresses and only gets a note with the new details, because it may be the first person's own wish.
    No other way exchanges an address: the same wish with another address becomes a request of its own. A number typed
    without having been asked for has no consent yet, so the assistant asks "May we write to +44 … on WhatsApp?" with the
    consent text. *Who pays:* the person who used the browser before, who gets the first confirmation of a second person's
    wish, everything about it when that person types no details, and nothing more about an own wish when somebody else types
    details within the hour (the note tells the owner); who types details for an own wish later than that, and gets the
    messages at the old address until the owner acts on the note; and who types a new number and does not answer the
    question: no WhatsApp message goes there, but the owner sees the number.
  - A chat on WhatsApp passes the number and user id the person writes from, not an e-mail address in the text.
  - An order made from an enquiry takes over its addresses.
  - An order the team enters is bound to the addresses typed or shown in the dialog.

  *Why:* a record that a stranger prepared would otherwise receive the real customer's orders. *Who pays:* a regular
  customer who types only the e-mail address gets no WhatsApp updates for this order, unless they send its tracking
  code or the owner releases the order.
- **"Stop" wins until the number itself says "start" or the owner decides.** Consent and "stop" belong to the number that said it, not to
  a record, also when it is a former number or the second one of a merged customer (`consentOf`). What somebody types into
  a form or a web chat is consent for that one request (`contact_consent`); it changes neither the consent nor the "stop"
  of any record. Delivery looks at the "stop" of the number first: such a number gets nothing by WhatsApp, also no
  confirmation; e-mail goes out as always. `start` from the number, or "Switch on again" in the admin area (a click of
  its own, kept in the audit log), ends the "stop" and is consent for the open requests of this customer that carry the
  number. "Stop" and "start" from a number change that number only (`recordOptOut(id, sender)`, `update(id, { waOptIn: true },
  { sender })`), also for a merged customer. The owner's two clicks, a "stop" in the website chat, which has no number, and
  both words from a WhatsApp account whose number is not shown (only a user id) count for all current numbers of the
  customer: nobody can tell which of them such an account belongs to, and "will not send you any more updates" has to be
  true. *Who pays:* a merged customer with such an account who wants to stop one number only, or who had stopped another
  number before: "start" from the account switches that one on as well.
  Wherever the site promises to write on WhatsApp it adds one sentence, the same for everybody: "If you once asked us to
  stop writing on WhatsApp, send START to our WhatsApp number." *Why:* anybody can type anybody's number. A stranger
  gets no message to a number that stopped, however many forms they send. *Who pays:* somebody who said "stop", orders
  again and gives only the number: they hear nothing on WhatsApp until they send START. And the owner, who asks for
  consent again when entering an order for a customer who so far agreed in the form only.
- **Questions to the owner.** When typed details belong to a record that names further addresses, or to several
  records, the admin area asks before anything is stored. For a customer from the list it shows every address with a box
  of its own and where it came from. Only addresses that the owner entered, or used for an earlier order of this customer,
  are ticked already; when one address is proved and the other was only typed, it warns that these may be two people. It
  asks again when nothing is ticked, and when the record has changed meanwhile. *Why:* a stranger may have prepared the
  record, and a number proved by WhatsApp is proved to be somebody's, not this customer's. *Who pays:* the owner, with
  one or two clicks for the first order entered for a customer from the website.
- **A request follows the correction of the address it carries, whichever record it is on.** The requests of the customer
  whose address the owner corrects or removes follow at once. Open requests on other records follow when the owner says yes
  to a question that lists them; nothing is saved before the answer, and the yes counts only for the requests listed. A merge asks the same about addresses that the
  remaining record gave up earlier, for requests made before that. *Why:* the old address is wrong, or belongs to somebody
  else by now, and a returning customer often has a second record. *Who pays:* the owner, with one question; somebody
  whose own order carries that address, when the owner says yes without looking at the list.
- **Release.** The owner can release an order. From then on the customer's record counts first, and the addresses that
  came with the order fill what the record lacks, so a release never takes a way away. It cannot be taken back, because
  the site cannot know whom the owner has told what.
- **Tracking code sent on WhatsApp.** An order that came without a phone number and without a WhatsApp user id gets the
  sender as its contact (`orders.addSender`), also when `linkWhatsapp` does not touch the customer's record. Whoever
  knows the code sees the same on the tracking page. No other order changes, and an earlier "stop" is not overridden.
- `customers.wa_opt_out_at`: set by "stop", or when the owner takes the consent away or records a "stop" (section 8).

**Numbers**
- Without `WA_DEFAULT_COUNTRY`, a number typed by a person is accepted only with `+`, `00` or `011` in front; with it,
  national numbers are completed. Numbers that WhatsApp itself reports are complete. The owner's number follows the
  same rule. Internally numbers are passed with `+`; "digits exactly as on file" are accepted only by internal lookups.
  *Why:* a wrong guess sends somebody's order to a stranger. *Who pays:* people who dial as they do at home on a site
  whose owner left the setting empty; they are asked for the country code.
- A national number is completed only when its length exists in the default country (`NATIONAL_LENGTHS` in
  `whatsapp/phone.js`; 7 to 11 digits for countries that are not in the list). With country 1 a leading zero is refused:
  no number there begins with one, so it is foreign. Digits that can be both a whole number and one without its country code are
  refused. An 8 that is dialled before a national number is dropped: with country 7 the first of 11 digits, with 370 the
  first of 9, with 375 and 380 the one before the zero.
- A number that begins with a calling code nobody has is refused (`CALLING_CODES`, one list), also after `+` or `00`.
- After a country code one trunk zero is dropped (`+44 07911 …`), except where the zero belongs to the number (Italy,
  San Marino, Ivory Coast, Burkina Faso, Benin, Gabon, Republic of the Congo, Tajikistan). A length that cannot exist in a
  listed country is refused, also with `+` or `011` in front. *Who pays:* nobody whose number exists; a number of a
  foreign country whose length fits the default country is still completed wrongly in the form, which nothing can notice.
  Numbers that WhatsApp reports are never checked this way.
- A refused number gets the reason: `tel:` in front and an extension behind it are named (`phoneProblem`), in the form
  and in the admin area.
- In a chat, digits are a phone number only when they are certainly meant as one: they begin with `+` or `00`, stand
  directly after a phone word ("my number is", "call me on", "phone:", "WhatsApp:", "reach me at") or before "is my number",
  or are a whole message with a name or an e-mail address around them after we offered to leave a number. Everything else never
  is: sizes, times, prices, dates, postcodes, and numbers after words for documents and things (invoice, ticket, order …).
  In the answer to our own question for a number every row of digits that can be a number is shown with the question below,
  whatever words stand around it, except dates, times, digits with a unit and numbers after such words. What else the
  message asks is answered first.
  A number without a country code is completed as above and shown first: "Is +44 20 7946 0958 your number?" Only "yes"
  stores it, with the consent text in the question. A yes (`chat/agreement.js`) begins with an affirmative word ("yes",
  "ok", "sure", "that is my number" …), and after it comes nothing, a name, an e-mail address, thanks, a phrase such as "that's
  right" or "call me there", or a separate question or wish. Any digit, except the very number that was shown, and any word that
  corrects, puts off or takes back ("digit", "typo", "wrong", "wait", "but", "not", "cancel" …) make it no yes. Then the message
  counts as what it says: another number is shown and asked about; after "the last digit is 7" the assistant asks for the
  whole number; after "wait" or "I will send you my mobile" the question stays open and is not counted; "forget it", "cancel" and
  "stop" end the matter, and nothing is stored. Everything else gets its answer, and the question comes back with it, also after
  a second wish or a question about an order, twice at most. Then nothing is lost: the chat waits for a person, and the alert has
  the request and the number as it was typed, "not confirmed". Nothing is sent to such a number, and no lead is made of it; a
  later plain "yes" still counts.
  A number that cannot be used (without a default country code every national one) is not dropped either. The first such
  digits stay in the chat state (`typedNumber`), "I can't use that number" counts as one of the two questions for contact
  details, and after the second one without a usable answer the team gets the request with the digits as typed, whatever the last
  answer says; "let's leave it there" is only for chats without any digits. The first number that cannot be used always gets the
  reason. A usable number is confirmed as usual, before and after that, and "no thanks" or "forget it" ends the matter. *Why:* a wrong guess writes to a stranger. *Who pays:* somebody who writes "a table
  please, Ann, 07911 123456" is asked for the number once more; who mentions sizes instead of a number may be asked whether
  they are one; who says yes in unusual words is asked once more; and who leaves without any answer leaves no lead (the text is
  in the chat).

**Chat and WhatsApp**
- **Waiting for a person** (`chat/waiting.js`). A chat waits when the last message of the customer got no answer and none is
  coming, whatever the reason (automatic replies are off for this person, a limit stopped the assistant, a picture for the second
  time, the team has taken over), or when somebody of the team was promised. One function decides it for the alerts, the
  bundles, the reminders, the inbox filter "Waiting for you" and the list on the overview page. Every such chat is
  announced like a request for a person, and each further message reminds the owner at most once per 10 minutes. A message
  within 30 seconds after an alert about the chat is told when they are over, with the newest text. The waiting ends when
  the team answers, hands the chat back or closes it. Opening it is enough only where the last message of the customer has an
  answer and the assistant is switched on: whoever nobody answered goes on waiting. What the customer writes never ends it. After a crash, messages without an answer are found at the next start.
  Somebody who only sends "stop" waits for nobody. *Why:* nobody who writes may fall between the assistant and the owner. *Who
  pays:* the owner, who is told about every unknown person who writes on WhatsApp, also friends on a private number;
  an answer on the phone (Baileys) ends the reminders.
- **Reply limits.** Automatic replies on WhatsApp: at most 15 per hour and 40 per 24 hours per person. The third
  identical message in a row within 30 minutes and the third "not sure" answer in a row end them as well. The person
  reads `chat.handoffMessage` once (on top of the limit), the chat waits for a person and the owner is told.
  - A stop always ends by itself, as soon as the limits have room: after identical messages when a different text comes, at
    the latest after 6 hours; after the hourly limit when a different text comes, at the latest after 1 hour; after the
    daily limit and after "not sure" once 24 hours have passed without a sign of a program (the same text three times
    within 30 minutes). "Thanks", "ok" and "bye" are no different text.
  - The chat goes on waiting for a person when the assistant is back, until somebody of the team has answered it, or opened
    it after the assistant answered.
  - While the assistant is stopped, a text that came within the last 6 hours already is no news. Any other message alerts
    the owner at most once per 10 minutes per chat; a request for a person and a wish to buy each have such an alert of
    their own. Later the same words are a new message.
  - A chat that somebody of the team took over (an answer, `ai off`) never goes back to the assistant by itself.

  *Why:* every reply counts as a service message, and the other side may be a program. *Who pays:* a customer who sends
  many short messages waits for the team.
- **Opt-out** also understands sentences such as "stop contacting me", "remove me from your list", "don't message me
  again", "no more messages", with emoji and politeness around them. A question is never an opt-out unless it is a
  request ("can you stop messaging me?"). Calls are not messages. When the message also asks for something else, or
  mentions WhatsApp or texts in another sentence, the answer is "Send STOP to end all updates." After "opt out of" and
  "unsubscribe from" only words for messages, updates, the list, a newsletter, marketing, WhatsApp, the business's name,
  "this", "these", "everything" and "all" end the updates; the end of anything else (a warranty, an insurance, a waiting list)
  goes to the team, with the hint about STOP. So does a wish to stop that names a new number. *Why:* the updates of
  somebody who waits for an order must not end by mistake. *Who pays:* somebody who means it but words it with a second
  wish has to send STOP.
- **Too many contact details.** Chat and form share one limit for new contact details (5 per 10 minutes per address and
  per visitor). Over it the form answers `429`. The chat then creates no customer: when the chat already belongs to a
  customer, the wish is stored and the details are a note on it; when all typed addresses are on file, the wish is
  stored without consent and without a confirmation; otherwise the chat waits for the team (`pending_human`, hand-off
  reason `contact_limit`) while the assistant goes on answering. One conversation creates at most 3 customer records;
  after that new details become a note, or make the chat wait, in the same way. *Who pays:* honest visitors of one
  shared connection beyond the limit; their chat is announced to the owner.
- `whatsapp.outlook(person)` tells whether a message could be delivered now (24-hour window, template, connection); the
  owner command `reply` uses it and reports honestly. Delivery texts promise a retry only when one is scheduled.

**Access**
- **Login.** A browser in which this admin signed in before has the cookie `admin_device` (HttpOnly, 180 days from the
  last sign-in, at most 10 browsers per admin; it opens nothing by itself). Such a browser has one limit, 10 wrong
  passwords a minute, whatever comes from its address or from others. Browsers that are not known: 5 attempts a minute per
  address and 30 failures a minute per user name; above that all of them together get 10 more. At most 4 password checks
  run at once, one place is kept for known browsers; whoever finds no place gets `429` at once, and that attempt is not
  counted.
  - *An attacker gets at most* 40 guesses a minute, 57,600 a day, however many addresses take part, and 10 a minute more
    with a copied cookie.
  - *The owner always has a way in:* a known browser, or the link that `npm run set-password` prints. The link works once
    within 15 minutes, is stored as a hash, needs no budget and makes the browser known. A newer link, a password change
    and "Sign out everywhere" end it. The command stops when `DATA_DIR` holds no site (`--new-site` makes one) and names
    the folder it changed. A used, expired or wrong link counts like a wrong password of an unknown browser.
  - The refusal says which limit was met (`login_unknown`, `login_address`, `login_device`) and names the way out.

  *Why:* a limit per address alone lets many addresses guess without end, and a limit per user name alone lets anybody lock
  the owner out. *Who pays:* an owner in a new browser during an attack, who may be refused for as long as it lasts and
  needs a known browser or the computer that runs the site.
- "Sign out everywhere" (`POST /admin/api/logout-everywhere`) and a password change end sessions (all, or all others) and
  make all browsers unknown except the one that asks. `npm run set-password` makes all unknown; its link makes one known.
- Live connections: at most 30 open visitor streams per address (`429` beyond), 2 000 in all; the admin stream has
  its own allowance of 20.
- A session is created only if the password hash is still the one that was checked.
