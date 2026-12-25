// @ts-check
/**
 * Live updates: the event stream of the server, or a tick every 5 seconds while the stream is not available.
 * A tick (`poll`) tells the views to load again whatever they show.
 */

const POLL_MS = 5000;
const RETRY_MS = [3000, 6000, 15_000, 30_000];
const EVENTS = [
  'chat.started', 'chat.message', 'chat.handoff', 'interest.created', 'order.created', 'order.status', 'wa.inbound',
  'wa.status',
];

/** @typedef {(type: string, data: any) => void} LiveListener */

/** @type {Set<LiveListener>} */
const listeners = new Set();
/** @type {EventSource | null} */
let source = null;
/** @type {ReturnType<typeof setInterval> | undefined} */
let polling;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let retry;
let failures = 0;
let running = false;

/** @param {string} type @param {any} data */
function tell(type, data) {
  for (const listener of [...listeners]) {
    try {
      listener(type, data);
    } catch (err) {
      console.error(err);
    }
  }
}

const poll = () => {
  if (!document.hidden) tell('poll', null);
};

function connect() {
  clearTimeout(retry);
  source?.close();
  const current = new EventSource('api/stream');
  source = current;
  current.addEventListener('open', () => {
    const missed = failures > 0 || polling !== undefined;
    failures = 0;
    clearInterval(polling);
    polling = undefined;
    tell('connection', { live: true });
    if (missed) tell('poll', null); // whatever happened while the stream was down
  });
  current.addEventListener('error', () => {
    if (current !== source) return;
    failures++;
    polling ??= setInterval(poll, POLL_MS);
    tell('connection', { live: false });
    // The browser reconnects by itself after a lost connection, but not after an error answer.
    if (current.readyState === EventSource.CLOSED) {
      retry = setTimeout(connect, RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
    }
  });
  for (const type of EVENTS) {
    current.addEventListener(type, (event) => tell(type, JSON.parse(/** @type {MessageEvent} */ (event).data)));
  }
}

// Phones stop pages in the background without any event; look again as soon as somebody looks at the page.
document.addEventListener('visibilitychange', () => {
  if (running && !document.hidden) tell('poll', null);
});

export const live = {
  start() {
    if (running) return;
    running = true;
    connect();
  },
  stop() {
    running = false;
    clearTimeout(retry);
    clearInterval(polling);
    polling = undefined;
    failures = 0;
    source?.close();
    source = null;
  },
  get connected() {
    return source?.readyState === EventSource.OPEN;
  },
  /** @param {LiveListener} listener @param {AbortSignal} [signal] ends the subscription */
  on(listener, signal) {
    if (signal?.aborted) return;
    listeners.add(listener);
    signal?.addEventListener('abort', () => listeners.delete(listener));
  },
};
