// @ts-check
/** Protection that every request passes: response headers, cookies, the visitor's address, limits, and its origin. */
import { createHash, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { HttpError } from './errors.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('./settings.js').TrustProxy} TrustProxy */

/**
 * No inline scripts or styles, nothing from other sites, no frames. `data:` images allow small pictures in the CSS. The
 * last one makes the browser refuse `innerHTML` and the like, which would show markup that a stranger typed.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "object-src 'none'",
  "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
].join('; ');

/** @param {ServerResponse} res @param {boolean} secure whether the visitor uses https */
export function setSecurityHeaders(res, secure) {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (secure) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Without subdomains on purpose: other sites of the owner may not support https.
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
}

/* ---------------------------------------------------------------------------------------------- secrets */

/** @param {string} text @returns {string} what is stored in place of a session id */
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** Compare without telling by the time it takes where two texts differ. @param {unknown} a @param {unknown} b */
export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || b === '') return false;
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/* ---------------------------------------------------------------------------------------------- cookies */

/** @param {string | undefined} header @returns {Record<string, string>} without prototype; the first of a name wins */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    const name = part.slice(0, Math.max(0, at)).trim();
    if (!name || name in out) continue;
    const raw = part.slice(at + 1).trim();
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

/**
 * Value of a `Set-Cookie` header: always HttpOnly, SameSite=Lax and for the whole site.
 * @param {string} name @param {string} value
 * @param {{ secure: boolean, maxAgeSec?: number }} options `maxAgeSec` 0 deletes the cookie
 */
export function cookie(name, value, { secure, maxAgeSec }) {
  if (!/^[\w-]+$/.test(name)) throw new TypeError(`"${name}" cannot be the name of a cookie`);
  const age = maxAgeSec === undefined ? '' : `; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`;
  return `${name}=${encodeURIComponent(value)}; Path=/${age}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/* --------------------------------------------------------------------------------- address of the visitor */

/** @param {string} text from a socket or a forwarding header @returns {string} '' when it is no address */
function normalizeIp(text) {
  let ip = text.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.indexOf(':'));
  ip = ip.replace(/%.*$/, '').toLowerCase();
  ip = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)?.[1] ?? ip;
  return net.isIP(ip) ? ip : '';
}

/** Loopback, private or link-local: not an address of the internet. @param {string} ip */
export function isInternalIp(ip) {
  return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
    || ip === '::1' || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip);
}

/**
 * Forwarding headers are believed only as far as TRUST_PROXY says. Each proxy adds the address it was called from at
 * the right end of `X-Forwarded-For`, so the visitor is as many entries from the RIGHT as there are proxies. Everything
 * further left was sent by the visitor and can be invented. No entry is skipped, whatever it looks like: a visitor in
 * the same office has an internal address too, and skipping it would lead to an invented one.
 * @param {IncomingMessage} req @param {TrustProxy} trustProxy
 * @returns {string}
 */
export function clientIp(req, trustProxy) {
  const peer = normalizeIp(req.socket.remoteAddress ?? '');
  if (trustProxy === false) return peer;
  if (typeof trustProxy === 'string') {
    return normalizeIp(String(req.headers[trustProxy] ?? '').split(',')[0]) || peer;
  }
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',');
  return normalizeIp(chain[Math.max(0, chain.length - trustProxy)]) || peer;
}

/** @param {IncomingMessage} req @param {TrustProxy} trustProxy @returns {boolean} whether the visitor uses https */
export function isHttps(req, trustProxy) {
  if (trustProxy === false) return false;
  return String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase() === 'https';
}

/**
 * What a limit counts for an address. One customer with IPv6 owns a whole /64 network, so a limit for single
 * addresses would not limit anybody. Anything that is no IPv6 address stays as it is.
 * @param {string} ip @param {number} [bits] size of the IPv6 network
 */
export function networkOf(ip, bits = 64) {
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  return `${groups.slice(0, bits / 16).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/${bits}`;
}

/* ------------------------------------------------------------------------------------------------ limits */

/** @typedef {{ max: number, windowMs: number }} Rule */

/** One IPv6 connection can own a /48 network, which holds 65,536 of the usual size. It gets this many allowances. */
export const WIDE_SHARE = 3;

/** More addresses than this are not remembered: the one that was quiet for the longest time makes room. */
const MAX_KEYS = 20_000;

/** Counts events per key in a sliding window; the memory it needs is bounded. */
export class Counter {
  /** @type {Map<string, number[]>} least recently used first; ascending times */
  #hits = new Map();
  #now;
  #maxKeys;

  /** @param {() => number} now @param {number} [maxKeys] */
  constructor(now, maxKeys = MAX_KEYS) {
    this.#now = now;
    this.#maxKeys = maxKeys;
  }

  get size() {
    return this.#hits.size;
  }

  /** @param {string} key @param {Rule} rule @returns {number} 0 when counted, else milliseconds until there is room */
  hit(key, { max, windowMs }) {
    const now = this.#now();
    // A time in the future was written before the clock of the computer was set back; it could block for days.
    const times = (this.#hits.get(key) ?? []).filter((t) => t > now - windowMs && t <= now);
    this.#hits.delete(key);
    const full = times.length >= max;
    if (!full) times.push(now);
    this.#hits.set(key, times);
    if (this.#hits.size > this.#maxKeys) this.#hits.delete(String(this.#hits.keys().next().value));
    return full ? Math.max(1, times[times.length - max] + windowMs - now) : 0;
  }

  /** Take back the newest event. @param {string} key */
  undo(key) {
    this.#hits.get(key)?.pop();
  }

  /** @param {string} key */
  reset(key) {
    this.#hits.delete(key);
  }
}

/** @param {number} waitMs @param {string} [message] @returns {HttpError} 429 that says when to try again */
export function tooManyRequests(waitMs, message = 'Too many requests.') {
  const seconds = Math.max(1, Math.ceil(waitMs / 1000));
  const minutes = Math.ceil(seconds / 60);
  /** @param {number} n @param {string} unit */
  const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  const wait = seconds < 60 ? count(seconds, 'second') : count(minutes, 'minute');
  return new HttpError(429, `${message} Please try again in ${wait}.`, { headers: { 'Retry-After': String(seconds) } });
}

/**
 * @param {string} name @param {Rule} rule @param {() => number} now
 * @returns {(key?: string) => void} counts one event; throws HttpError 429 when `max` were counted within `windowMs`
 */
export function createLimit(name, { max, windowMs }, now) {
  if (!Number.isInteger(max) || max < 1 || !(windowMs > 0)) {
    throw new TypeError(`limiter('${name}', { max, windowMs }) needs a whole number max and a time in milliseconds`);
  }
  const counter = new Counter(now);
  return (key = 'everybody') => {
    const [near, wide] = [networkOf(String(key)), networkOf(String(key), 48)];
    let waitMs = counter.hit(near, { max, windowMs });
    if (waitMs === 0 && wide !== near) {
      waitMs = counter.hit(wide, { max: max * WIDE_SHARE, windowMs });
      if (waitMs > 0) counter.undo(near);
    }
    if (waitMs > 0) throw tooManyRequests(waitMs);
  };
}

/* ------------------------------------------------------------------------------- requests from other sites */

/**
 * Refuse a request that another website made the browser send. Programs send neither header; they are let through as
 * long as they bring no cookies, because then nobody's rights are used.
 * @param {IncomingMessage} req @param {string} publicUrl own address, for proxies that change the Host header
 * @throws {HttpError} 403
 */
export function requireOwnSite(req, publicUrl) {
  if (!isOwnSite(req, publicUrl)) throw new HttpError(403, 'This request did not come from a page of this site.');
}

/** @param {IncomingMessage} req @param {string} publicUrl */
function isOwnSite(req, publicUrl) {
  const site = req.headers['sec-fetch-site'];
  // Set by the browser itself; "none" is something the person did, such as sending a form again after a restart.
  if (site !== undefined) return site === 'same-origin' || site === 'none';
  const { origin } = req.headers;
  if (origin === undefined) return req.headers.cookie === undefined;
  if (!URL.canParse(origin)) return false; // `null`: a sandboxed frame or a local file
  const { host, origin: normalized } = new URL(origin);
  if (host === '') return false;
  return host === String(req.headers.host ?? '').toLowerCase()
    || (publicUrl !== '' && normalized === new URL(publicUrl).origin);
}

/**
 * Whether the person came here from a page of another site: by a link, a form or a script there. Typed addresses,
 * bookmarks and the site's own pages are no such request, and browsers that say nothing are let through.
 * @param {IncomingMessage} req
 */
export function isLinkedFromElsewhere(req) {
  return ['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site']));
}
