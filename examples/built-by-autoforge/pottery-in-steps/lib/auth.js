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
 * passwords a minute are tried however many addresses take part. The owner has a way in all the same: a known browser
 * has only its own limit, and the link that `npm run reset-password` prints has none. An owner in a new browser without
 * that link shares the 10 attempts with the attacker, and may never get one.
 */
const IN_TOTAL = { max: 30, windowMs: MINUTE };
const UNDER_ATTACK = { max: 10, windowMs: MINUTE };
/** The only limit of a known browser, whatever address it uses. A copied cookie allows no endless guessing either. */
const PER_BROWSER = { max: 10, windowMs: MINUTE };
/** Each check keeps a processor busy. One place is reserved for known browsers. */
const MAX_CHECKS = 4;
const BUSY_MS = 2000;
/** A one-time sign-in link is valid this long. */
export const LINK_MS = 15 * MINUTE;
/** Used and expired links are remembered this long, to tell the owner what is wrong with one. */
const LINK_KEEP_MS = 7 * 24 * HOUR;

const COMMAND = 'on the computer of this service run "npm run reset-password" and open the link it prints.';
const KNOWN = 'use a browser in which you signed in before';
const REFUSED = {
  unknown: `Too many sign-in attempts from browsers this site does not know. You can ${KNOWN}, or ${COMMAND}`,
  address: `Too many sign-in attempts from your internet connection. You can also ${KNOWN}, or ${COMMAND}`,
  browser: `Too many wrong passwords in this browser. You can also ${COMMAND}`,
};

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

/** @param {string} password @param {string} hash @returns {Promise<boolean>} false for a damaged hash as well */
async function isPassword(password, hash) {
  const parts = /^scrypt\$(\d{1,8})\$(\d{1,2})\$(\d{1,2})\$([\w-]{16,128})\$([\w-]{43})$/.exec(hash);
  if (!parts) return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  try {
    const actual = await derive(password.slice(0, 1000), Buffer.from(parts[4], 'base64url'), { N, r, p });
    return timingSafeEqual(actual, Buffer.from(parts[5], 'base64url'));
  } catch {
    return false; // impossible numbers
  }
}

/** @returns {string} 20 characters without look-alikes, more than 100 bits */
export function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679';
  const group = () => Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}

/**
 * For the command line: a new password without knowing the old one, everybody signed out, no browser known any more,
 * and a link that signs in once.
 * @param {Database} db @param {number} now @param {Cost} [cost] @returns {{ password: string, token: string }}
 */
export function resetAccount(db, now, cost) {
  const [password, token] = [generatePassword(), randomBytes(32).toString('base64url')];
  const hash = hashPasswordNow(password, cost);
  db.tx(() => {
    db.run('INSERT OR REPLACE INTO lib_account (id, password_hash, generated) VALUES (1, ?, 1)', hash);
    db.run('DELETE FROM lib_sessions');
    db.run('DELETE FROM lib_browsers');
    db.run('DELETE FROM lib_links WHERE expires_at <= ?', now - LINK_KEEP_MS);
    db.run('UPDATE lib_links SET expires_at = min(expires_at, ?)', now);
    db.run('INSERT INTO lib_links (token_hash, created_at, expires_at) VALUES (?, ?, ?)', sha256(token), now,
      now + LINK_MS);
  });
  return { password, token };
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

  /** The password that this program made is still in use: it is in a log, so the owner should choose another one. */
  const isGenerated = () => db.get('SELECT generated FROM lib_account')?.generated === 1;

  /** The generated password is copied from a console, often with a space or line break. @param {string} password */
  const asCopied = (password) => (isGenerated() ? password.trim() : password);

  /** @param {string | undefined} token */
  const isKnownBrowser = (token) => Boolean(token) && String(token).length <= 100 && db.get(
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

  /** All but the one in which the owner is doing this. @param {Record<string, string>} cookies @returns {string} */
  const forgetOtherBrowsers = (cookies) => {
    const kept = rememberBrowser(cookies[BROWSER]);
    db.run('DELETE FROM lib_browsers WHERE token_hash <> ?', sha256(kept));
    return kept;
  };

  /** @param {string} token @param {boolean} secure */
  const browserCookie = (token, secure) => cookie(BROWSER, token, { secure, maxAgeSec: BROWSER_MS / 1000 });

  /** Whoever changes the password or signs out everywhere wants no other way in to stay open. */
  const endLinks = () => db.run('UPDATE lib_links SET expires_at = min(expires_at, ?)', now());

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
   * Count one attempt of an unknown browser.
   * @param {string} ip @returns {() => void} takes the attempt back @throws {HttpError} 429
   */
  const countUnknown = (ip) => {
    /** @type {string[]} */
    const counted = [];
    /** @param {string} key @param {import('./security.js').Rule} rule */
    const count = (key, rule) => {
      const waitMs = counter.hit(key, rule);
      if (waitMs === 0) counted.push(key);
      return waitMs;
    };
    // The attempts of others stay counted: a sign-in of the owner must not give an attacker a fresh start.
    const forgive = () => counted.forEach((key) => counter.undo(key));
    let message = REFUSED.address;
    let waitMs = count(`address:${networkOf(ip)}`, PER_ADDRESS)
      || count(`network:${networkOf(ip, 48)}`, PER_WIDE_NETWORK);
    if (waitMs === 0 && count('total', IN_TOTAL) > 0) {
      message = REFUSED.unknown;
      waitMs = count('attack', UNDER_ATTACK);
    }
    if (waitMs === 0) return forgive;
    forgive(); // nothing was tried, and there may be room in a moment
    throw tooManyRequests(waitMs, message);
  };

  /**
   * After the proof, whichever it was. Call it inside a transaction.
   * @param {Record<string, string>} cookies @param {boolean} secure
   */
  const openSession = (cookies, secure) => {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now() + SESSION_IDLE_MS;
    db.run('DELETE FROM lib_sessions WHERE expires_at <= ? OR token_hash = ?', now(), sha256(cookies[SESSION] ?? ''));
    db.run('INSERT INTO lib_sessions VALUES (?, ?, ?, ?)', sha256(token), now(), now(), expiresAt);
    const browser = rememberBrowser(cookies[BROWSER]);
    return reply(200, { signedIn: true, csrf: csrfOf(token), expiresAt, generated: isGenerated() }, {
      'Set-Cookie': [sessionCookie(token, expiresAt, secure), browserCookie(browser, secure)],
    });
  };

  /** @typedef {{ body: Record<string, any>, ip: string, secure: boolean, cookies: Record<string, string> }} Attempt */

  /** @param {Attempt} request */
  const login = async ({ body, ip, secure, cookies }) => {
    const { password } = body;
    if (typeof password !== 'string' || password === '') {
      throw validationError({ password: 'Please enter your password.' });
    }
    const hash = passwordHash();
    const known = isKnownBrowser(cookies[BROWSER]);
    // Before anything is counted: whoever is turned away here did not get to try a password.
    if (running.known + running.others >= MAX_CHECKS || (!known && running.others >= MAX_CHECKS - 1)) {
      throw tooManyRequests(BUSY_MS, 'Several sign-ins are being checked at the moment.');
    }
    let forgive = () => {};
    if (known) {
      // Its own limit and no other: an attacker behind the same address must not turn the owner away.
      const key = `browser:${sha256(cookies[BROWSER])}`;
      const waitMs = counter.hit(key, PER_BROWSER);
      if (waitMs > 0) throw tooManyRequests(waitMs, REFUSED.browser);
      forgive = () => counter.reset(key);
    } else forgive = countUnknown(ip);

    const group = known ? 'known' : 'others';
    running[group]++;
    let correct = false;
    try {
      correct = await isPassword(asCopied(password), hash);
    } finally {
      running[group]--;
    }
    // The check took a moment. A password that was replaced meanwhile must not open a session any more.
    const answer = correct ? db.tx(() => (passwordHash() === hash ? openSession(cookies, secure) : null)) : null;
    if (!answer) throw new HttpError(401, 'This password is not correct.');
    forgive();
    return answer;
  };

  /** The one-time link of `npm run reset-password`. @param {Attempt} request */
  const loginWithLink = ({ body, ip, secure, cookies }) => {
    const { token } = body;
    const id = typeof token === 'string' && token !== '' && token.length <= 100 ? sha256(token) : '';
    const link = db.get('SELECT used_at FROM lib_links WHERE token_hash = ?', id);
    // The right link comes first: no limit that strangers can use up may stand before it.
    const answer = link && db.tx(() => {
      const taken = db.run('UPDATE lib_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL '
        + 'AND expires_at > ?', now(), id, now());
      return taken.changes === 0 ? null : openSession(cookies, secure);
    });
    if (answer) return answer;
    countUnknown(ip);
    const what = link?.used_at ? 'was used already' : link ? 'has expired' : 'is not valid';
    throw new HttpError(400, `This sign-in link ${what}. Sign in with your password, or run "npm run reset-password" `
      + 'again: it prints a new link.', { code: 'bad_link' });
  };

  /** @param {{ body: any, secure: boolean, cookies: Record<string, string>, session: Session }} request */
  const logout = ({ body, secure, cookies, session }) => {
    const everywhere = body.everywhere === true;
    const ended = cookie(SESSION, '', { secure, maxAgeSec: 0 });
    const set = db.tx(() => {
      db.run('DELETE FROM lib_sessions WHERE token_hash = ? OR ?', session.tokenHash, everywhere);
      if (!everywhere) return [ended];
      endLinks();
      // This browser stays known, or the owner could lose the way in while strangers use up all attempts.
      return [ended, browserCookie(forgetOtherBrowsers(cookies), secure)];
    });
    return reply(200, { signedIn: false }, { 'Set-Cookie': set });
  };

  /** @param {Omit<Attempt, 'ip'> & { session: Session }} request */
  const changePassword = async ({ body, secure, cookies, session }) => {
    const { currentPassword, newPassword } = body;
    const length = typeof newPassword === 'string' && newPassword.trim() !== '' ? [...newPassword].length : 0;
    if (length < PASSWORD_MIN || length > PASSWORD_MAX) {
      throw validationError({ newPassword: `Please use ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.` });
    }
    const wait = counter.hit('password', PER_ADDRESS);
    if (wait > 0) throw tooManyRequests(wait);
    const wrong = () => validationError({ currentPassword: 'The current password is not correct.' });
    const hash = passwordHash();
    if (typeof currentPassword !== 'string' || !(await isPassword(asCopied(currentPassword), hash))) throw wrong();
    const salt = randomBytes(16);
    const next = stored(salt, await derive(newPassword, salt, cost), cost);
    const browser = db.tx(() => {
      // Changed by somebody else during the slow steps: the later request does not know the new password.
      if (passwordHash() !== hash) throw wrong();
      db.run('UPDATE lib_account SET password_hash = ?, generated = 0', next);
      db.run('DELETE FROM lib_sessions WHERE token_hash <> ?', session.tokenHash);
      endLinks();
      return forgetOtherBrowsers(cookies);
    });
    counter.reset('password');
    return reply(200, { changed: true }, { 'Set-Cookie': browserCookie(browser, secure) });
  };

  return {
    readSession,
    login,
    loginWithLink,
    logout,
    changePassword,

    /** @param {{ session: Session }} request */
    me: ({ session }) => (
      { signedIn: true, csrf: session.csrf, expiresAt: session.expiresAt, generated: isGenerated() }),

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
     * The first password of a data folder. It is made once: a later start, also one of a second copy, never changes it.
     * @param {string} chosen ADMIN_PASSWORD, or ''
     * @returns {{ created: boolean, generated: string | null }} `created`: false when there was a password already;
     *   `generated`: a password that has to be shown to the owner now
     */
    prepareAccount(chosen) {
      if (db.get('SELECT 1 AS yes FROM lib_account')) return { created: false, generated: null };
      const password = chosen || generatePassword();
      // Another process may be faster while the hash is computed.
      const { changes } = db.run('INSERT INTO lib_account (id, password_hash, generated) VALUES (1, ?, ?) '
        + 'ON CONFLICT DO NOTHING', hashPasswordNow(password, cost), !chosen);
      return { created: changes > 0, generated: chosen || changes === 0 ? null : password };
    },
  };
}
