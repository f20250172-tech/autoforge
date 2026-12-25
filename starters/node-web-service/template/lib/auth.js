// @ts-check
/**
 * Sign-in for the owner: one account with a password. The cookie carries only a random session id, the database only
 * its hash. All routes here are registered when `createService` is called with `admin: true`.
 */
import { createHmac, randomBytes, randomInt, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { HttpError, validationError } from './errors.js';
import { reply } from './reply.js';
import { cookie, Counter, networkOf, sameSecret, sha256, tooManyRequests, WIDE_SHARE } from './security.js';
import { PASSWORD_MAX, PASSWORD_MIN } from './settings.js';

/** @typedef {import('./database.js').Database} Database */
/** @typedef {{ N: number, r: number, p: number }} Cost */
/** @typedef {{ tokenHash: string, csrf: string, expiresAt: number, renew: boolean }} Session */

const HOUR = 60 * 60 * 1000;
/** A session ends when it was not used for a week, and at the latest after a month. */
const SESSION_IDLE_MS = 7 * 24 * HOUR;
const SESSION_MAX_MS = 30 * 24 * HOUR;
/** Browsers in which the owner signed in before. Being known opens nothing; it only escapes the limits of strangers. */
const BROWSER_MS = 180 * 24 * HOUR;
const MAX_BROWSERS = 10;

/** OWASP-recommended strength that needs only 32 MB, so it fits the smallest servers. */
const COST = Object.freeze({ N: 2 ** 15, r: 8, p: 3 });

const MINUTE = 60_000;
const PER_ADDRESS = { max: 5, windowMs: MINUTE };
const PER_WIDE_NETWORK = { max: PER_ADDRESS.max * WIDE_SHARE, windowMs: MINUTE };
/**
 * From all unknown browsers together. Above it the password is under attack, and they share UNDER_ATTACK. So at most 40
 * passwords a minute are tried however many addresses take part, while a browser that is known goes on as usual:
 * nobody can keep the owner out by sending wrong passwords all the time. In a new browser during an attack the owner
 * has a way in as well: the password that `npm run reset-password` prints needs no limit (see `isGenerated`).
 */
const IN_TOTAL = { max: 30, windowMs: MINUTE };
const UNDER_ATTACK = { max: 10, windowMs: MINUTE };
/** From one known browser. Beyond it the browser counts like any other: a stolen cookie allows no endless guessing. */
const PER_BROWSER = { max: 10, windowMs: MINUTE };
/** Each check keeps a processor busy. One place is reserved for known browsers. */
const MAX_CHECKS = 4;
const BUSY_MS = 2000;
const TOO_MANY = 'Too many sign-in attempts. Use a browser in which you signed in before, or run '
  + '"npm run reset-password" on the computer of this service and sign in with the password it prints.';

/** Accents can be typed as one or two code points; NFKC makes them equal. @param {string} password */
const normal = (password) => password.normalize('NFKC');
/** @param {Cost} cost */
const limits = (cost) => ({ ...cost, maxmem: 256 * cost.N * cost.r });

/** @param {string} password @param {Buffer} salt @param {Cost} cost @returns {Promise<Buffer>} */
const derive = (password, salt, cost) => new Promise((resolve, reject) => {
  scrypt(normal(password), salt, 32, limits(cost), (err, key) => (err ? reject(err) : resolve(key)));
});

/** @param {Buffer} salt @param {Buffer} key @param {Cost} cost */
const stored = (salt, key, { N, r, p }) => (
  ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$'));

/** Only for the start of the program; it blocks everything else. @param {string} password @param {Cost} [cost] */
export function hashPasswordNow(password, cost = COST) {
  const salt = randomBytes(16);
  return stored(salt, scryptSync(normal(password), salt, 32, limits(cost)), cost);
}

/** @param {string} password @param {string} hash @returns {Promise<boolean>} */
async function isPassword(password, hash) {
  const [, N, r, p, salt, key] = hash.split('$');
  const expected = Buffer.from(key ?? '', 'base64url');
  if (expected.length !== 32) return false;
  const actual = await derive(password.slice(0, 1000), Buffer.from(salt, 'base64url'), { N: +N, r: +r, p: +p });
  return timingSafeEqual(actual, expected);
}

/** @returns {string} 20 characters without look-alikes, more than 100 bits */
export function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679';
  const group = () => Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}

/**
 * Set a generated password without knowing the old one, and sign everybody out.
 * @param {Database} db @param {string} password from `generatePassword` @param {number} now
 */
export function replacePassword(db, password, now) {
  const hash = hashPasswordNow(password);
  db.tx(() => {
    db.run('INSERT OR REPLACE INTO lib_account VALUES (1, ?, ?, ?)', hash, sha256(password), now);
    db.run('DELETE FROM lib_sessions');
    db.run('DELETE FROM lib_browsers');
  });
}

/**
 * @param {object} deps
 * @param {Database} deps.db
 * @param {() => number} deps.now
 * @param {string} deps.cookieSuffix  tells the cookies of several projects on one computer apart: they ignore the port
 * @param {Cost} [deps.cost] lowered by tests only
 */
export function createAuth({ db, now, cookieSuffix, cost = COST }) {
  const SESSION = `session_${cookieSuffix}`;
  const BROWSER = `browser_${cookieSuffix}`;
  const counter = new Counter(now);
  const running = { known: 0, others: 0 };

  const passwordHash = () => String(db.get('SELECT password_hash FROM lib_account')?.password_hash);

  /**
   * Whether this is the current password and was generated here. Such a password has more than 100 bits: nobody can
   * guess it, so its plain digest may be stored and compared at once, and no limit that strangers use up stands before
   * it.
   * @param {string} password
   */
  const isGenerated = (password) => (
    sameSecret(sha256(password.trim()), db.get('SELECT generated_digest FROM lib_account')?.generated_digest ?? ''));

  /** @param {string | undefined} token */
  const isKnownBrowser = (token) => Boolean(token) && db.get(
    'SELECT 1 AS yes FROM lib_browsers WHERE token_hash = ? AND last_used_at > ?',
    sha256(String(token)), now() - BROWSER_MS,
  ) !== undefined;

  /** @param {string | undefined} token @returns {string} value of the cookie */
  const rememberBrowser = (token) => {
    if (token && isKnownBrowser(token)) {
      db.run('UPDATE lib_browsers SET last_used_at = ? WHERE token_hash = ?', now(), sha256(token));
      return token;
    }
    const fresh = randomBytes(32).toString('base64url');
    db.run('INSERT INTO lib_browsers VALUES (?, ?, ?)', sha256(fresh), now(), now());
    db.run('DELETE FROM lib_browsers WHERE rowid NOT IN '
      + '(SELECT rowid FROM lib_browsers ORDER BY last_used_at DESC, rowid DESC LIMIT ?)', MAX_BROWSERS);
    return fresh;
  };

  /** @param {Record<string, string>} cookies of the browser that stays known */
  const forgetOtherBrowsers = (cookies) => (
    db.run('DELETE FROM lib_browsers WHERE token_hash <> ?', sha256(cookies[BROWSER] ?? '')));

  /** Not stored, so that nobody can take it from the database. @param {string} token */
  const csrfOf = (token) => createHmac('sha256', token).update('csrf').digest('base64url');

  /**
   * @param {Record<string, string>} cookies
   * @returns {Session | null}
   */
  const readSession = (cookies) => {
    const token = cookies[SESSION];
    if (!token || token.length > 100) return null;
    const row = db.get('SELECT * FROM lib_sessions WHERE token_hash = ? AND expires_at > ?', sha256(token), now());
    if (!row) return null;
    const session = { tokenHash: row.token_hash, csrf: csrfOf(token), expiresAt: row.expires_at, renew: false };
    if (now() - row.last_used_at > HOUR) {
      session.expiresAt = Math.min(now() + SESSION_IDLE_MS, row.created_at + SESSION_MAX_MS);
      session.renew = true;
      db.run('UPDATE lib_sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?', now(), session.expiresAt,
        row.token_hash);
    }
    return session;
  };

  /** @param {string} token @param {number} expiresAt @param {boolean} secure */
  const sessionCookie = (token, expiresAt, secure) => (
    cookie(SESSION, token, { secure, maxAgeSec: (expiresAt - now()) / 1000 }));

  /**
   * Count an attempt before the password is looked at.
   * @param {string} ip @param {string | undefined} browser
   * @returns {{ known: boolean, forgive: () => void }} `forgive` takes the attempt back
   */
  const admit = (ip, browser) => {
    const browserKey = `browser:${sha256(browser ?? '')}`;
    const known = isKnownBrowser(browser) && counter.hit(browserKey, PER_BROWSER) === 0;
    // Whoever is turned away here did not get to try a password, so nothing may stay counted.
    if (running.known + running.others >= MAX_CHECKS || (!known && running.others >= MAX_CHECKS - 1)) {
      if (known) counter.undo(browserKey);
      throw tooManyRequests(BUSY_MS, 'Several sign-ins are being checked at the moment.');
    }
    if (known) return { known, forgive: () => counter.reset(browserKey) };

    const address = `address:${networkOf(ip)}`;
    const network = `network:${networkOf(ip, 48)}`;
    const wait = counter.hit(address, PER_ADDRESS);
    if (wait > 0) throw tooManyRequests(wait, TOO_MANY);
    /** @type {string[]} */
    const counted = [address];
    /** @param {string} key @param {import('./security.js').Rule} rule */
    const count = (key, rule) => {
      const waitMs = counter.hit(key, rule);
      if (waitMs === 0) counted.push(key);
      return waitMs;
    };
    let waitMs = count(network, PER_WIDE_NETWORK);
    if (waitMs === 0 && count('total', IN_TOTAL) > 0) waitMs = count('attack', UNDER_ATTACK);
    // The attempts of others stay counted: a sign-in of the owner must not give an attacker a fresh start.
    const forgive = () => counted.forEach((key) => counter.undo(key));
    if (waitMs > 0) {
      forgive();
      throw tooManyRequests(waitMs, TOO_MANY);
    }
    return { known, forgive };
  };

  /** @param {{ body: Record<string, any>, ip: string, secure: boolean, cookies: Record<string, string> }} request */
  const login = async ({ body, ip, secure, cookies }) => {
    const { password } = body;
    if (typeof password !== 'string' || password === '') {
      throw validationError({ password: 'Please enter your password.' });
    }
    const hash = passwordHash();
    let correct = isGenerated(password);
    let forgive = () => {};
    if (!correct) {
      const attempt = admit(ip, cookies[BROWSER]);
      const group = attempt.known ? 'known' : 'others';
      forgive = attempt.forgive;
      running[group]++;
      try {
        correct = await isPassword(password, hash);
      } finally {
        running[group]--;
      }
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now() + SESSION_IDLE_MS;
    const browser = correct ? db.tx(() => {
      // The check took a moment. A password that was replaced meanwhile must not open a session any more.
      if (passwordHash() !== hash) return null;
      db.run('DELETE FROM lib_sessions WHERE expires_at <= ? OR token_hash = ?', now(), sha256(cookies[SESSION] ?? ''));
      db.run('INSERT INTO lib_sessions VALUES (?, ?, ?, ?)', sha256(token), now(), now(), expiresAt);
      db.run('UPDATE lib_account SET first_login_at = ? WHERE first_login_at IS NULL', now());
      return rememberBrowser(cookies[BROWSER]);
    }) : null;
    if (browser === null) throw new HttpError(401, 'This password is not correct.');
    forgive();
    return reply(200, { signedIn: true, csrf: csrfOf(token), expiresAt }, {
      'Set-Cookie': [
        sessionCookie(token, expiresAt, secure),
        cookie(BROWSER, browser, { secure, maxAgeSec: BROWSER_MS / 1000 }),
      ],
    });
  };

  /** @param {{ body: any, secure: boolean, cookies: Record<string, string>, session: Session }} request */
  const logout = ({ body, secure, cookies, session }) => {
    const everywhere = body.everywhere === true;
    db.tx(() => {
      db.run('DELETE FROM lib_sessions WHERE token_hash = ? OR ?', session.tokenHash, everywhere);
      // This browser stays known, or the owner could lose the way in while strangers use up all attempts.
      if (everywhere) forgetOtherBrowsers(cookies);
    });
    return reply(200, { signedIn: false }, { 'Set-Cookie': cookie(SESSION, '', { secure, maxAgeSec: 0 }) });
  };

  /** @param {{ body: Record<string, any>, cookies: Record<string, string>, session: Session }} request */
  const changePassword = async ({ body, cookies, session }) => {
    const { currentPassword, newPassword } = body;
    const length = typeof newPassword === 'string' && newPassword.trim() !== '' ? [...newPassword].length : 0;
    if (length < PASSWORD_MIN || length > PASSWORD_MAX) {
      throw validationError({ newPassword: `Please use ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.` });
    }
    const wait = counter.hit('password', PER_ADDRESS);
    if (wait > 0) throw tooManyRequests(wait);
    const wrong = () => validationError({ currentPassword: 'The current password is not correct.' });
    const hash = passwordHash();
    if (typeof currentPassword !== 'string' || !(await isPassword(currentPassword, hash))) throw wrong();
    const salt = randomBytes(16);
    const next = stored(salt, await derive(newPassword, salt, cost), cost);
    db.tx(() => {
      // Changed by somebody else during the slow steps: the later request does not know the new password.
      if (passwordHash() !== hash) throw wrong();
      db.run('UPDATE lib_account SET password_hash = ?, generated_digest = NULL', next);
      db.run('DELETE FROM lib_sessions WHERE token_hash <> ?', session.tokenHash);
      forgetOtherBrowsers(cookies);
    });
    counter.reset('password');
    return { changed: true };
  };

  return {
    readSession,
    login,
    logout,
    changePassword,

    /**
     * The cookie of a session that was extended.
     * @param {Record<string, string>} cookies @param {Session} session @param {boolean} secure
     */
    renewedCookie: (cookies, session, secure) => sessionCookie(cookies[SESSION], session.expiresAt, secure),

    /** @param {import('node:http').IncomingMessage} req @param {Session} session @throws {HttpError} 403 */
    requireToken(req, session) {
      if (!sameSecret(req.headers['x-csrf-token'], session.csrf)) {
        throw new HttpError(403, 'Your sign-in has changed. Please load the page again.', { code: 'csrf' });
      }
    },

    /**
     * The password of a new installation. It is set again at every start until somebody has signed in: a password that
     * was printed once, for example during an automatic check, may never have been seen by a person.
     * @param {string} chosen ADMIN_PASSWORD, or ''
     * @returns {string | null} a generated password that has to be shown to the owner
     */
    prepareAccount(chosen) {
      if (db.get('SELECT 1 AS yes FROM lib_account WHERE first_login_at IS NOT NULL')) return null;
      const password = chosen || generatePassword();
      const hash = hashPasswordNow(password, cost);
      db.run('INSERT OR REPLACE INTO lib_account VALUES (1, ?, ?, NULL)', hash, chosen ? null : sha256(password));
      return chosen ? null : password;
    },
  };
}
