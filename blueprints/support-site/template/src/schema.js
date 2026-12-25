// @ts-check
/**
 * Database schema (SPEC §3) as numbered migrations.
 *
 * Conventions: timestamps are epoch milliseconds, JSON columns are checked with json_valid, booleans are 0/1.
 * Tables are STRICT, so a value of the wrong type is an error instead of being stored silently.
 *
 * Deleting never loses business history: customers, conversations and orders that still have dependants cannot be
 * deleted (anonymise the customer instead), and optional links become NULL. Only page views, login sessions and the
 * notes about a customer's identity (`customer_identities`, `customer_claims`, `customer_links`) disappear together
 * with their owner.
 *
 * Table owners: visitors → visitors, page_views · customers → customers, customer_identities, customer_claims,
 * customer_links · chat → conversations, messages · orders → interests, orders, order_events ·
 * whatsapp → wa_messages ·
 * kb → kb_articles · settings → settings · auth → admin_users, admin_sessions, admin_devices, admin_links,
 * audit_log ·
 * events → event_log.
 *
 * Never edit a released migration; append a new one.
 */

/** @typedef {import('./db.js').Db} Db */

const INITIAL = `
-- *_confirmed_at: when the owner entered the address, or the person wrote from this number. NULL: a visitor typed it.
-- *_origin: where the address came from (owner, whatsapp, web_form, web_chat), *_origin_at: when.
-- wa_opt_in, wa_opt_out_at: about the number in this row. Only the number itself or the owner changes them.
-- more_links: how often addresses of this and another record were typed together after MAX_AUTO_LINKS links.
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT UNIQUE CHECK (phone IS NULL OR (phone <> '' AND phone NOT GLOB '*[^0-9]*')),
  wa_user_id TEXT UNIQUE CHECK (wa_user_id <> ''),
  email TEXT UNIQUE CHECK (email IS NULL OR (email <> '' AND email = lower(email))),
  wa_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (wa_opt_in IN (0, 1)),
  wa_opt_in_at INTEGER,
  wa_opt_out_at INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  anonymized_at INTEGER,
  phone_confirmed_at INTEGER,
  email_confirmed_at INTEGER,
  phone_origin TEXT NOT NULL DEFAULT '',
  phone_origin_at INTEGER,
  email_origin TEXT NOT NULL DEFAULT '',
  email_origin_at INTEGER,
  more_links INTEGER NOT NULL DEFAULT 0 CHECK (more_links >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX customers_created ON customers (created_at);

-- Former and additional contact details of a customer. Deleting personal data has to find those in old texts, too.
-- active: the owner merged two records, and the person still uses this second address; it finds the customer as well.
-- given_up_at: the owner corrected or removed this address. wa_opt_in_at, wa_opt_out_at: what this very number agreed to
-- or stopped; it outlives a merge and a correction.
CREATE TABLE customer_identities (
  customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('name', 'phone', 'email', 'wa_user_id')),
  value TEXT NOT NULL CHECK (value <> ''),
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  added_at INTEGER NOT NULL,
  given_up_at INTEGER,
  wa_opt_in_at INTEGER,
  wa_opt_out_at INTEGER,
  PRIMARY KEY (customer_id, kind, value)
) STRICT;
CREATE INDEX customer_identities_value ON customer_identities (kind, value);

-- Customers whose details somebody typed without having shown that they are this person. Such a browser or chat may
-- count as linked to the customer afterwards, and may hold the code of an order: neither proves anything any more.
CREATE TABLE customer_claims (
  customer_id INTEGER PRIMARY KEY REFERENCES customers (id) ON DELETE CASCADE,
  claimed_at INTEGER NOT NULL
) STRICT;

-- Two records that are possibly one person. One row per pair. how: 'new' (the second record was made because somebody
-- typed a known address with a new one), 'both' (somebody typed addresses of two existing records together) or 'owner'
-- (the owner entered them together). source: form, chat or WhatsApp. times counts at most one a day, last_at the newest.
CREATE TABLE customer_links (
  customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  other_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  how TEXT NOT NULL DEFAULT 'new' CHECK (how IN ('new', 'both', 'owner')),
  source TEXT NOT NULL DEFAULT '',
  times INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (customer_id, other_id),
  CHECK (customer_id < other_id)
) STRICT;
CREATE INDEX customer_links_other ON customer_links (other_id);

CREATE TABLE visitors (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  landing_path TEXT NOT NULL DEFAULT '',
  referrer TEXT NOT NULL DEFAULT '',
  utm TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(utm)),
  ua TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  ip_wide_hash TEXT NOT NULL DEFAULT '',
  is_bot INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
  customer_id INTEGER REFERENCES customers (id) ON DELETE SET NULL
) STRICT;
CREATE INDEX visitors_last_seen ON visitors (last_seen);
CREATE INDEX visitors_first_seen ON visitors (first_seen);
CREATE INDEX visitors_customer ON visitors (customer_id);

CREATE TABLE page_views (
  id INTEGER PRIMARY KEY,
  visitor_id TEXT NOT NULL REFERENCES visitors (id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  referrer TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL
) STRICT;
CREATE INDEX page_views_visitor ON page_views (visitor_id, ts);
CREATE INDEX page_views_ts ON page_views (ts);

CREATE TABLE conversations (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('web', 'whatsapp')),
  visitor_id TEXT REFERENCES visitors (id) ON DELETE SET NULL,
  customer_id INTEGER REFERENCES customers (id) ON DELETE SET NULL,
  wa_phone TEXT,
  wa_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending_human', 'closed')),
  mode TEXT NOT NULL DEFAULT 'ai' CHECK (mode IN ('ai', 'human')),
  state TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(state)),
  unread_admin INTEGER NOT NULL DEFAULT 0 CHECK (unread_admin >= 0),
  last_message_at INTEGER,
  last_inbound_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX conversations_recent ON conversations (last_message_at);
CREATE INDEX conversations_status ON conversations (status, last_message_at);
CREATE INDEX conversations_visitor ON conversations (visitor_id);
CREATE INDEX conversations_customer ON conversations (customer_id);
CREATE INDEX conversations_wa_phone ON conversations (wa_phone) WHERE wa_phone IS NOT NULL;
CREATE INDEX conversations_wa_user ON conversations (wa_user_id) WHERE wa_user_id IS NOT NULL;

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  sender TEXT NOT NULL CHECK (sender IN ('visitor', 'customer', 'bot', 'admin', 'system')),
  body TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta)),
  client_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX messages_conversation ON messages (conversation_id, id);
CREATE INDEX messages_created ON messages (created_at);
CREATE UNIQUE INDEX messages_client ON messages (conversation_id, client_id) WHERE client_id IS NOT NULL;

-- contact_* in orders and interests: the name and the addresses that came with this very request. While contact_bound
-- is 1, messages about it go to these addresses and no others, whichever customer's record holds them
-- (src/notify/recipients.js). contact_consent: the request came with consent to WhatsApp messages.
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code <> ''),
  customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  interest_id INTEGER REFERENCES interests (id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  amount REAL CHECK (amount >= 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status <> ''),
  eta INTEGER,
  contact_phone TEXT CHECK (contact_phone IS NULL OR (contact_phone <> '' AND contact_phone NOT GLOB '*[^0-9]*')),
  contact_email TEXT CHECK (contact_email IS NULL OR (contact_email <> '' AND contact_email = lower(contact_email))),
  contact_wa_user_id TEXT CHECK (contact_wa_user_id <> ''),
  contact_bound INTEGER NOT NULL DEFAULT 0 CHECK (contact_bound IN (0, 1)),
  contact_name TEXT NOT NULL DEFAULT '',
  contact_consent INTEGER NOT NULL DEFAULT 0 CHECK (contact_consent IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX orders_contact_phone ON orders (contact_phone) WHERE contact_phone IS NOT NULL;
CREATE INDEX orders_contact_email ON orders (contact_email) WHERE contact_email IS NOT NULL;
CREATE INDEX orders_customer ON orders (customer_id);
CREATE INDEX orders_interest ON orders (interest_id);
CREATE INDEX orders_status ON orders (status, created_at);
CREATE INDEX orders_created ON orders (created_at);

CREATE TABLE interests (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  visitor_id TEXT REFERENCES visitors (id) ON DELETE SET NULL,
  conversation_id INTEGER REFERENCES conversations (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('inquiry', 'quote', 'order')),
  offering_key TEXT,
  offering_name TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  quantity INTEGER CHECK (quantity > 0),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'lost')),
  source_channel TEXT NOT NULL CHECK (source_channel IN ('web_form', 'web_chat', 'whatsapp', 'admin')),
  order_id INTEGER REFERENCES orders (id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  contact_phone TEXT CHECK (contact_phone IS NULL OR (contact_phone <> '' AND contact_phone NOT GLOB '*[^0-9]*')),
  contact_email TEXT CHECK (contact_email IS NULL OR (contact_email <> '' AND contact_email = lower(contact_email))),
  contact_wa_user_id TEXT CHECK (contact_wa_user_id <> ''),
  contact_bound INTEGER NOT NULL DEFAULT 0 CHECK (contact_bound IN (0, 1)),
  contact_name TEXT NOT NULL DEFAULT '',
  contact_consent INTEGER NOT NULL DEFAULT 0 CHECK (contact_consent IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX interests_contact_phone ON interests (contact_phone) WHERE contact_phone IS NOT NULL;
CREATE INDEX interests_contact_email ON interests (contact_email) WHERE contact_email IS NOT NULL;
CREATE INDEX interests_customer ON interests (customer_id, created_at);
CREATE INDEX interests_visitor ON interests (visitor_id);
CREATE INDEX interests_conversation ON interests (conversation_id);
CREATE INDEX interests_order ON interests (order_id);
CREATE INDEX interests_status ON interests (status, created_at);
CREATE INDEX interests_created ON interests (created_at);

CREATE TABLE order_events (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status <> ''),
  note TEXT NOT NULL DEFAULT '',
  is_public INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0, 1)),
  created_by TEXT NOT NULL CHECK (created_by IN ('system', 'admin', 'owner_whatsapp')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX order_events_order ON order_events (order_id, id);

CREATE TABLE wa_messages (
  id INTEGER PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  phone TEXT,
  wa_user_id TEXT,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'template')),
  template TEXT CHECK (template IS NULL OR json_valid(template)),
  purpose TEXT NOT NULL CHECK (purpose IN ('owner_alert', 'customer_update', 'chat_reply', 'test', 'inbound')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
    ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'simulated', 'received')),
  provider_id TEXT UNIQUE,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER,
  related_type TEXT,
  related_id INTEGER,
  conversation_id INTEGER REFERENCES conversations (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (phone IS NOT NULL OR wa_user_id IS NOT NULL)
) STRICT;
CREATE INDEX wa_messages_due ON wa_messages (status, next_attempt_at);
CREATE INDEX wa_messages_phone ON wa_messages (phone, created_at);
CREATE INDEX wa_messages_user ON wa_messages (wa_user_id, created_at) WHERE wa_user_id IS NOT NULL;
CREATE INDEX wa_messages_conversation ON wa_messages (conversation_id);
CREATE INDEX wa_messages_related ON wa_messages (related_type, related_id);
CREATE INDEX wa_messages_created ON wa_messages (created_at);

CREATE TABLE kb_articles (
  id INTEGER PRIMARY KEY,
  question TEXT NOT NULL CHECK (question <> ''),
  answer TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  source TEXT NOT NULL CHECK (source IN ('config', 'admin')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX kb_articles_source ON kb_articles (source);

-- Query with: SELECT rowid, bm25(kb_fts) AS rank FROM kb_fts WHERE kb_fts MATCH ? (lower rank = better match).
CREATE VIRTUAL TABLE kb_fts USING fts5(
  question, answer, tags,
  content = 'kb_articles', content_rowid = 'id',
  tokenize = 'porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER kb_articles_ai AFTER INSERT ON kb_articles BEGIN
  INSERT INTO kb_fts (rowid, question, answer, tags) VALUES (new.id, new.question, new.answer, new.tags);
END;
CREATE TRIGGER kb_articles_ad AFTER DELETE ON kb_articles BEGIN
  INSERT INTO kb_fts (kb_fts, rowid, question, answer, tags)
  VALUES ('delete', old.id, old.question, old.answer, old.tags);
END;
CREATE TRIGGER kb_articles_au AFTER UPDATE ON kb_articles BEGIN
  INSERT INTO kb_fts (kb_fts, rowid, question, answer, tags)
  VALUES ('delete', old.id, old.question, old.answer, old.tags);
  INSERT INTO kb_fts (rowid, question, answer, tags) VALUES (new.id, new.question, new.answer, new.tags);
END;

CREATE TABLE settings (
  key TEXT PRIMARY KEY CHECK (key <> ''),
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (username <> ''),
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
) STRICT;

CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ua TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX admin_sessions_admin ON admin_sessions (admin_id);
CREATE INDEX admin_sessions_expiry ON admin_sessions (expires_at);

-- Browsers in which this admin signed in before. The cookie opens nothing; it only keeps a flood of wrong passwords
-- from locking out the owner.
CREATE TABLE admin_devices (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
) STRICT;
CREATE INDEX admin_devices_admin ON admin_devices (admin_id, last_used_at);

-- One-time sign-in links that the command for a new password prints. Kept for a while after use, to say what is wrong.
CREATE TABLE admin_links (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT;
CREATE INDEX admin_links_admin ON admin_links (admin_id);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  admin_id INTEGER REFERENCES admin_users (id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
  ts INTEGER NOT NULL
) STRICT;
CREATE INDEX audit_log_ts ON audit_log (ts);

CREATE TABLE event_log (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload)),
  ts INTEGER NOT NULL
) STRICT;
CREATE INDEX event_log_ts ON event_log (ts);
CREATE INDEX event_log_type ON event_log (type, ts);
`;

/** @type {readonly { version: number, name: string, sql: string }[]} */
export const MIGRATIONS = Object.freeze([{ version: 1, name: 'initial schema', sql: INITIAL }]);

/** @param {Db} db @returns {number} */
export function schemaVersion(db) {
  return Number(db.get('PRAGMA user_version')?.user_version ?? 0);
}

/**
 * Bring the database to the newest version. Each migration runs in its own transaction, so a failure leaves the
 * database at the last complete version. Safe when two processes start at the same moment.
 * @param {Db} db
 * @param {readonly { version: number, name: string, sql: string }[]} [migrations] ascending versions
 * @returns {number[]} versions that were applied now
 */
export function migrate(db, migrations = MIGRATIONS) {
  const newest = migrations.at(-1)?.version ?? 0;
  const current = schemaVersion(db);
  if (current > newest) {
    throw new Error('The database was created by a newer version of this site '
      + `(schema ${current}, this version knows ${newest}). `
      + 'Update the site files or restore a matching backup.');
  }
  /** @type {number[]} */
  const applied = [];
  for (const { version, name, sql } of migrations) {
    if (version <= current) continue;
    db.tx(() => {
      if (schemaVersion(db) >= version) return; // another process was faster
      try {
        db.exec(sql);
      } catch (err) {
        const reason = err instanceof Error ? err.message : err;
        throw new Error(`Database migration ${version} (${name}) failed: ${reason}`, { cause: err });
      }
      db.exec(`PRAGMA user_version = ${Number(version)}`);
      applied.push(version);
    });
  }
  return applied;
}
