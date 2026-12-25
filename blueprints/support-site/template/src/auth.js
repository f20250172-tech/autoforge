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

const LOGIN_PER_ADDRESS = { limit: 5, windowMs: 60_000 };
/**
 * Failures only, from all addresses together. Above it the name is under attack: a browser that signed in before goes on
 * as usual, so nobody can keep the owner out by sending wrong passwords all the time, and all other addresses share
 * LOGIN_UNDER_ATTACK.
 *
 * Worst case for guessing, however many addresses take part: 30 + 10 = 40 passwords a minute, 57,600 a day. The hash
 * limits it as well: at most three of these checks run at a time.
 */
const LOGIN_PER_USER = { limit: 30, windowMs: 60_000 };
const LOGIN_UNDER_ATTACK = { limit: 10, windowMs: 60_000 };
/** Failures from one browser that is known, whatever addresses it uses. */
const LOGIN_PER_DEVICE = { limit: 10, windowMs: 60_000 };
/** Each check keeps a processor core busy and needs 32 MB. */
const MAX_CHECKS = 4;
/** Of these, for browsers that signed in before. */
const RESERVED_CHECKS = 1;
const BUSY_RETRY_MS = 2000;
const TOO_MANY_LOGINS = 'Too many sign-in attempts. Please wait a minute, or use a browser in which '
  + 'you signed in before.';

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

/**
 * @typedef {object} AuthService
 * @property {(env: { ADMIN_USERNAME: string, ADMIN_PASSWORD: string }) =>
 *   Promise<{ created: boolean, username: string | null, generatedPassword: string | null }>} ensureAdminUser
 *   creates the first admin when there is none; a generated password is returned here and never again
 * @property {(input: { username: unknown, password: unknown, ipKey: string, ua?: string, device?: string }) =>
 *   Promise<{ token: string, session: Session, device: string }>} login      throws HttpError 400, 401 or 429
 *   `device`: value of DEVICE_COOKIE, sent by the browser and to be stored there
 * @property {(adminId: number, ua?: string) => { token: string, session: Session }} createSession
 * @property {(token: string | undefined) => Session | null} verifySession
 * @property {(token: string | undefined) => void} destroySession
 * @property {(adminId: number) => void} signOutEverywhere    ends all sessions and forgets all browsers
 * @property {() => number} deleteExpiredSessions             sessions; expired browsers are removed as well
 * @property {(adminId: number, current: unknown, next: unknown, keepTokenHash?: string,
 *   device?: string) => Promise<void>} changePassword
 *   signs out all other sessions of the admin and forgets all browsers except `device`; throws HttpError 400 or 429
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
      // A copied cookie must not allow guessing without end: after too many failures it counts as any other browser.
      const isKnown = isKnownDevice(row?.id, device) && limiter.hit(deviceKey, LOGIN_PER_DEVICE).allowed;
      // Before anything is counted: whoever is turned away here did not get to try a password.
      const isBusy = running.known + running.others >= MAX_CHECKS
        || (!isKnown && running.others >= MAX_CHECKS - RESERVED_CHECKS);
      if (isBusy) {
        if (isKnown) limiter.uncount(deviceKey);
        throw tooManyRequests(BUSY_RETRY_MS, TOO_BUSY);
      }

      const addressKey = `login:${ipKey}`;
      const userKey = `login-user:${sha256(username.trim().toLowerCase())}`;
      const attempt = limiter.hit(addressKey, LOGIN_PER_ADDRESS);
      if (!attempt.allowed) throw tooManyRequests(attempt.retryAfterMs, TOO_MANY_LOGINS);
      let countedBy = userKey;
      if (!isKnown && !limiter.hit(userKey, LOGIN_PER_USER).allowed) {
        countedBy = `${userKey}:others`;
        const shared = limiter.hit(countedBy, LOGIN_UNDER_ATTACK);
        if (!shared.allowed) {
          limiter.uncount(addressKey); // no password was tried, and the place may be free in a moment
          throw tooManyRequests(shared.retryAfterMs, TOO_MANY_LOGINS);
        }
      }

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
        const created = createSession(row.id, ua);
        db.run('UPDATE admin_users SET last_login_at = ? WHERE id = ?', clock.now(), row.id);
        audit('login', row.username, {}, row.id);
        return { ...created, device: rememberDevice(row.id, device) };
      }) : null;
      if (!signedIn) {
        // The typed name is not recorded when unknown: people paste their password into the wrong field.
        audit('login.failed', row?.username ?? '(unknown user)');
        throw new HttpError(401, 'The user name or password is not correct.', { code: 'invalid_credentials' });
      }
      limiter.reset(addressKey);
      // The failures of others stay counted: a sign-in of the owner must not give an attacker a fresh start.
      if (isKnown) limiter.reset(deviceKey);
      else limiter.uncount(countedBy);
      return signedIn;
    },

    createSession,
    verifySession,
    destroySession(token) {
      if (token) db.run('DELETE FROM admin_sessions WHERE token_hash = ?', sha256(token));
    },
    signOutEverywhere(adminId) {
      db.tx(() => {
        db.run('DELETE FROM admin_sessions WHERE admin_id = ?', adminId);
        db.run('DELETE FROM admin_devices WHERE admin_id = ?', adminId);
        audit('logout.everywhere', '', {}, adminId);
      });
    },
    deleteExpiredSessions() {
      db.run('DELETE FROM admin_devices WHERE last_used_at <= ?', clock.now() - DEVICE_MS);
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
      db.tx(() => {
        // Changed by somebody else during the slow steps above: the later request does not know the new password.
        if (!hasPasswordHash(adminId, row.password_hash)) throw notCorrect();
        db.run('UPDATE admin_users SET password_hash = ? WHERE id = ?', hash, adminId);
        db.run('DELETE FROM admin_sessions WHERE admin_id = ? AND token_hash <> ?', adminId, keepTokenHash);
        db.run('DELETE FROM admin_devices WHERE admin_id = ? AND token_hash <> ?', adminId, sha256(device));
        audit('password.changed', '', {}, adminId);
      });
      limiter.reset(`password:${adminId}`);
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

  app.router.post('/admin/api/login', async (ctx) => {
    // Without this another site could sign the owner in to an account of its choice.
    if (!isSameOrigin(ctx.req, { publicUrl: app.publicUrl })) {
      throw new HttpError(403, 'Please sign in from the admin page of this site.', { code: 'cross_site' });
    }
    const body = await ctx.readJson();
    const { token, session, device } = await auth.login({
      username: body.username,
      password: body.password,
      ipKey: ctx.ipKey,
      ua: String(ctx.req.headers['user-agent'] ?? ''),
      device: ctx.cookies[DEVICE_COOKIE],
    });
    auth.destroySession(ctx.cookies[SESSION_COOKIE]);
    const maxAgeSec = clamp((session.expiresAt - app.clock.now()) / 1000, 0, SESSION_MS / 1000);
    ctx.setCookie(SESSION_COOKIE, token, { ...cookie, maxAgeSec });
    ctx.setCookie(DEVICE_COOKIE, device, { ...cookie, maxAgeSec: DEVICE_MS / 1000 });
    return publicSession(session);
  });

  app.router.post('/admin/api/logout', ...auth.guard, (ctx) => {
    auth.destroySession(ctx.cookies[SESSION_COOKIE]);
    auth.audit('logout', '', {}, ctx.admin?.id);
    ctx.setCookie(SESSION_COOKIE, '', { ...cookie, maxAgeSec: 0 });
    return { ok: true };
  });

  app.router.post('/admin/api/logout-everywhere', ...auth.guard, (ctx) => {
    auth.signOutEverywhere(ctx.admin?.id ?? 0);
    for (const name of [SESSION_COOKIE, DEVICE_COOKIE]) ctx.setCookie(name, '', { ...cookie, maxAgeSec: 0 });
    return { ok: true };
  });

  app.router.get('/admin/api/me', auth.requireAdmin, (ctx) => ({
    admin: ctx.admin,
    csrf: ctx.session?.csrf,
    expiresAt: ctx.session?.expiresAt,
  }));

  app.router.post('/admin/api/password', ...auth.guard, async (ctx) => {
    const body = await ctx.readJson();
    await auth.changePassword(ctx.admin?.id ?? 0, body.currentPassword, body.newPassword, ctx.session?.tokenHash,
      ctx.cookies[DEVICE_COOKIE]);
    return { ok: true };
  });

  app.jobs.every('auth.cleanup', 60 * 60 * 1000, () => auth.deleteExpiredSessions());
}
