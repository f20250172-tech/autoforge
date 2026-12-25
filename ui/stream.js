// @ts-check
/**
 * Live events from GET /api/stream. The browser's own reconnect gives up on some errors and never backs off, so
 * the connection is managed here. After every reconnect, listeners of `reconnected` load their data again,
 * because events may have been missed.
 */

export const STREAM_TOPICS = Object.freeze(['run.status', 'run.event', 'run.progress', 'human.requested', 'human.answered']);
const FIRST_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** @param {number} attempt 0 for the first retry @param {number} random 0…1 @returns {number} */
export function retryDelay(attempt, random) {
  const base = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** Math.min(attempt, 10));
  return Math.round(base * (0.75 + random * 0.25));
}

/**
 * @param {{
 *   url?: string,
 *   createSource?: (url: string) => EventSource,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (timer: any) => void,
 *   random?: () => number,
 *   onError?: (err: unknown) => void,
 * }} [options]
 */
export function createStream(options = {}) {
  const url = options.url ?? '/api/stream';
  const createSource = options.createSource ?? ((u) => new EventSource(u));
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((t) => clearTimeout(t));
  const random = options.random ?? Math.random;
  const onError = options.onError ?? ((err) => console.error(err));
  /** @type {Map<string, Set<(payload: any) => void>>} */
  const listeners = new Map();
  /** @type {EventSource | null} */
  let source = null;
  /** @type {any} */
  let timer = null;
  let attempt = 0;
  let everConnected = false;
  let stopped = true;

  /** @param {string} topic @param {any} payload */
  function deliver(topic, payload) {
    for (const listener of [...(listeners.get(topic) ?? [])]) {
      try {
        listener(payload);
      } catch (err) {
        onError(err);
      }
    }
  }

  function connect() {
    timer = null;
    if (stopped) return;
    const current = createSource(url);
    source = current;
    current.addEventListener('open', () => {
      attempt = 0;
      deliver('connection', { connected: true });
      if (everConnected) deliver('reconnected', {});
      everConnected = true;
    });
    current.addEventListener('error', () => {
      if (source !== current) return;
      current.close();
      source = null;
      deliver('connection', { connected: false });
      schedule();
    });
    for (const topic of STREAM_TOPICS) {
      current.addEventListener(topic, (event) => {
        let payload;
        try {
          payload = JSON.parse(/** @type {MessageEvent} */ (event).data);
        } catch (err) {
          onError(err);
          return;
        }
        deliver(topic, payload);
      });
    }
  }

  function schedule() {
    if (stopped || timer !== null) return;
    timer = setTimer(connect, retryDelay(attempt++, random()));
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      connect();
    },
    /** Try again now instead of waiting for the back-off (the person came back to the page). */
    retryNow() {
      if (stopped || source !== null) return;
      if (timer !== null) clearTimer(timer);
      attempt = 0;
      connect();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      source?.close();
      source = null;
    },
    /**
     * @param {string} topic one of STREAM_TOPICS, `connection` ({ connected }) or `reconnected`
     * @param {(payload: any) => void} listener
     * @returns {() => void} unsubscribe
     */
    on(topic, listener) {
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set);
      set.add(listener);
      return () => set.delete(listener);
    },
  };
}

/** @typedef {ReturnType<typeof createStream>} Stream */
