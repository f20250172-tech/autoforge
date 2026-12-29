// @ts-check
/**
 * The way to the internet for the program of a tool with a role (decision R5). Used only in the child process that
 * host.js runs in.
 *
 * Such a tool was written by a weak model, and what the model had read may have told it to send something elsewhere. So
 * the tool gets a `fetch` that asks its own hosts only, and every other way to open a connection is closed.
 *
 * What this cannot stop: code in the same process that is written to break exactly this file, for example by replacing
 * functions of the language that are used in here. What such code could reach is limited by the rights of the process
 * (host-call.js): it can read its own folder only, so it has nothing to send but the question it was asked.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import dgram from 'node:dgram';
import net from 'node:net';
import { PolicyError } from '../core/errors.js';
import { createGuardedFetch } from '../core/outbound.js';

const MAX_REDIRECTS = 3;
/**
 * Without a limit one address could fill the memory of the computer. Lists of all versions of a package are the largest
 * answers that tools need: 65 MB for "drizzle-orm", 69 MB for "@prisma/client", a tenth of that while it is sent. The
 * process of a tool has 512 MB, and an answer of 130 MB needed 320 MB of them when it was measured.
 */
const MAX_ANSWER_BYTES = 128 * 1024 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** With these the same request is made at the new address; the others turn it into a plain GET. */
const KEEPS_REQUEST = new Set([307, 308]);
const WITHOUT_BODY = new Set([204, 205, 304]);
/** Set by the program: who is asking, and which site of a server is meant. */
const NOT_FOR_TOOLS = ['user-agent', 'host'];

/** Is set while a request of the `fetch` below is being made. */
const ownRequest = new AsyncLocalStorage();

/**
 * Close every way to a network but the `fetch` below. All of Node's ways (http, https, http2, tls, WebSocket, Unix
 * sockets of other programs) end in these three functions.
 */
export function closeConnections() {
  onlyForOwnRequests(net.Socket.prototype, 'connect');
  onlyForOwnRequests(net.Server.prototype, 'listen');
  onlyForOwnRequests(dgram.Socket.prototype, 'bind');
}

/** @param {any} prototype @param {string} name */
function onlyForOwnRequests(prototype, name) {
  const original = prototype[name];
  Object.defineProperty(prototype, name, {
    writable: false,
    configurable: false,
    /** @this {unknown} @param {unknown[]} args */
    value(...args) {
      if (!ownRequest.getStore()) throw new PolicyError('A tool can reach the internet only through fetch.');
      return original.apply(this, args);
    },
  });
}

/**
 * A `fetch` for a tool. Redirects are followed here, so that each new address is checked like the first one.
 * @param {string[]} hosts from the manifest of the tool
 * @returns {typeof fetch}
 */
export function createToolFetch(hosts) {
  const send = createGuardedFetch({ allowLocal: false, hosts });
  return async (input, init) => {
    // Read completely before the request begins: what the tool passes in may be code, and must not run inside it.
    const asked = new Request(input, init);
    const headers = Object.fromEntries([...asked.headers].filter(([name]) => !NOT_FOR_TOOLS.includes(name)));
    /** @type {{ href: string, method: string, body?: string }} */
    let request = { href: asked.url, method: asked.method, body: asked.body ? await asked.text() : undefined };
    for (let redirects = 0; ; redirects++) {
      const { href, method, body } = request;
      const answer = await ownRequest.run(true, () => send(href, { method, body, headers, signal: asked.signal }));
      const location = REDIRECTS.has(answer.status) ? answer.headers.get('location') : null;
      if (location === null) return responseOf(answer, href);
      await answer.body?.cancel();
      if (redirects === MAX_REDIRECTS) throw new PolicyError(`${asked.url} leads on to other addresses more than ${MAX_REDIRECTS} times.`);
      const next = new URL(location, href).href;
      request = KEEPS_REQUEST.has(answer.status) ? { href: next, method, body } : { href: next, method: method === 'HEAD' ? method : 'GET' };
    }
  };
}

/** A complete Response, because tools use all of it. @param {import('../core/outbound.js').PinnedResponse} answer
 * @param {string} href */
function responseOf({ status, headers, body }, href) {
  const text = WITHOUT_BODY.has(status) ? null : body?.pipeThrough(limitedTo(MAX_ANSWER_BYTES, href));
  return Object.defineProperty(new Response(text, { status, headers }), 'url', { value: href });
}

/** @param {number} most @param {string} href @returns {TransformStream<Uint8Array, Uint8Array>} */
function limitedTo(most, href) {
  let bytes = 0;
  return new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.length;
      if (bytes > most) throw new PolicyError(`The answer of ${href} is larger than ${most / 1024 / 1024} MB.`);
      controller.enqueue(chunk);
    },
  });
}
