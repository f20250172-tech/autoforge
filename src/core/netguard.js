// @ts-check
/**
 * Guard for outbound requests made on behalf of models, workflows and web research: only http(s), and — unless
 * explicitly allowed — never loopback, private, link-local or metadata addresses (server-side request forgery).
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { PolicyError } from './errors.js';

/**
 * @param {string} ip an IPv4 or IPv6 literal
 * @returns {boolean} true when the address is not publicly routable
 */
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateAddress(mapped[1]);
    return lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith('ff') || lower.startsWith('64:ff9b:');
  }
  return true;
}

/**
 * Validate a URL for an outbound request. Resolves the host and checks every address it maps to.
 * @param {string} urlString
 * @param {{ allowLocal?: boolean, lookup?: (host: string) => Promise<string[]> }} [options]
 * @returns {Promise<URL>}
 * @throws {PolicyError}
 */
export async function assertSafeUrl(urlString, options = {}) {
  /** @type {URL} */
  let url;
  try {
    url = new URL(urlString);
  } catch {
    throw new PolicyError(`"${String(urlString).slice(0, 200)}" is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PolicyError(`Only http and https URLs are allowed (got ${url.protocol})`);
  if (url.username || url.password) throw new PolicyError('URLs with embedded credentials are not allowed');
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
