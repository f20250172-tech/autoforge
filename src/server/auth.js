// @ts-check
/**
 * Access control of the dashboard (docs/API.md "Access control"): the permanent token, the sessions of signed-in
 * browsers, and the Host and Origin checks that keep web pages in the same browser away from the API.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, PolicyError, errorMessage } from '../core/errors.js';
import { SESSION_MS } from './sessions.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */

export const COOKIE_NAME = 'forge_session';
const TOKEN_FILE = 'dashboard.token';
const TOKEN_BYTES = 32;
/** 32 random bytes in base64url. Anything else in the file was damaged or typed by hand and may be guessable. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];

/**
 * The dashboard token: read from `<home>/dashboard.token`, created there when it is missing or unusable.
 * @param {string} home
 * @returns {string}
 */
export function loadToken(home) {
  const file = path.join(home, TOKEN_FILE);
  try {
    return readToken(file) ?? createToken(file);
  } catch (err) {
    throw new ConfigError(
      `Cannot use the sign-in file ${file}: ${errorMessage(err)}. Make it and its folder writable and try again.`,
      { file },
    );
  }
}

/** @param {string} file @returns {string | undefined} */
function readToken(file) {
  /** @type {string} */
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').trim();
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return undefined;
    throw err;
  }
  if (!TOKEN.test(text)) return undefined;
  // A copied or restored file may have become readable for others. (Windows has no such mode bits.)
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
  return text;
}

/** @param {string} file @returns {string} */
function createToken(file) {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  // Renamed into place, so that nobody ever reads half a token.
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, `${token}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return token;
}

/**
 * @param {{ token: string, sessions: import('./sessions.js').Sessions, getAllowedHosts: () => unknown }} deps
 *   `getAllowedHosts` returns the setting `server.allowedHosts`; it is read for every request, so a change applies at
 *   once
 */
export function createAuth({ token, sessions, getAllowedHosts }) {
  const expected = digest(token);

  /** Digests have equal length and take equal time to compare, whatever was sent. @param {string} given */
  const isToken = (given) => timingSafeEqual(digest(given), expected);

  return {
    isToken,

    /** Blocks DNS rebinding: a foreign name that resolves to this computer. @param {IncomingMessage} req */
    checkHost(req) {
      const host = parseHost(req.headers.host);
      if (host && (LOOPBACK.includes(host.name) || isListed(host, getAllowedHosts()))) return;
      throw new PolicyError(
        'This address is not allowed for the dashboard. Open it as http://127.0.0.1 or http://localhost, or add the '
          + 'name to the setting server.allowedHosts.',
      );
    },

    /**
     * Blocks requests that change state when another website sends them. Browsers always say where such a request
     * comes from; programs such as curl send no Origin and need the token anyway.
     * @param {IncomingMessage} req
     */
    checkOrigin(req) {
      const { origin } = req.headers;
      if (req.method === 'GET' || req.method === 'HEAD' || origin === undefined) return;
      const host = String(req.headers.host).toLowerCase();
      // https only for listed hosts: there it is a proxy in front of this server that speaks TLS.
      const isProxied = !LOOPBACK.includes(parseHost(host)?.name ?? '');
      if (origin.toLowerCase() === `http://${host}`) return;
      if (isProxied && origin.toLowerCase() === `https://${host}`) return;
      throw new PolicyError('This request came from another website and was refused.');
    },

    /**
     * Who sent the request: a program with the token, or a browser with a session.
     * @param {IncomingMessage} req
     * @returns {{ session?: string, cookie?: string } | undefined} undefined when not signed in; `cookie` is a
     *   Set-Cookie header that keeps the browser signed in for longer
     */
    identify(req) {
      const bearer = /^Bearer +(\S+) *$/i.exec(req.headers.authorization ?? '');
      if (bearer && isToken(bearer[1])) return {};
      // Cookies are shared by all ports of a host, so a built project may have set one with the same name.
      for (const id of cookieValues(req.headers.cookie, COOKIE_NAME)) {
        const session = sessions.use(id);
        if (session) return { session: id, ...(session.isRenewed ? { cookie: cookieFor(id) } : {}) };
      }
      return undefined;
    },

    /** Start a session. @returns {string} the Set-Cookie header that signs the browser in */
    signIn: () => cookieFor(sessions.start()),

    /** End a session. @param {string} id @returns {string} the Set-Cookie header that makes the browser forget it */
    signOut(id) {
      sessions.end(id);
      return cookieFor('', 0);
    },
  };
}

/** @typedef {ReturnType<typeof createAuth>} Auth */

/** @param {string} id @param {number} [maxAgeMs] */
function cookieFor(id, maxAgeMs = SESSION_MS) {
  return `${COOKIE_NAME}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeMs / 1000}`;
}

/** @param {string} text */
function digest(text) {
  return createHash('sha256').update(text).digest();
}

/**
 * @param {string | undefined} header
 * @returns {{ name: string, full: string } | undefined} lower case; `name` has neither port nor brackets
 */
function parseHost(header) {
  const match = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]+))(?::\d{1,5})?$/i.exec(header ?? '');
  return match ? { name: (match[1] ?? match[2]).toLowerCase(), full: match[0].toLowerCase() } : undefined;
}

/** @param {{ name: string, full: string }} host @param {unknown} allowed */
function isListed({ name, full }, allowed) {
  if (!Array.isArray(allowed)) return false;
  return allowed.some((entry) => {
    if (typeof entry !== 'string') return false;
    const wanted = entry.trim().toLowerCase();
    return wanted === full || wanted.replace(/^\[(.*)\]$/, '$1') === name;
  });
}

/** @param {string | undefined} header @param {string} name @returns {string[]} */
function cookieValues(header, name) {
  return (header ?? '').split(';').map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${name}=`))
    .map((pair) => pair.slice(name.length + 1));
}
