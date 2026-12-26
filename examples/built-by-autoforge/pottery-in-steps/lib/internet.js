// @ts-check
/**
 * The connection of lib/outside.js to another service: only to an address of the internet. Whoever may type the address
 * of a service, for a webhook or a preview, could otherwise read what only this computer or its network can reach.
 * The name is resolved once, the address is checked, and the request goes to this address: asked again, the name could
 * lead somewhere else.
 */
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

const NOT_PUBLIC = new net.BlockList();
for (const [network, bits] of /** @type {const} */ ([
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
])) NOT_PUBLIC.addSubnet(network, bits, 'ipv4');
const NOT_PUBLIC_6 = new net.BlockList();
for (const [network, bits] of /** @type {const} */ ([
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001::', 32], ['64:ff9b:1::', 48],
])) NOT_PUBLIC_6.addSubnet(network, bits, 'ipv6');

/**
 * Whether an address belongs to the internet, and not to this computer, a private network or a network of its own kind.
 * @param {string} ip @returns {boolean}
 */
export function isInternetAddress(ip) {
  if (net.isIPv4(ip)) return !NOT_PUBLIC.check(ip, 'ipv4');
  if (!net.isIPv6(ip) || ip.includes('%') || NOT_PUBLIC_6.check(ip, 'ipv6')) return false;
  // Written out: eight groups, an IPv4 part as two of them.
  const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::')
    .map((half) => half.split(':').filter((group) => group !== '').map((group) => Number.parseInt(group, 16)));
  const groups = tail === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
  // Nothing on the internet begins like this: "::", "::1" and every form of an IPv4 address inside, ::ffff:127.0.0.1.
  if (groups.slice(0, 4).every((group) => group === 0)) return false;
  const inside = (/** @type {number} */ at) => (
    isInternetAddress([groups[at] >> 8, groups[at] & 255, groups[at + 1] >> 8, groups[at + 1] & 255].join('.')));
  // Networks without IPv4 reach every IPv4 service at such an address, so what counts is the one inside.
  if (groups[0] === 0x64 && groups[1] === 0xff9b) return inside(6);
  return groups[0] === 0x2002 ? inside(1) : true;
}

/** @typedef {(name: string, options: { all: true }) => Promise<{ address: string, family: number }[]>} Resolve */

/** @param {string} host as `URL` gives it, which writes every form of a number as an address @param {Resolve} resolve */
async function addressOf(host, resolve) {
  const literal = host.replace(/^\[|\]$/g, '');
  const found = net.isIP(literal) ? [{ address: literal, family: net.isIP(literal) }] : await resolve(host, { all: true });
  // One that is not public is enough: it is no service for the internet, or somebody tries to get inside.
  if (found.length === 0 || !found.every(({ address }) => isInternetAddress(address))) {
    throw new Error('this address leads to this computer or a private network, and outside() asks only services on the '
      + 'internet');
  }
  return found[0];
}

/** @param {any} body @returns {{ bytes: Uint8Array | undefined, type: string }} */
function encode(body) {
  if (body === undefined) return { bytes: undefined, type: '' };
  if (body instanceof Uint8Array) return { bytes: body, type: '' };
  return { bytes: Buffer.from(String(body)), type: body instanceof URLSearchParams
    ? 'application/x-www-form-urlencoded;charset=UTF-8' : 'text/plain;charset=UTF-8' };
}

/** @type {Map<string, () => import('node:stream').Transform>} */
const DECODERS = new Map([['gzip', zlib.createGunzip], ['deflate', zlib.createInflate],
  ['br', zlib.createBrotliDecompress]]);

/**
 * As much of `fetch` as lib/outside.js needs. Redirects are never followed.
 * @param {{ resolve?: Resolve, request?: typeof https.request }} [deps] for tests
 * @returns {(url: URL, options: { method: string, headers: Headers, body?: any, signal: AbortSignal }) => Promise<Response>}
 */
export const createInternetFetch = ({ resolve = dns.lookup, request = https.request } = {}) => (
  async (url, { method, headers, body, signal }) => {
    const { bytes, type } = encode(body);
    const sent = new Headers(headers);
    for (const [name, value] of [['content-type', type], ['accept', '*/*'], ['user-agent', 'node']]) {
      if (value !== '' && !sent.has(name)) sent.set(name, value);
    }
    if (bytes !== undefined) sent.set('content-length', String(bytes.length));
    if (!sent.has('host')) sent.set('host', url.host);
    const aborted = new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    aborted.catch(() => {}); // it may come when nobody waits any more
    // A name server that is silent must not take longer than the whole request may.
    const { address, family } = await Promise.race([addressOf(url.hostname, resolve), /** @type {Promise<never>} */ (aborted)]);
    const name = net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? '' : url.hostname;
    return new Promise((done, failed) => {
      const req = request({
        host: address, family, port: url.port || 443, path: url.pathname + url.search, method, signal, agent: false,
        headers: Object.fromEntries(sent), servername: name, // the certificate is checked for the name, not the number
      }, (res) => {
        res.on('error', () => {}); // also when nobody reads any more; who reads gets it from the stream
        const status = res.statusCode ?? 0;
        const make = DECODERS.get(String(res.headers['content-encoding'] ?? '').toLowerCase());
        const stream = make ? res.pipe(make()) : res;
        if (make) res.once('error', (err) => stream.destroy(err));
        const empty = [204, 205, 304].includes(status) || method === 'HEAD';
        if (empty) res.resume();
        try {
          done(new Response(empty ? null : /** @type {any} */ (Readable.toWeb(stream)), { status }));
        } catch (err) { // no status that exists
          req.destroy();
          failed(err);
        }
      });
      req.on('error', (err) => failed(signal.aborted ? signal.reason : err));
      req.end(bytes);
    });
  });
