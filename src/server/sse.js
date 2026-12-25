// @ts-check
/**
 * `GET /api/stream`: forwards run and human-task events from the event bus to the dashboard as server-sent events.
 */

/** @typedef {import('node:http').ServerResponse} ServerResponse */

/** Topics that are forwarded; the event name is the topic and the data its payload. */
export const STREAM_TOPICS = Object.freeze([
  'run.status', 'run.event', 'run.progress', 'human.requested', 'human.answered',
]);

const HEARTBEAT_MS = 20_000;
/** Unsent data after which a client counts as gone. The dashboard reconnects and reloads what it missed. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/**
 * @param {{ bus: import('../types.js').EventBus, heartbeatMs?: number }} deps
 */
export function createEventStream({ bus, heartbeatMs = HEARTBEAT_MS }) {
  /** @type {Set<ServerResponse>} */
  const clients = new Set();

  /** @param {string} text */
  function broadcast(text) {
    for (const res of clients) {
      if (res.writableLength > MAX_BUFFERED_BYTES) res.destroy(); // `close` removes it
      else res.write(text);
    }
  }

  const unsubscribe = STREAM_TOPICS.map((topic) => bus.on(topic, (name, payload) => {
    if (clients.size > 0) broadcast(`event: ${name}\ndata: ${toJson(payload)}\n\n`);
  }));
  const heartbeat = setInterval(() => broadcast(': heartbeat\n\n'), heartbeatMs);
  heartbeat.unref();

  return {
    /** Turn a response into an event stream that stays open. @param {ServerResponse} res */
    connect(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
      if (res.req.method === 'HEAD') {
        res.end();
        return;
      }
      res.write(': connected\n\n'); // sends the headers, so that the browser reports the stream as open
      clients.add(res);
      res.on('close', () => clients.delete(res));
    },
    /** Number of open streams. */
    size: () => clients.size,
    /** End all streams and stop listening to the bus. */
    close() {
      clearInterval(heartbeat);
      for (const stop of unsubscribe) stop();
      for (const res of clients) res.end();
      clients.clear();
    },
  };
}

/** @typedef {ReturnType<typeof createEventStream>} EventStream */

/** @param {Record<string, unknown>} payload */
function toJson(payload) {
  try {
    return JSON.stringify(payload);
  } catch {
    // `data` of a run event may be anything a handler passed. The engine stores `{}` in that case.
    return JSON.stringify({ ...payload, data: {} });
  }
}
