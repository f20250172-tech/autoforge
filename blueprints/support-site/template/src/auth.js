// @ts-check
/**
 * Admin accounts, passwords and sessions (SPEC §9).
 *
 * Protect admin routes with `...app.services.auth.guard` (= requireAdmin, requireCsrf). After `requireAdmin`,
 * `ctx.admin` is `{ id, username }`. The browser sends the CSRF token from `GET /admin/api/me` in `X-CSRF-Token`
 * on every request that is not a GET.
 */
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { createRateLimiter, hasValidCsrfToken, isSameOrigin, tooManyRequests } from './http/security.js';
import { redact } from './log.js';
import { clamp, HttpError, randomToken, sha256, validationError } from './util.js';

/** @typedef {import('./http/router.js').Context} Context */
/** @typedef {import('./http/router.js').Handler} Handler */
/** @typedef {{ N: number, r: number, p: number }} ScryptCost */
/** @typedef {{ id: number, username: string }} Admin */
/** @typedef {{ admin: Admin, tokenHash: string, csrf: string, expiresAt: number }} Session */

export const SESSION_COOKIE = 'admin_session';
export const SESSION_MS = 12 * 60 * 60 * 1000;
/** Marks a browser in which an admin signed in before. It opens nothing by itself. */
export const DEVICE_COOKIE = 'admin_device';
export const DEVICE_MS = 180 * 24 * 60 * 60 * 1000;
export const MAX_DEVICES = 10;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** OWASP-recommended strength that needs only 32 MB, so it also fits the smallest free hosts. */
const DEFAULT_COST = Object.freeze({ N: 2 ** 15, r: 8, p: 3 });
const KEY_BYTES = 32;

/** Browsers that are not known, per address (IPv6: per /64 network). */
const LOGIN_PER_ADDRESS = { limit: 5, windowMs: 60_000 };
/**
 * Failures of all unknown browsers together, per user name. Above it the name is under attack, and all unknown browsers
 * of the world share LOGIN_UNDER_ATTACK.
 *
 * Worst case for guessing, however many addresses take part: 30 + 10 = 40 passwords a minute, 57,600 a day. Somebody who
 * also copied the cookie of a known browser gets 10 a minute more. The hash limits it as well: at most three checks for
 * unknown browsers run at a time.
 *
 * The owner always has a way in, whatever arrives from others: a known browser has only its own limit, and the link that
 * `npm run set-password` prints is not limited at all. An owner in a new browser without that link shares the 10
 * attempts with the attacker, and may never get one.
 */
const LOGIN_PER_USER = { limit: 30, windowMs: 60_000 };
const LOGIN_UNDER_ATTACK = { limit: 10, windowMs: 60_000 };
/** The only limit of a known browser, whatever address it uses. */
const LOGIN_PER_DEVICE = { limit: 10, windowMs: 60_000 };
/** A one-time sign-in link is valid this long. */
export const LINK_MS = 15 * 60_000;
/** Used and expired links are remembered this long, to tell the owner what is wrong with one. */
const LINK_KEEP_MS = 7 * 24 * 60 * 60_000;
/** Each check keeps a processor core busy and needs 32 MB. */
const MAX_CHECKS = 4;
/** Of these, for browsers that signed in before. */
const RESERVED_CHECKS = 1;
const BUSY_RETRY_MS = 2000;

const COMMAND = 'on the computer that runs the site run: npm run set-password, and open the link it prints.';
/** Why a sign-in was refused, and the way out. The page adds the seconds to wait where waiting helps. */
const REFUSED = Object.freeze({
  login_unknown: 'Too many attempts from browsers this site does not know. Use a browser you signed in with before, or '
    + COMMAND,
  login_address: 'Too many attempts from your internet connection. Wait a minute, use a browser you signed in with '
    + `before, or ${COMMAND}`,
  login_device: `Too many wrong passwords in this browser. Wait a minute, or ${COMMAND}`,
});
/** @param {keyof typeof REFUSED} code @param {number} retryAfterMs */
const refused = (code, retryAfterMs) => Object.assign(tooManyRequests(retryAfterMs, REFUSED[code]), { code });

const TOO_BUSY = 'Several sign-ins are being checked at the moment. Please try again in a few seconds.';

/**
 * @param {string} password
 * @param {Buffer} salt
 * @param {ScryptCost} cost
 * @param {number} length
 * @returns {Promise<Buffer>}
 */
function derive(password, salt, cost, length) {
  return new Promise((resolve, reject) => {
    // Accented letters can be typed as one or two code points depending on the keyboard; NFKC makes them equal.
    scrypt(password.normalize('NFKC'), salt, length, { ...cost, maxmem: 256 * cost.N * cost.r }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

/**
 * @param {string} password
 * @param {ScryptCost} [cost]
 * @returns {Promise<string>} `scrypt$N$r$p$salt$key` (base64url)
 */
export async function hashPassword(password, cost = DEFAULT_COST) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, cost, KEY_BYTES);
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/**
 * @param {string} password
 * @param {string} stored result of `hashPassword`
 * @returns {Promise<boolean>} false for a wrong password and for a damaged hash
 */
export async function verifyPassword(password, stored) {
  const match = /^scrypt\$(\d{1,8})\$(\d{1,2})\$(\d{1,2})\$([\w-]{16,128})\$([\w-]{43})$/.exec(stored);
  if (!match) return false;
  const cost = { N: Number(match[1]), r: Number(match[2]), p: Number(match[3]) };
  const expected = Buffer.from(match[5], 'base64url');
  try {
    const actual = await derive(password, Buffer.from(match[4], 'base64url'), cost, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false; // impossible parameters
  }
}

/** @param {unknown} password @returns {string | null} what is wrong with a new password */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password === '') return 'Please enter a password.';
  const length = [...password].length;
  if (length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (password.trim() === '') return 'The password must not consist of spaces only.';
  return null;
}

/** @returns {string} 20 characters without look-alikes (more than 100 bits) */
function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679';
  const chars = Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join('')).join('-');
}

/** @typedef {{ token: string, session: Session, device: string }} SignedIn */

/**
 * @typedef {object} AuthService
 * @property {(env: { ADMIN_USERNAME: string, ADMIN_PASSWORD: string }) =>
 *   Promise<{ created: boolean, username: string | null, generatedPassword: string | null }>} ensureAdminUser
 *   creates the first admin when there is none; a generated password is returned here and never again
 * @property {(input: { username: unknown, password: unknown, ipKey: string, ua?: string, device?: string }) =>
 *   Promise<SignedIn>} login      throws HttpError 400, 401 or 429
 *   `device`: value of DEVICE_COOKIE, sent by the browser and to be stored there
 * @property {(username: string) => string} createLink
 *   token of a one-time sign-in link, for the command line; earlier links that were not used end
 * @property {(input: { token: unknown, ipKey: string, ua?: string, device?: string }) => SignedIn} loginWithLink
 *   needs no guessing budget; a used, expired or wrong link throws 400 and counts as an attempt of an unknown browser
 * @property {(adminId: number, ua?: string) => { token: string, session: Session }} createSession
 * @property {(token: string | undefined) => Session | null} verifySession
 * @property {(token: string | undefined) => void} destroySession
 * @property {(adminId: number, device?: string) => string} signOutEverywhere
 *   ends all sessions and forgets all browsers except the one that asks (`device`); returns its value for the cookie
 * @property {() => number} deleteExpiredSessions             sessions; expired browsers are removed as well
 * @property {(adminId: number, current: unknown, next: unknown, keepTokenHash?: string,
 *   device?: string) => Promise<string>} changePassword
 *   signs out all other sessions of the admin and forgets all browsers except the one that asks (`device`); returns its
 *   value for the cookie; throws HttpError 400 or 429
 * @property {(username: string, password: string) => Promise<{ created: boolean }>} setPassword
 *   for the command line: no current password needed; creates the user only when there is no admin at all
 * @property {(action: string, target?: string | number, detail?: Record<string, unknown>,
 *   adminId?: number | null) => void} audit
 * @property {Handler} requireAdmin                          401 without a valid session
 * @property {Handler} requireCsrf                           403 without the token on non-GET requests
 * @property {readonly Handler[]} guard                      both, in order
 */

/**
 * @param {object} deps
 * @param {import('./db.js').Db} deps.db
 * @param {{ now(): number }} [deps.clock]
 * @param {import('./http/security.js').RateLimiter} [deps.limiter]
 * @param {ScryptCost} [deps.cost] lowered by tests only
 * @returns {AuthService}
 */
export function createAuth({ db, clock = Date, limiter = createRateLimiter({ clock }), cost = DEFAULT_COST }) {
  /** @type {Promise<string> | undefined} */
  let decoyHash;
  /** Password checks of sign-ins that run right now, by `known browser`. */
  const running = { known: 0, others: 0 };

  /** @param {number | undefined} adminId @param {string | undefined} device @returns {boolean} */
  const isKnownDevice = (adminId, device) => adminId !== undefined && Boolean(device) && String(device).length <= 200
    && db.get('SELECT 1 AS yes FROM admin_devices WHERE token_hash = ? AND admin_id = ? AND last_used_at > ?',
      sha256(String(device)), adminId, clock.now() - DEVICE_MS) !== undefined;

  /** @param {number} adminId @param {string | undefined} device @returns {string} value for the cookie */
  const rememberDevice = (adminId, device) => {
    const now = clock.now();
    if (device && isKnownDevice(adminId, device)) {
      db.run('UPDATE admin_devices SET last_used_at = ? WHERE token_hash = ?', now, sha256(device));
      return device;
    }
    const token = randomToken();
    db.run('INSERT INTO admin_devices (token_hash, admin_id, created_at, last_used_at) VALUES (?, ?, ?, ?)',
      sha256(token), adminId, now, now);
    // The one that was not used for the longest time makes room.
    db.run('DELETE FROM admin_devices WHERE admin_id = ?1 AND rowid NOT IN (SELECT rowid FROM admin_devices '
      + 'WHERE admin_id = ?1 ORDER BY last_used_at DESC, rowid DESC LIMIT ?2)', adminId, MAX_DEVICES);
    return token;
  };

  /** All browsers but the one in which the admin is doing this. @param {number} adminId @param {string} device */
  const forgetOthers = (adminId, device) => {
    const kept = rememberDevice(adminId, device);
    db.run('DELETE FROM admin_devices WHERE admin_id = ? AND token_hash <> ?', adminId, sha256(kept));
    return kept;
  };

  const adminCount = () => Number(db.get('SELECT COUNT(*) AS n FROM admin_users')?.n);

  /** Whether this is still the stored hash. @param {number} adminId @param {string} hash */
  const hasPasswordHash = (adminId, hash) => (
    db.get('SELECT password_hash FROM admin_users WHERE id = ?', adminId)?.password_hash === hash);

  /** @param {string} username @param {string} hash @returns {boolean} false when the name exists already */
  const insertAdmin = (username, hash) => db.run(
    'INSERT INTO admin_users (username, password_hash, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
    username, hash, clock.now(),
  ).changes > 0;

  /** @type {AuthService['audit']} */
  const audit = (action, target = '', detail = {}, adminId = null) => {
    db.run(
      'INSERT INTO audit_log (admin_id, action, target, detail, ts) VALUES (?, ?, ?, ?, ?)',
      adminId, action, String(target), JSON.stringify(redact(detail)), clock.now(),
    );
  };

  /** @type {AuthService['createSession']} */
  const createSession = (adminId, ua = '') => {
    const admin = db.get('SELECT id, username FROM admin_users WHERE id = ?', adminId);
    if (!admin) throw new Error(`There is no admin with id ${adminId}`);
    const token = randomToken();
    const now = clock.now();
    const session = {
      admin: { id: admin.id, username: admin.username },
      tokenHash: sha256(token),
      csrf: randomToken(),
      expiresAt: now + SESSION_MS,
    };
    db.run(
      'INSERT INTO admin_sessions (token_hash, admin_id, csrf_token, created_at, expires_at, ua) '
        + 'VALUES (?, ?, ?, ?, ?, ?)',
      session.tokenHash, adminId, session.csrf, now, session.expiresAt, ua.slice(0, 300),
    );
    return { token, session };
  };

  /** After the proof, whichever it was. @param {{ id: number, username: string }} admin @param {string} action
   * @param {string | undefined} ua @param {string | undefined} device @returns {SignedIn} */
  const signIn = (admin, action, ua, device) => {
    const created = createSession(admin.id, ua);
    db.run('UPDATE admin_users SET last_login_at = ? WHERE id = ?', clock.now(), admin.id);
    audit(action, admin.username, {}, admin.id);
    return { ...created, device: rememberDevice(admin.id, device) };
  };

  /** @param {string} username */
  const userKeyOf = (username) => `login-user:${sha256(username.trim().toLowerCase())}`;

  /**
   * Count one attempt of an unknown browser.
   * @param {string} addressKey @param {string} userKey
   * @returns {string} the counter to take back when the attempt was right @throws {HttpError} 429
   */
  const countUnknown = (addressKey, userKey) => {
    const attempt = limiter.hit(addressKey, LOGIN_PER_ADDRESS);
    if (!attempt.allowed) throw refused('login_address', attempt.retryAfterMs);
    if (limiter.hit(userKey, LOGIN_PER_USER).allowed) return userKey;
    const shared = limiter.hit(`${userKey}:others`, LOGIN_UNDER_ATTACK);
    if (shared.allowed) return `${userKey}:others`;
    limiter.uncount(addressKey); // nothing was tried, and the place may be free in a moment
    throw refused('login_unknown', shared.retryAfterMs);
  };

  /** @type {AuthService['createLink']} */
  const createLink = (username) => {
    const adminId = Number(db.get('SELECT id FROM admin_users WHERE username = ?', username)?.id);
    const token = randomToken();
    const now = clock.now();
    db.run('UPDATE admin_links SET expires_at = ? WHERE admin_id = ? AND used_at IS NULL AND expires_at > ?',
      now, adminId, now);
    db.run('INSERT INTO admin_links (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      sha256(token), adminId, now, now + LINK_MS);
    audit('login.link_created', username, { by: 'command line' });
    return token;
  };

  /** @type {AuthService['verifySession']} */
  const verifySession = (token) => {
    if (!token || token.length > 200) return null;
    const row = db.get(
      'SELECT s.token_hash, s.csrf_token, s.expires_at, a.id, a.username FROM admin_sessions s '
        + 'JOIN admin_users a ON a.id = s.admin_id WHERE s.token_hash = ? AND s.expires_at > ?',
      sha256(token), clock.now(),
    );
    if (!row) return null;
    return {
      admin: { id: row.id, username: row.username },
      tokenHash: row.token_hash,
      csrf: row.csrf_token,
      expiresAt: row.expires_at,
    };
  };

  /** @type {Handler} */
  const requireAdmin = (ctx) => {
    const session = verifySession(ctx.cookies[SESSION_COOKIE]);
    if (!session) throw new HttpError(401, 'Please sign in.');
    ctx.admin = session.admin;
    ctx.session = { tokenHash: session.tokenHash, csrf: session.csrf, expiresAt: session.expiresAt };
  };

  /** @type {Handler} */
  const requireCsrf = (ctx) => {
    if (ctx.method === 'GET' || ctx.method === 'HEAD') return;
    if (!hasValidCsrfToken(ctx.req, ctx.session?.csrf)) {
      throw new HttpError(403, 'Your session changed. Reload the page and try again.', { code: 'csrf' });
    }
  };

  return {
    async ensureAdminUser(env) {
      if (adminCount() > 0) return { created: false, username: null, generatedPassword: null };
      const generated = env.ADMIN_PASSWORD === '' ? generatePassword() : null;
      const hash = await hashPassword(generated ?? env.ADMIN_PASSWORD, cost);
      // Checked again under the write lock: a second process may have been faster while the hash was computed.
      const created = db.tx(() => adminCount() === 0 && insertAdmin(env.ADMIN_USERNAME, hash));
      if (!created) return { created: false, username: null, generatedPassword: null };
      audit('admin.created', env.ADMIN_USERNAME);
      return { created: true, username: env.ADMIN_USERNAME, generatedPassword: generated };
    },

    async login({ username, password, ipKey, ua, device }) {
      if (typeof username !== 'string' || typeof password !== 'string' || username.trim() === '' || password === '') {
        throw validationError({
          ...(typeof username === 'string' && username.trim() ? {} : { username: 'Please enter your user name.' }),
          ...(typeof password === 'string' && password ? {} : { password: 'Please enter your password.' }),
        });
      }
      const row = username.length <= 64
        ? db.get('SELECT id, username, password_hash FROM admin_users WHERE username = ?', username.trim())
        : undefined;
      const deviceKey = `login-device:${sha256(device ?? '')}`;
      const isKnown = isKnownDevice(row?.id, device);
      // Before anything is counted: whoever is turned away here did not get to try a password.
      const isBusy = running.known + running.others >= MAX_CHECKS
        || (!isKnown && running.others >= MAX_CHECKS - RESERVED_CHECKS);
      if (isBusy) throw tooManyRequests(BUSY_RETRY_MS, TOO_BUSY);

      const addressKey = `login:${ipKey}`;
      let countedBy = deviceKey;
      if (isKnown) {
        // Its own limit and no other: an attacker behind the same address must not turn the owner away. A copied cookie
        // does not allow guessing without end either.
        const own = limiter.hit(deviceKey, LOGIN_PER_DEVICE);
        if (!own.allowed) throw refused('login_device', own.retryAfterMs);
      } else countedBy = countUnknown(addressKey, userKeyOf(username));

      const group = isKnown ? 'known' : 'others';
      running[group]++;
      let correct = false;
      try {
        // An unknown name costs the same time as a wrong password, so names cannot be discovered by measuring.
        decoyHash ??= hashPassword(randomToken(), cost);
        correct = await verifyPassword(password.slice(0, 1000), row?.password_hash ?? await decoyHash);
      } finally {
        running[group]--;
      }
      const signedIn = row && correct ? db.tx(() => {
        // The check takes a moment. A password that was replaced meanwhile must not open a session any more: the
        // change has already signed everybody else out.
        if (!hasPasswordHash(row.id, row.password_hash)) return null;
        return signIn({ id: row.id, username: row.username }, 'login', ua, device);
      }) : null;
      if (!signedIn) {
        // The typed name is not recorded when unknown: people paste their password into the wrong field.
        audit('login.failed', row?.username ?? '(unknown user)');
        throw new HttpError(401, 'The user name or password is not correct.', { code: 'invalid_credentials' });
      }
      // The failures of others stay counted: a sign-in of the owner must not give an attacker a fresh start.
      if (isKnown) limiter.reset(deviceKey);
      else {
        limiter.reset(addressKey);
        limiter.uncount(countedBy);
      }
      return signedIn;
    },

    createLink,

    loginWithLink({ token, ipKey, ua, device }) {
      const now = clock.now();
      const link = typeof token === 'string' && token !== '' && token.length <= 200 ? db.get(
        'SELECT l.token_hash, l.used_at, l.expires_at, a.id, a.username FROM admin_links l '
          + 'JOIN admin_users a ON a.id = l.admin_id WHERE l.token_hash = ?', sha256(token),
      ) : undefined;
      // The right link comes first: no limit that others can use up may stand before it.
      const signedIn = link && db.tx(() => {
        const taken = db.run('UPDATE admin_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL '
          + 'AND expires_at > ?', now, link.token_hash, now);
        return taken.changes === 0 ? null
          : signIn({ id: link.id, username: link.username }, 'login.link', ua, device);
      });
      if (signedIn) return signedIn;
      // A wrong link names nobody, so it counts for everybody whom an unknown browser could try.
      const names = link ? [link.username] : db.all('SELECT username FROM admin_users ORDER BY id LIMIT 5')
        .map((row) => row.username);
      countUnknown(`login:${ipKey}`, userKeyOf(names[0] ?? ''));
      for (const name of names.slice(1)) limiter.hit(userKeyOf(name), LOGIN_PER_USER);
      audit('login.failed', link?.username ?? '(sign-in link)');
      const what = link?.used_at ? 'This sign-in link was used already.'
        : link ? 'This sign-in link has expired.' : 'This sign-in link is not valid.';
      throw new HttpError(400, `${what} Sign in with your password, or run npm run set-password again: it prints a new `
        + 'link.', { code: 'bad_link' });
    },

    createSession,
    verifySession,
    destroySession(token) {
      if (token) db.run('DELETE FROM admin_sessions WHERE token_hash = ?', sha256(token));
    },
    signOutEverywhere(adminId, device = '') {
      return db.tx(() => {
        db.run('DELETE FROM admin_sessions WHERE admin_id = ?', adminId);
        const kept = forgetOthers(adminId, device);
        db.run('UPDATE admin_links SET expires_at = min(expires_at, ?) WHERE admin_id = ?', clock.now(), adminId);
        audit('logout.everywhere', '', {}, adminId);
        return kept;
      });
    },
    deleteExpiredSessions() {
      db.run('DELETE FROM admin_devices WHERE last_used_at <= ?', clock.now() - DEVICE_MS);
      db.run('DELETE FROM admin_links WHERE expires_at <= ?', clock.now() - LINK_KEEP_MS);
      return db.run('DELETE FROM admin_sessions WHERE expires_at <= ?', clock.now()).changes;
    },

    async changePassword(adminId, current, next, keepTokenHash = '', device = '') {
      const problem = passwordProblem(next);
      if (problem) throw validationError({ newPassword: problem });
      const attempt = limiter.hit(`password:${adminId}`, LOGIN_PER_ADDRESS);
      if (!attempt.allowed) throw tooManyRequests(attempt.retryAfterMs);
      const row = db.get('SELECT password_hash FROM admin_users WHERE id = ?', adminId);
      const notCorrect = () => validationError({ currentPassword: 'The current password is not correct.' });
      if (!row || typeof current !== 'string' || !(await verifyPassword(current.slice(0, 1000), row.password_hash))) {
        throw notCorrect();
      }
      const hash = await hashPassword(/** @type {string} */ (next), cost);
      const kept = db.tx(() => {
        // Changed by somebody else during the slow steps above: the later request does not know the new password.
        if (!hasPasswordHash(adminId, row.password_hash)) throw notCorrect();
        db.run('UPDATE admin_users SET password_hash = ? WHERE id = ?', hash, adminId);
        db.run('DELETE FROM admin_sessions WHERE admin_id = ? AND token_hash <> ?', adminId, keepTokenHash);
        db.run('UPDATE admin_links SET expires_at = min(expires_at, ?) WHERE admin_id = ?', clock.now(), adminId);
        audit('password.changed', '', {}, adminId);
        return forgetOthers(adminId, device);
      });
      limiter.reset(`password:${adminId}`);
      return kept;
    },

    async setPassword(username, password) {
      const problem = passwordProblem(password);
      if (problem) throw validationError({ password: problem }, problem);
      const hash = await hashPassword(password, cost);
      return db.tx(() => {
        const row = db.get('SELECT id FROM admin_users WHERE username = ?', username);
        if (!row && adminCount() > 0) {
          const names = db.all('SELECT username FROM admin_users ORDER BY id LIMIT 5')
            .map((r) => r.username).join(', ');
          throw new HttpError(404, `There is no admin user "${username}". Existing: ${names}`);
        }
        if (row) {
          db.run('UPDATE admin_users SET password_hash = ? WHERE id = ?', hash, row.id);
          db.run('DELETE FROM admin_sessions WHERE admin_id = ?', row.id);
          db.run('DELETE FROM admin_devices WHERE admin_id = ?', row.id);
        } else insertAdmin(username, hash);
        audit('password.set', username, { by: 'command line' });
        return { created: !row };
      });
    },

    audit,
    requireAdmin,
    requireCsrf,
    guard: Object.freeze([requireAdmin, requireCsrf]),
  };
}

/** @param {Session} session @returns {{ admin: Admin, csrf: string, expiresAt: number }} */
const publicSession = ({ admin, csrf, expiresAt }) => ({ admin, csrf, expiresAt });

/**
 * Attach `app.services.auth` and the account routes.
 * @param {import('./app.js').App} app
 */
export function install(app) {
  const auth = createAuth({ db: app.db, clock: app.clock, limiter: app.limiter, cost: app.passwordCost });
  app.services.auth = auth;
  const cookie = { path: '/admin' };

  /** @param {Context} ctx */
  const browserOf = (ctx) => ({
    ipKey: ctx.ipKey, ua: String(ctx.req.headers['user-agent'] ?? ''), device: ctx.cookies[DEVICE_COOKIE],
  });
  /** @param {Context} ctx @param {string} device */
  const keepDevice = (ctx, device) => (
    ctx.setCookie(DEVICE_COOKIE, device, { ...cookie, maxAgeSec: DEVICE_MS / 1000 }));
  /** @param {Context} ctx @param {SignedIn} signedIn */
  const open = (ctx, { token, session, device }) => {
    auth.destroySession(ctx.cookies[SESSION_COOKIE]);
    const maxAgeSec = clamp((session.expiresAt - app.clock.now()) / 1000, 0, SESSION_MS / 1000);
    ctx.setCookie(SESSION_COOKIE, token, { ...cookie, maxAgeSec });
    keepDevice(ctx, device);
    return publicSession(session);
  };

  app.router.post('/admin/api/login', async (ctx) => {
    // Without this another site could sign the owner in to an account of its choice.
    if (!isSameOrigin(ctx.req, { publicUrl: app.publicUrl })) {
      throw new HttpError(403, 'Please sign in from the admin page of this site.', { code: 'cross_site' });
    }
    const body = await ctx.readJson();
    return open(ctx, await auth.login({ username: body.username, password: body.password, ...browserOf(ctx) }));
  });

  app.router.post('/admin/api/login-link', async (ctx) => {
    if (!isSameOrigin(ctx.req, { publicUrl: app.publicUrl })) {
      throw new HttpError(403, 'Please open the link in the address bar of your browser.', { code: 'cross_site' });
    }
    const body = await ctx.readJson();
    return open(ctx, auth.loginWithLink({ token: body.token, ...browserOf(ctx) }));
  });

  app.router.post('/admin/api/logout', ...auth.guard, (ctx) => {
    auth.destroySession(ctx.cookies[SESSION_COOKIE]);
    auth.audit('logout', '', {}, ctx.admin?.id);
    ctx.setCookie(SESSION_COOKIE, '', { ...cookie, maxAgeSec: 0 });
    return { ok: true };
  });

  app.router.post('/admin/api/logout-everywhere', ...auth.guard, (ctx) => {
    // This browser stays known, or the owner would have to share the attempts of strangers to get back in.
    keepDevice(ctx, auth.signOutEverywhere(ctx.admin?.id ?? 0, ctx.cookies[DEVICE_COOKIE]));
    ctx.setCookie(SESSION_COOKIE, '', { ...cookie, maxAgeSec: 0 });
    return { ok: true };
  });

  app.router.get('/admin/api/me', auth.requireAdmin, (ctx) => ({
    admin: ctx.admin,
    csrf: ctx.session?.csrf,
    expiresAt: ctx.session?.expiresAt,
  }));

  app.router.post('/admin/api/password', ...auth.guard, async (ctx) => {
    const body = await ctx.readJson();
    keepDevice(ctx, await auth.changePassword(ctx.admin?.id ?? 0, body.currentPassword, body.newPassword,
      ctx.session?.tokenHash, ctx.cookies[DEVICE_COOKIE]));
    return { ok: true };
  });

  app.jobs.every('auth.cleanup', 60 * 60 * 1000, () => auth.deleteExpiredSessions());
}
