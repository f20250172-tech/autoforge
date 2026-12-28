// @ts-check
/**
 * Guard for outbound requests made on behalf of models, workflows and web research: only http(s), and — unless
 * explicitly allowed — never loopback, private, link-local or metadata addresses (server-side request forgery).
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { PolicyError } from './errors.js';

/**
 * Expand an IPv6 literal (any valid spelling, including an embedded dotted IPv4 tail) to its 16 bytes.
 * @param {string} ip
 * @returns {number[] | null}
 */
function ipv6Bytes(ip) {
  let text = ip.toLowerCase().replace(/%.*$/, '');
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    text = text.slice(0, v4.index) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  /** @type {number[]} */
  const bytes = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
}

/**
 * @param {string} ip an IPv4 or IPv6 literal
 * @returns {boolean} true when the address is not publicly routable (unparseable input counts as private)
 */
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  if (!net.isIPv6(ip)) return true;
  const bytes = ipv6Bytes(ip);
  if (!bytes) return true;
  /** @param {number} offset */
  const embedded = (offset) => bytes.slice(offset, offset + 4).join('.');
  const zeroPrefix = (/** @type {number} */ n) => bytes.slice(0, n).every((x) => x === 0);
  // Every way an IPv4 address can hide inside an IPv6 one is judged by the IPv4 rules.
  if (zeroPrefix(10) && bytes[10] === 0xff && bytes[11] === 0xff) return isPrivateAddress(embedded(12)); // ::ffff:a.b.c.d (mapped)
  if (zeroPrefix(12)) return true; // ::, ::1 and IPv4-compatible ::a.b.c.d (deprecated; never public)
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) return isPrivateAddress(embedded(12)); // 64:ff9b::/96 NAT64
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isPrivateAddress(embedded(2)); // 2002::/16 6to4
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true; // 2001::/32 Teredo
  const first = bytes[0];
  return (
    (first & 0xfe) === 0xfc || // fc00::/7 unique local
    (first === 0xfe && (bytes[1] & 0xc0) === 0x80) || // fe80::/10 link-local
    (first === 0xfe && (bytes[1] & 0xc0) === 0xc0) || // fec0::/10 site-local (deprecated)
    first === 0xff // multicast
  );
}

/**
 * An address that a request can be sent to: http or https, and without a name and password in it.
 * @param {string} urlString
 * @returns {URL}
 * @throws {PolicyError}
 */
export function parseWebUrl(urlString) {
  if (!URL.canParse(urlString)) throw new PolicyError(`"${String(urlString).slice(0, 200)}" is not a valid URL`);
  const url = new URL(urlString);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PolicyError(`Only http and https URLs are allowed (got ${url.protocol})`);
  if (url.username || url.password) throw new PolicyError('URLs with embedded credentials are not allowed');
  return url;
}

/** Endings that stand for this computer or the network at home or at work, never for a public site. */
const LOCAL_ENDINGS = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/;

/**
 * Whether an address can be recognised as local without asking a name server: private addresses, local endings, and
 * names without a dot, which only the own network can know. "No" is not proof: a public name can lead to a private
 * address, so whoever makes the connection has to check that as well where it is possible (outbound.js).
 * @param {URL} url
 */
export function isLocalName(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // `[::ffff:127.0.0.1]` is normalised to `[::ffff:7f00:1]`. No public site is addressed through `::/16`.
  if (net.isIP(host)) return isPrivateAddress(host) || host.startsWith('::');
  return !host.includes('.') || LOCAL_ENDINGS.test(host);
}

/**
 * Validate a URL for an outbound request. Resolves the host and checks every address it maps to.
 * @param {string} urlString
 * @param {{ allowLocal?: boolean, lookup?: (host: string) => Promise<string[]> }} [options]
 * @returns {Promise<URL>}
 * @throws {PolicyError}
 */
export async function assertSafeUrl(urlString, options = {}) {
  const url = parseWebUrl(urlString);
  if (options.allowLocal) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new PolicyError(`Requests to local addresses are blocked (${host})`);
  }
  /** @type {string[]} */
  let addresses;
  if (net.isIP(host)) addresses = [host];
  else {
    try {
      addresses = options.lookup ? await options.lookup(host) : (await dns.lookup(host, { all: true })).map((a) => a.address);
    } catch (err) {
      throw new PolicyError(`Cannot resolve ${host}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new PolicyError(`Requests to private or local network addresses are blocked (${host})`);
  }
  return url;
}
