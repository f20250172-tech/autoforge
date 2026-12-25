// @ts-check
/**
 * Browser sessions of the dashboard.
 *
 * Browsers send a cookie to every port of a host name, so a program on this computer that the signed-in browser visits
 * under 127.0.0.1 receives it. The cookie therefore never carries the permanent token, only a random id that expires
 * and can be ended. The database keeps a hash of the id: whoever reads the database cannot sign in with it.
 */
import { createHash, randomBytes } from 'node:crypto';

/** @typedef {import('../types.js').Clock} Clock */
/** @typedef {import('../types.js').Db} Db */

/** A session ends this long after it was last used. */
export const SESSION_MS = 30 * 86_400_000;
/** The time of the last use is written at most this often. */
const RENEW_MS = 3_600_000;
const ID_BYTES = 32;
const ID = /^[A-Za-z0-9_-]{43}$/;

/**
 * Sessions belong to the token they were started with. When `<home>/dashboard.token` was deleted, the server starts
 * with a new token and all sessions of the old one are gone.
 * @param {{ db: Db, clock: Clock, token: string }} deps
 */
export function createSessions({ db, clock, token }) {
  // Created here and not by a migration, because nothing else reads it and losing it only means signing in again.
  db.exec(`CREATE TABLE IF NOT EXISTS dashboard_sessions (
    id_hash    TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  const tokenHash = hash(`token:${token}`);
  db.run('DELETE FROM dashboard_sessions WHERE token_hash <> ? OR expires_at <= ?', [tokenHash, clock.now()]);

  return {
    /** @returns {string} the id for the cookie; it cannot be read again */
    start() {
      const id = randomBytes(ID_BYTES).toString('base64url');
      const now = clock.now();
      db.run('DELETE FROM dashboard_sessions WHERE expires_at <= ?', [now]);
      db.run('INSERT INTO dashboard_sessions (id_hash, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)', [
        hash(id), tokenHash, now, now + SESSION_MS,
      ]);
      return id;
    },

    /**
     * Whether the session exists. Using it postpones its end.
     * @param {string} id as sent by the browser
     * @returns {{ isRenewed: boolean } | undefined} `isRenewed`: the browser should get the cookie again
     */
    use(id) {
      if (!ID.test(id)) return undefined;
      const now = clock.now();
      const row = db.get(
        'SELECT expires_at FROM dashboard_sessions WHERE id_hash = ? AND token_hash = ? AND expires_at > ?',
        [hash(id), tokenHash, now],
      );
      if (!row) return undefined;
      const isRenewed = now + SESSION_MS - Number(row.expires_at) >= RENEW_MS;
      if (isRenewed) {
        db.run('UPDATE dashboard_sessions SET expires_at = ? WHERE id_hash = ?', [now + SESSION_MS, hash(id)]);
      }
      return { isRenewed };
    },

    /** @param {string} id */
    end(id) {
      db.run('DELETE FROM dashboard_sessions WHERE id_hash = ?', [hash(id)]);
    },
  };
}

/** @typedef {ReturnType<typeof createSessions>} Sessions */

/** @param {string} text */
function hash(text) {
  return createHash('sha256').update(text).digest('hex');
}
