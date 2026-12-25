// @ts-check
/**
 * Server-sent events: named channels that any module can publish to and browsers subscribe to.
 *
 *   router.get('/api/chat/stream', (ctx) => { app.sse.subscribe(ctx.req, ctx.res, [`conversation:${id}`]); });
 *   app.sse.channel(`conversation:${id}`).send('message', { … });
 */
import { HttpError } from '../util.js';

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
 *   answers the request with an event stream; throws HttpError 503 when there are too many connections
 * @property {(channelName?: string) => number} count           all connections, or those of one channel
 * @property {() => void} closeAll                              end every stream and refuse new ones (shutdown)
 */

/** A browser that reads this slowly is effectively gone; dropping it frees the memory and it will reconnect. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * @param {{ log: import('../log.js').Logger, heartbeatMs?: number, maxConnections?: number,
 *   maxPerChannel?: number }} options
 *   the heartbeat keeps proxies from cutting idle connections (many do after 30–100 s)
 * @returns {SseHub}
 */
export function createSseHub({ log, heartbeatMs = 25_000, maxConnections = 2000, maxPerChannel = 50 }) {
  /** @typedef {{ write: (text: string) => boolean, close: () => void }} Client */
  /** @type {Set<Client>} */
  const clients = new Set();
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
      const full = names.some((name) => (channels.get(name)?.size ?? 0) >= maxPerChannel);
      if (stopped || full || clients.size >= maxConnections) {
        throw new HttpError(503, 'Too many open connections. Please try again later.', {
          headers: { 'Retry-After': '30' },
        });
      }
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clients.delete(client);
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
      res.write('retry: 3000\n: connected\n\n');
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
