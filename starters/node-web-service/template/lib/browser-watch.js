// @ts-check
/**
 * For lib/browser-testing.js: the connection to the browser (Chrome DevTools Protocol) and a record of what goes wrong
 * in a page: uncaught errors, console errors, what the security policy refused, files that did not load.
 */

/** Longer than any honest answer takes. After it, the browser or a script of the page hangs. */
const ANSWER_MS = 5000;

/** @typedef {(method: string, params?: object) => Promise<any>} Send */
/** @typedef {(method: string, params: any) => void} OnEvent */

/** @param {string} address @returns {Promise<Connection>} */
export async function connect(address) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The browser does not accept a connection')), ANSWER_MS);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(undefined); }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('The connection to the browser failed'));
    }, { once: true });
  });
  return new Connection(socket);
}

export class Connection {
  #socket;
  #next = 1;
  /** @type {Map<number, (answer: { result?: any, error?: { message: string } }) => void>} */
  #waiting = new Map();
  /** @type {Map<string, OnEvent>} by session */
  #listeners = new Map();

  /** @param {WebSocket} socket */
  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', ({ data }) => {
      const { id, method, params, sessionId, ...answer } = JSON.parse(String(data));
      if (id === undefined) this.#listeners.get(sessionId)?.(method, params);
      else this.#waiting.get(id)?.(answer);
    });
    socket.addEventListener('close', () => {
      for (const settle of [...this.#waiting.values()]) settle({ error: { message: 'the browser has ended' } });
    });
  }

  /** @param {string} sessionId @param {OnEvent} onEvent */
  listen(sessionId, onEvent) {
    this.#listeners.set(sessionId, onEvent);
  }

  /** @param {string} method @param {object} [params] @param {string} [sessionId] @returns {Promise<any>} */
  send(method, params = {}, sessionId) {
    if (this.#socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('the browser is closed already'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle({ error: { message: `no answer within ${ANSWER_MS / 1000} seconds. `
        + 'Probably a script of the page never ends, for example an endless loop' } }), ANSWER_MS);
      /** @param {{ result?: any, error?: { message: string } }} answer */
      const settle = ({ result, error }) => {
        clearTimeout(timer);
        this.#waiting.delete(id);
        if (error) reject(new Error(error.message));
        else resolve(result);
      };
      this.#waiting.set(id, settle);
      this.#socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  close() {
    this.#socket.close();
  }
}

/** Loaded by the page as a part of it. An answer to `fetch` with a status such as 400 or 401 is an answer, no error. */
const PARTS = new Set(['Script', 'Stylesheet', 'Image', 'Font', 'Media', 'Manifest', 'Document', 'Other']);
/** They stay open as long as the page wants. */
const ENDLESS = new Set(['EventSource', 'WebSocket', 'Ping']);
/** How lib/router.js answers an owner's route before the sign-in. A page that logs this has done nothing wrong. */
const BEFORE_SIGN_IN = /^ApiError: Please sign in\.$|^Please sign in\.$/;

/** @typedef {{ url: string, method: string, path: string, type: string, status: number, loaderId: string }} Asked */

/**
 * What happens in one page.
 * @param {string} origin of the site
 * @param {(method: string, path: string) => string} loggedBy what the service logged about a request that failed
 */
export function createWatch(origin, loggedBy) {
  /** @type {{ text: string, id?: number }[]} */
  const errors = [];
  /** @type {Map<string, Asked>} */
  const open = new Map();
  /** @type {Asked[]} */
  const asked = [];
  let quietSince = Date.now();
  const ended = (/** @type {string} */ requestId) => {
    if (open.delete(requestId) && open.size === 0) quietSince = Date.now();
  };

  /** `http://127.0.0.1:4711/main.js` is `public/main.js` for the reader. @param {string} text */
  const own = (text) => text.replaceAll(new RegExp(`${origin.replaceAll('.', '\\.')}(/[^\\s"'<>()]*)?`, 'g'),
    (_, rest = '/') => (/^[^?#]*(?:\.\w+|\/)(?::\d+)*(?:[?#].*)?$/.test(rest)
      ? `public${rest.replace(/^([^?#:]*\/)(?=$|[?#:])/, '$1index.html')}` : rest));
  const place = (/** @type {string} */ url, /** @type {number} */ line, /** @type {number} */ column) => (
    url ? ` (${own(url)}:${line}:${column})` : '');
  const add = (/** @type {string} */ text, /** @type {number} */ id = 0) => {
    const short = own(text).trim().slice(0, 700);
    if (!errors.some((known) => known.text === short)) errors.push({ text: short, id });
  };

  /**
   * The message of an error, and where in the project's files it came from: an error of `api()` is thrown in
   * public/lib/, but its cause is where the page called it.
   * @param {string} description as `error.stack` @param {string} otherwise a place that is known anyway
   */
  const withPlace = (description, otherwise) => {
    const lines = description.split('\n');
    const frames = lines.filter((line) => /^\s+at /.test(line)).flatMap((line) => {
      const found = /(https?:\/\/[^\s()]+):(\d+):(\d+)\)?$/.exec(line);
      return found ? [{ url: found[1], text: place(found[1], Number(found[2]), Number(found[3])) }] : [];
    });
    const best = frames.find((frame) => !frame.url.startsWith(`${origin}/lib/`)) ?? frames[0];
    return lines.filter((line) => !/^\s+at /.test(line)).join('\n') + (best?.text || otherwise);
  };

  /** @param {any} arg of `console.error` */
  const shown = (arg) => {
    if (arg.type === 'string') return arg.value;
    if (arg.subtype === 'error') return arg.description;
    const parts = arg.preview?.properties?.map((/** @type {any} */ part) => `${part.name}: ${part.value}`);
    return parts ? `{ ${parts.join(', ')} }` : String(arg.value ?? arg.description ?? arg.type);
  };

  /** @type {Record<string, (params: any) => void>} */
  const on = {
    'Runtime.exceptionThrown'({ exceptionDetails }) {
      const { exceptionId, text, exception, url, lineNumber, columnNumber, stackTrace } = exceptionDetails;
      const frame = stackTrace?.callFrames[0];
      const known = url ? place(url, lineNumber + 1, columnNumber + 1)
        : frame ? place(frame.url, frame.lineNumber + 1, frame.columnNumber + 1) : '';
      const description = exception?.description ?? (exception ? shown(exception) : '');
      add(`Uncaught error: ${withPlace(description || text, known)}`, exceptionId);
    },
    // A promise that failed first and was handled a moment later is no error.
    'Runtime.exceptionRevoked'({ exceptionId }) {
      const at = errors.findIndex((known) => known.id === exceptionId);
      if (at >= 0) errors.splice(at, 1);
    },
    'Runtime.consoleAPICalled'({ type, args, stackTrace }) {
      if (type !== 'error' && type !== 'assert') return;
      const first = (/** @type {string} */ text) => text.split('\n')[0];
      if (args.some((/** @type {any} */ arg) => BEFORE_SIGN_IN.test(first(String(shown(arg)))))) return;
      const frame = stackTrace?.callFrames[0];
      const where = frame ? place(frame.url, frame.lineNumber + 1, frame.columnNumber + 1) : '';
      add(`Error in the console: ${args.map((/** @type {any} */ arg) => first(String(shown(arg)))).join(' ')}${where}`);
    },
    'Log.entryAdded'({ entry: { source, level, text, url, lineNumber } }) {
      if (level !== 'error' || source === 'network') return; // the network is watched below, with better words
      // What follows is advice to weaken the policy.
      const reason = text.replace(/\s(?:Either the '|Note that )[^]*$/, '');
      add(`${source === 'security' ? 'Refused by the security policy of the site' : 'Error of the browser'}: ${reason}`
        + (url ? place(url, (lineNumber ?? 0) + 1, 1).replace(/:1\)$/, ')') : ''));
    },
    'Network.requestWillBeSent'({ requestId, request, type, loaderId }) {
      const url = String(request.url);
      if (ENDLESS.has(type) || !/^https?:/.test(url)) return;
      const path = url.startsWith(`${origin}/`) ? new URL(url).pathname : url;
      open.set(requestId, { url, method: request.method, path, type, status: 0, loaderId });
    },
    'Network.responseReceived'({ requestId, response, type }) {
      const request = open.get(requestId);
      if (!request) return;
      const { status } = response;
      asked.push(Object.assign(request, { status, type }));
      if (type === 'Fetch' || type === 'XHR') ended(requestId); // a page may never read the rest of the answer
      if (status < 400 || request.path === '/favicon.ico') return; // asked for by the browser itself
      const what = `${request.method} ${request.path}`;
      if (PARTS.has(type)) {
        add(`${request.url} did not load: the service answered ${status}`
          + (status === 404 ? ', there is no such file or route' : ''));
      } else if (status >= 500) {
        const logged = loggedBy(request.method, request.path);
        add(`${what} was answered with ${status}: the service failed.${logged && ` It logged: ${logged}`}`);
      }
    },
    'Network.loadingFinished': ({ requestId }) => ended(requestId),
    // Nothing more is heard of what the page before was loading.
    'Page.frameNavigated'({ frame }) {
      if (frame.parentId) return;
      for (const [requestId, { loaderId }] of open) if (loaderId !== frame.loaderId) ended(requestId);
    },
    'Network.loadingFailed'({ requestId, errorText, canceled, blockedReason }) {
      const request = open.get(requestId);
      ended(requestId);
      // Ended by the page itself, or refused by the security policy, which is reported above.
      if (!request || canceled || errorText === 'net::ERR_ABORTED' || blockedReason === 'csp') return;
      add(`${request.url} did not load: ${blockedReason ?? errorText}`);
    },
    'Inspector.targetCrashed': () => add('The page crashed the browser'),
  };

  return {
    /** @type {OnEvent} */
    onEvent: (method, params) => on[method]?.(params),
    errors: () => errors.map((error) => error.text),
    /** Every request that was answered so far. */
    asked,
    /** Milliseconds since the last request ended; 0 while one is running. */
    quietFor: () => (open.size > 0 ? 0 : Date.now() - quietSince),
  };
}
