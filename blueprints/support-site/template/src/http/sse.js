// @ts-check
/**
 * Server-sent events: named channels that any module can publish to and browsers subscribe to.
 *
 *   router.get('/api/chat/stream', (ctx) => { app.sse.subscribe(ctx.req, ctx.res, [`conversation:${id}`]); });
 *   app.sse.channel(`conversation:${id}`).send('message', { … });
 */
import { HttpError } from '../util.js';
import { addressKeyOf, tooManyRequests } from './security.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

/**
 * @typedef {object} SseConnection
 * @property {(event: string, data: unknown) => boolean} send   to this browser only; false when it is gone
 * @property {() => void} close
 * @property {boolean} closed
 *
 * @typedef {object} SseChannel
 * @property {(event: string, data: unknown) => number} send    returns the number of browsers reached
 * @property {number} count                                     open connections of this channel
 *
 * @typedef {object} SseHub
 * @property {(name: string) => SseChannel} channel
 * @property {(req: IncomingMessage, res: ServerResponse, channelNames: string[],
 *   options?: { onClose?: () => void }) => SseConnection} subscribe
 *   answers the request with an event stream; throws HttpError 429 when this address has too many of them open, and
 *   503 when the site has
 * @property {(channelName?: string) => number} count           all connections, or those of one channel
 * @property {() => void} closeAll                              end every stream and refuse new ones (shutdown)
 */

/** A browser that reads this slowly is effectively gone; dropping it frees the memory and it will reconnect. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/** Only signed-in admins get to this channel. Its streams are counted apart, so visitors can never use them up. */
const ADMIN_CHANNEL = 'admin';

const RETRY_MS = 30_000;

/**
 * @param {{ log: import('../log.js').Logger, heartbeatMs?: number, maxConnections?: number,
 *   maxPerChannel?: number, maxPerAddress?: number, maxAdmin?: number }} options
 *   the heartbeat keeps proxies from cutting idle connections (many do after 30–100 s); `maxConnections` and
 *   `maxPerAddress` are for visitors, `maxAdmin` for the live view of the admin page
 * @returns {SseHub}
 */
export function createSseHub({
  log, heartbeatMs = 25_000, maxConnections = 2000, maxPerChannel = 50, maxPerAddress = 30, maxAdmin = 20,
}) {
  /** @typedef {{ write: (text: string) => boolean, close: () => void }} Client */
  /** @type {Set<Client>} */
  const clients = new Set();
  /** Open streams of visitors per address. @type {Map<string, number>} */
  const perAddress = new Map();
  let visitorCount = 0;
  /** @type {Map<string, Set<Client>>} */
  const channels = new Map();
  /** @type {NodeJS.Timeout | null} */
  let heartbeat = null;
  let stopped = false;

  /** @param {string} event @param {unknown} data */
  const format = (event, data) => {
    if (!/^[A-Za-z0-9_.:-]+$/.test(event)) throw new TypeError(`Invalid event name: ${JSON.stringify(event)}`);
    // JSON never contains raw line breaks, so one data line is always enough.
    return `event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`;
  };

  return {
    channel: (name) => ({
      send(event, data) {
        const text = format(event, data);
        let reached = 0;
        for (const client of [...(channels.get(name) ?? [])]) if (client.write(text)) reached++;
        return reached;
      },
      get count() {
        return channels.get(name)?.size ?? 0;
      },
    }),

    subscribe(req, res, channelNames, options = {}) {
      const names = [...new Set(channelNames)];
      const isAdmin = names.includes(ADMIN_CHANNEL);
      const full = names.some((name) => (channels.get(name)?.size ?? 0) >= maxPerChannel)
        || (isAdmin ? (channels.get(ADMIN_CHANNEL)?.size ?? 0) >= maxAdmin : visitorCount >= maxConnections);
      const address = addressKeyOf(req);
      if (!stopped && !isAdmin && (perAddress.get(address) ?? 0) >= maxPerAddress) {
        throw tooManyRequests(RETRY_MS, 'Too many open connections from your network. Please close some windows.');
      }
      if (stopped || full) {
        throw new HttpError(503, 'Too many open connections. Please try again later.', {
          headers: { 'Retry-After': String(RETRY_MS / 1000) },
        });
      }
      /** @param {1 | -1} step */
      const countVisitor = (step) => {
        if (isAdmin) return;
        visitorCount += step;
        const open = (perAddress.get(address) ?? 0) + step;
        if (open > 0) perAddress.set(address, open);
        else perAddress.delete(address);
      };
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clients.delete(client);
        countVisitor(-1);
        for (const name of names) {
          const members = channels.get(name);
          members?.delete(client);
          if (members?.size === 0) channels.delete(name);
        }
        if (clients.size === 0 && heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        try {
          options.onClose?.();
        } catch (err) {
          log.error('An event stream clean-up failed', { err });
        }
      };
      /** @type {Client} */
      const client = {
        write(text) {
          if (closed || res.destroyed || res.writableEnded) return false;
          if (res.writableLength > MAX_BUFFERED_BYTES) {
            res.destroy();
            cleanup();
            return false;
          }
          res.write(text);
          return true;
        },
        close() {
          if (!closed) res.end();
          cleanup();
        },
      };
      /** @type {SseConnection} */
      const connection = {
        send: (event, data) => client.write(format(event, data)),
        close: client.close,
        get closed() {
          return closed;
        },
      };

      res.on('error', cleanup);
      res.on('close', cleanup);
      clients.add(client);
      countVisitor(1);
      for (const name of names) channels.set(name, (channels.get(name) ?? new Set()).add(client));

      // The visitor may have left while the handler was still working; 'close' has then already been emitted.
      if (res.destroyed || req.socket.destroyed) {
        cleanup();
        return connection;
      }
      req.socket.setTimeout(0);
      req.socket.setNoDelay(true);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no', // nginx would otherwise hold events back
      });
      if (req.method === 'HEAD') {
        client.close();
        return connection;
      }
      // A real event, not only a comment: a browser can tell from it that this stream gets through. Behind a proxy or
      // tunnel that holds events back, the stream opens and then stays silent.
      res.write('retry: 3000\n: connected\n\nevent: ready\ndata: null\n\n');
      if (!heartbeat) {
        heartbeat = setInterval(() => {
          for (const open of [...clients]) open.write(': ping\n\n');
        }, heartbeatMs);
        heartbeat.unref();
      }
      return connection;
    },

    count: (channelName) => (channelName === undefined ? clients.size : (channels.get(channelName)?.size ?? 0)),

    closeAll() {
      stopped = true;
      for (const client of [...clients]) client.close();
    },
  };
}
