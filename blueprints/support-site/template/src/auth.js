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
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** OWASP-recommended strength that needs only 32 MB, so it also fits the smallest free hosts. */
const DEFAULT_COST = Object.freeze({ N: 2 ** 15, r: 8, p: 3 });
const KEY_BYTES = 32;

const LOGIN_PER_ADDRESS = { limit: 5, windowMs: 60_000 };
/** Failures only, from all addresses together: above it, guessing from many addresses is slowed down. */
const LOGIN_PER_USER = { limit: 30, windowMs: 60_000 };
/**
 * What each address may still do while a user name is above that limit. Never nothing: otherwise anybody could keep the
 * owner out by sending wrong passwords all the time.
 */
const LOGIN_UNDER_ATTACK = { limit: 1, windowMs: 60_000 };
const TOO_MANY_LOGINS = 'Too many sign-in attempts. Please wait a minute.';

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
 * @property {(input: { username: unknown, password: unknown, ipKey: string, ua?: string }) =>
 *   Promise<{ token: string, session: Session }>} login      throws HttpError 400, 401 or 429
 * @property {(adminId: number, ua?: string) => { token: string, session: Session }} createSession
 * @property {(token: string | undefined) => Session | null} verifySession
 * @property {(token: string | undefined) => void} destroySession
 * @property {() => number} deleteExpiredSessions
 * @property {(adminId: number, current: unknown, next: unknown, keepTokenHash?: string) =>
 *   Promise<void>} changePassword
 *   signs out all other sessions of the admin; throws HttpError 400 or 429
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

    async login({ username, password, ipKey, ua }) {
      if (typeof username !== 'string' || typeof password !== 'string' || username.trim() === '' || password === '') {
        throw validationError({
          ...(typeof username === 'string' && username.trim() ? {} : { username: 'Please enter your user name.' }),
          ...(typeof password === 'string' && password ? {} : { password: 'Please enter your password.' }),
        });
      }
      const addressKey = `login:${ipKey}`;
      const userKey = `login-user:${sha256(username.trim().toLowerCase())}`;
      const reservedKey = `${userKey}:${ipKey}`;
      const attempt = limiter.hit(addressKey, LOGIN_PER_ADDRESS);
      if (!attempt.allowed) throw tooManyRequests(attempt.retryAfterMs, TOO_MANY_LOGINS);
      if (!limiter.hit(userKey, LOGIN_PER_USER).allowed) {
        const reserved = limiter.hit(reservedKey, LOGIN_UNDER_ATTACK);
        if (!reserved.allowed) throw tooManyRequests(reserved.retryAfterMs, TOO_MANY_LOGINS);
      }

      const row = username.length <= 64
        ? db.get('SELECT id, username, password_hash FROM admin_users WHERE username = ?', username.trim())
        : undefined;
      // An unknown name costs the same time as a wrong password, so names cannot be discovered by measuring.
      decoyHash ??= hashPassword(randomToken(), cost);
      const correct = await verifyPassword(password.slice(0, 1000), row?.password_hash ?? await decoyHash);
      const signedIn = row && correct ? db.tx(() => {
        // The check takes a moment. A password that was replaced meanwhile must not open a session any more: the
        // change has already signed everybody else out.
        if (!hasPasswordHash(row.id, row.password_hash)) return null;
        const created = createSession(row.id, ua);
        db.run('UPDATE admin_users SET last_login_at = ? WHERE id = ?', clock.now(), row.id);
        audit('login', row.username, {}, row.id);
        return created;
      }) : null;
      if (!signedIn) {
        // The typed name is not recorded when unknown: people paste their password into the wrong field.
        audit('login.failed', row?.username ?? '(unknown user)');
        throw new HttpError(401, 'The user name or password is not correct.', { code: 'invalid_credentials' });
      }
      for (const key of [addressKey, userKey, reservedKey]) limiter.reset(key);
      return signedIn;
    },

    createSession,
    verifySession,
    destroySession(token) {
      if (token) db.run('DELETE FROM admin_sessions WHERE token_hash = ?', sha256(token));
    },
    deleteExpiredSessions: () => db.run('DELETE FROM admin_sessions WHERE expires_at <= ?', clock.now()).changes,

    async changePassword(adminId, current, next, keepTokenHash = '') {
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
    const { token, session } = await auth.login({
      username: body.username,
      password: body.password,
      ipKey: ctx.ipKey,
      ua: String(ctx.req.headers['user-agent'] ?? ''),
    });
    auth.destroySession(ctx.cookies[SESSION_COOKIE]);
    const maxAgeSec = clamp((session.expiresAt - app.clock.now()) / 1000, 0, SESSION_MS / 1000);
    ctx.setCookie(SESSION_COOKIE, token, { ...cookie, maxAgeSec });
    return publicSession(session);
  });

  app.router.post('/admin/api/logout', ...auth.guard, (ctx) => {
    auth.destroySession(ctx.cookies[SESSION_COOKIE]);
    auth.audit('logout', '', {}, ctx.admin?.id);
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
    await auth.changePassword(ctx.admin?.id ?? 0, body.currentPassword, body.newPassword, ctx.session?.tokenHash);
    return { ok: true };
  });

  app.jobs.every('auth.cleanup', 60 * 60 * 1000, () => auth.deleteExpiredSessions());
}
