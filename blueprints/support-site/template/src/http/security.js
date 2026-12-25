// @ts-check
/**
 * Request-level security helpers (SPEC §9): response headers, cookies, client address, rate limiting, CSRF.
 * Everything here is a pure function or a small object with injected dependencies.
 */
import net from 'node:net';
import { HttpError, sha256, timingSafeEqualStr } from '../util.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

/** No inline scripts or styles, nothing from other origins. `data:` images are needed for inline SVG in the CSS. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Put the standard security headers on a response. The router calls this for every request.
 * @param {ServerResponse} res
 * @param {{ secure: boolean }} request
 */
export function applySecurityHeaders(res, { secure }) {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (secure) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Subdomains are left out on purpose: the owner's other sites may not support https.
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
}

/* ---------------------------------------------------------------------------------------------- cookies */

/**
 * @param {string | undefined} header value of the `Cookie` request header
 * @returns {Record<string, string>} no prototype; the first of duplicate names wins
 */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    const raw = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1');
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

/**
 * @typedef {object} CookieOptions
 * @property {number} [maxAgeSec]     0 deletes the cookie; without it the cookie ends with the browser session
 * @property {string} [path]          default `/`
 * @property {boolean} [secure]       pass whether the request came over https
 * @property {boolean} [httpOnly]     default true
 * @property {'Lax' | 'Strict' | 'None'} [sameSite] default `Lax`
 */

/**
 * @param {string} name
 * @param {string} value percent-encoded when necessary
 * @param {CookieOptions} [options]
 * @returns {string} value for a `Set-Cookie` header
 */
export function serializeCookie(name, value, options = {}) {
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) throw new TypeError('Invalid cookie name');
  const cookiePath = options.path ?? '/';
  if (!/^\/[^;\s]*$/.test(cookiePath)) throw new TypeError('Invalid cookie path');
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${cookiePath}`];
  if (options.maxAgeSec !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSec))}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  return parts.join('; ');
}

/**
 * Add a cookie to the response, keeping cookies set earlier (a second cookie of the same name replaces the first).
 * @param {ServerResponse} res
 * @param {string} name
 * @param {string} value
 * @param {CookieOptions} [options]
 */
export function setCookie(res, name, value, options) {
  const cookie = serializeCookie(name, value, options);
  const earlier = /** @type {string[]} */ ([res.getHeader('Set-Cookie') ?? []].flat()).map(String);
  res.setHeader('Set-Cookie', [...earlier.filter((c) => !c.startsWith(`${name}=`)), cookie]);
}

/* ------------------------------------------------------------------------------------- client address */

/**
 * @param {string} text address as found in a socket or a forwarding header
 * @returns {string} '' when it is not an IP
 */
function normalizeIp(text) {
  let ip = text.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.indexOf(':'));
  ip = ip.replace(/%.*$/, '').toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1];
  return net.isIP(ip) ? ip : '';
}

/** @param {string} ip @returns {boolean} loopback, private or link-local: a proxy of ours, never a visitor's address */
function isInternalIp(ip) {
  return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
    || ip === '::1' || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip);
}

/**
 * How far forwarding headers are believed (the TRUST_PROXY setting):
 *  - `false`: not at all; the address of the connection counts.
 *  - a number N (or `true` = 1): the site is behind proxies. `X-Forwarded-For` is read from the RIGHT, because entries
 *    further left are supplied by the visitor and can be forged to dodge rate limits. Internal addresses are proxies
 *    of ours and are skipped; the visitor is the Nth public address from the right. One proxy (Caddy, nginx, a
 *    Cloudflare tunnel) needs 1; hosts whose edge adds its own public address behind the visitor's (Fly.io, Railway)
 *    need 2.
 *  - a header name such as `fly-client-ip` or `cf-connecting-ip`: the host puts the visitor's address there.
 * @typedef {boolean | number | string} TrustProxy
 */

/**
 * Address of the visitor.
 * @param {IncomingMessage} req
 * @param {TrustProxy} trustProxy
 * @returns {string}
 */
export function clientIp(req, trustProxy) {
  const peer = normalizeIp(req.socket.remoteAddress ?? '');
  if (!trustProxy) return peer;
  if (typeof trustProxy === 'string') {
    const value = req.headers[trustProxy.toLowerCase()];
    return normalizeIp(String((Array.isArray(value) ? value[0] : value) ?? '').split(',')[0]) || peer;
  }
  const hops = trustProxy === true ? 1 : Math.max(1, Math.floor(trustProxy));
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map(normalizeIp).filter(Boolean);
  const visible = chain.filter((ip) => !isInternalIp(ip));
  return visible[Math.max(0, visible.length - hops)] ?? chain[0] ?? peer;
}

/**
 * @param {IncomingMessage} req
 * @param {TrustProxy} trustProxy
 * @returns {boolean} whether the visitor's connection uses https
 */
export function isHttps(req, trustProxy) {
  if (/** @type {any} */ (req.socket).encrypted === true) return true;
  if (!trustProxy) return false;
  return String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase() === 'https';
}

/**
 * Rate-limit key of an address. One IPv6 customer owns a whole /64 network, so single addresses would not limit them.
 * @param {string} ip
 */
export function ipRateKey(ip) {
  return networkKey(ip, 4);
}

/**
 * The same for everything that one IPv6 connection can own: homes and small companies get up to a /48 network, which
 * holds 65,536 networks of the size `ipRateKey` tells apart. An IPv4 address stands for itself.
 * @param {string} ip
 */
export function ipWideKey(ip) {
  return networkKey(ip, 3);
}

/** @param {string} ip @param {number} size how many of the eight groups of an IPv6 address name the network */
function networkKey(ip, size) {
  if (!net.isIPv6(ip)) return ip || 'unknown';
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  return `${groups.slice(0, size).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/${size * 16}`;
}

/** Rate-limit keys of requests, for code that gets the bare request. @type {WeakMap<IncomingMessage, string>} */
const addressKeys = new WeakMap();

/** @param {IncomingMessage} req @param {string} key result of `ipRateKey` for the visitor's address */
export function rememberAddressKey(req, key) {
  addressKeys.set(req, key);
}

/**
 * @param {IncomingMessage} req
 * @returns {string} the key the router found (it honours TRUST_PROXY), else that of the connection
 */
export function addressKeyOf(req) {
  return addressKeys.get(req) ?? ipRateKey(normalizeIp(req.socket.remoteAddress ?? ''));
}

/**
 * Irreversible fingerprint of an address for storage.
 * @param {string} ip
 * @param {string} salt secret and constant per installation; without it all IPv4 addresses could be tried
 */
export function hashIp(ip, salt) {
  return sha256(`${salt}|${ip}`).slice(0, 32);
}

/* -------------------------------------------------------------------------------------- rate limiting */

/**
 * @typedef {{ limit: number, windowMs: number }} RateRule
 * @typedef {{ allowed: boolean, remaining: number, retryAfterMs: number }} RateResult
 * @typedef {object} RateLimiter
 * @property {(key: string, rule: RateRule) => RateResult} hit   count one request; refused requests are not counted
 * @property {(key: string) => void} uncount                    take back the newest request that was counted
 * @property {(key: string) => void} reset
 * @property {number} size                                       number of keys in memory
 */

/**
 * Sliding-window limiter in memory. When `maxKeys` is reached the least recently used key is dropped, so a flood of
 * different addresses cannot exhaust the memory.
 * @param {{ clock?: { now(): number }, maxKeys?: number }} [options]
 * @returns {RateLimiter}
 */
export function createRateLimiter({ clock = Date, maxKeys = 20_000 } = {}) {
  /** @type {Map<string, number[]>} least recently used first; values are ascending times */
  const hits = new Map();
  return {
    hit(key, { limit, windowMs }) {
      const now = clock.now();
      const times = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      hits.delete(key);
      const allowed = times.length < limit;
      if (allowed) times.push(now);
      if (times.length > 0) hits.set(key, times);
      if (hits.size > maxKeys) hits.delete(/** @type {string} */ (hits.keys().next().value));
      return {
        allowed,
        remaining: Math.max(0, limit - times.length),
        retryAfterMs: allowed ? 0 : Math.max(1, (times[times.length - limit] ?? now) + windowMs - now),
      };
    },
    uncount(key) {
      hits.get(key)?.pop();
    },
    reset(key) {
      hits.delete(key);
    },
    get size() {
      return hits.size;
    },
  };
}

/** @param {number} retryAfterMs @param {string} [message] @returns {HttpError} 429 with `Retry-After` */
export function tooManyRequests(retryAfterMs, message = 'Too many requests. Please wait a moment and try again.') {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return new HttpError(429, message, { headers: { 'Retry-After': String(seconds) } });
}

/**
 * Router middleware: refuse with 429 when any key is over the limit.
 * @param {RateLimiter} limiter
 * @param {string} name groups the counters, e.g. `chat`
 * @param {RateRule} rule
 * @param {(ctx: import('./router.js').Context) => (string | null | undefined)[]} [keys]
 *   default: the client address. For "per visitor and per IP" return `[ctx.ipKey, visitorId]`
 * @returns {import('./router.js').Handler}
 */
export function rateLimit(limiter, name, rule, keys = (ctx) => [ctx.ipKey]) {
  return (ctx) => {
    for (const key of keys(ctx)) {
      if (!key) continue;
      const result = limiter.hit(`${name}:${key}`, rule);
      if (!result.allowed) throw tooManyRequests(result.retryAfterMs);
    }
  };
}

/* --------------------------------------------------------------------------------- cross-site requests */

/**
 * @param {IncomingMessage} req
 * @param {string | null | undefined} expected CSRF token of the session
 * @returns {boolean} whether the `X-CSRF-Token` header carries that token
 */
export function hasValidCsrfToken(req, expected) {
  const sent = req.headers['x-csrf-token'];
  return Boolean(expected) && timingSafeEqualStr(sent, expected);
}

/**
 * Whether a state-changing request can come from one of our own pages. Requests without browser headers (curl,
 * server-to-server) pass: they carry no cookies of a victim.
 * @param {IncomingMessage} req
 * @param {{ publicUrl?: string }} [options] own address; accepted too when a proxy rewrites the Host header
 */
export function isSameOrigin(req, options = {}) {
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string') return site === 'same-origin' || site === 'none';
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    const { host, origin: normalized } = new URL(origin);
    if (host === String(req.headers.host ?? '').toLowerCase()) return true;
    return options.publicUrl !== undefined && normalized === new URL(options.publicUrl).origin;
  } catch {
    return false; // `Origin: null` or garbage
  }
}
