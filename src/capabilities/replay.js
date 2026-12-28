// @ts-check
/**
 * Stand-in for `fetch` that answers from recorded exchanges, and the comparison of a result with the recorded one.
 *
 * Every kit gets a copy of this file as lib/replay.js, so it imports nothing.
 *
 * A failure is written as `src/<file>.js:<line>: …`, because the builder reads that form to find the code that has to
 * change. With `reveal: false` the recorded answers are to stay unknown: a failure then names the rule and the
 * parameters of the source, and never a value, an address or a path (words that were asked for can stand in a path).
 */

/** @typedef {import('../types.js').ReplayExchange} ReplayExchange */

const SHOWN_CHARS = 160;
/** Used when a request was made in a way that leaves no trace of the calling code. */
const UNKNOWN_PLACE = 'src/search.js:1';

/** A request that is not among the recorded ones. The name lets a helper pass it on instead of trying again. */
class WrongRequest extends TypeError {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'WrongRequest';
  }
}

/** @param {string} text a path or a file address @returns {string} */
function plainPath(text) {
  const path = text.replaceAll('\\', '/');
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/**
 * The innermost place in the `src/` folder of the program that a stack goes through.
 * @param {string} stack
 * @param {string} [root] folder of the program; tests and tools are started in it
 * @returns {string} such as "src/search.js:12"; '' when there is none
 */
export function placeInSource(stack, root = process.cwd()) {
  const source = `${plainPath(root)}/src/`;
  for (const line of stack.split('\n').map(plainPath)) {
    const at = line.indexOf(source);
    const place = at === -1 ? null : /^src\/.+?:\d+(?=:\d)/.exec(line.slice(at + source.length - 'src/'.length));
    if (place) return place[0];
  }
  return '';
}

/** @param {unknown} value @returns {string} */
function show(value) {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {string} text @returns {unknown} the JSON value, or the text itself when it is none */
function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * What a call to `fetch` asks for.
 * @param {string | URL | Request} input @param {RequestInit} init
 * @returns {Promise<{ url: URL, method: string, body: string }>}
 */
async function requestOf(input, init) {
  const request = typeof input === 'object' && 'method' in input ? input : null;
  const url = new URL(request ? request.url : String(input));
  const method = (init.method ?? request?.method ?? 'GET').toUpperCase();
  const body = init.body ?? (request?.body ? await request.clone().text() : '');
  return { url, method, body: String(body) };
}

/**
 * Everything in which a request differs from a recorded one. Headers are not compared: which ones a tool sends does
 * not decide what the source answers.
 * @param {ReplayExchange['request']} want @param {Awaited<ReturnType<typeof requestOf>>} got @param {boolean} reveal
 * @returns {string[]}
 */
function wrongIn(want, got, reveal) {
  /** @type {string[]} */
  const wrong = [];
  const target = new URL(want.url);
  const method = want.method ?? 'GET';
  if (method !== got.method) wrong.push(`the method must be ${method}, not ${got.method}`);
  if (target.origin !== got.url.origin) {
    wrong.push(reveal ? `the server must be ${target.origin}, not ${got.url.origin}` : 'the server is another one');
  }
  if (target.pathname !== got.url.pathname) {
    wrong.push(reveal ? `the path must be ${target.pathname}, not ${got.url.pathname}` : 'the path is another one');
  }
  const query = want.query ?? {};
  for (const [name, value] of Object.entries(query)) {
    const sent = got.url.searchParams.getAll(name);
    if (sent.length === 0) {
      wrong.push(`the parameter "${name}" is missing${reveal ? ` (here it must be ${show(value)})` : ''}`);
    } else if (sent.length > 1) wrong.push(`the parameter "${name}" is sent ${sent.length} times`);
    else if (sent[0] !== String(value)) {
      wrong.push(reveal ? `the parameter "${name}" must be ${show(value)}, not ${show(sent[0])}`
        : `the parameter "${name}" does not have the value that belongs to the input`);
    }
  }
  for (const name of new Set(got.url.searchParams.keys())) {
    if (Object.hasOwn(query, name) || want.optional?.includes(name)) continue;
    // Its name comes from the tool, which may have made it from the words that were asked for.
    wrong.push(reveal ? `the parameter "${name}" is not known to this source`
      : 'a parameter is sent that is not known to this source');
  }
  return [...wrong, ...wrongInBody(want.body, got.body, reveal)];
}

/** @param {unknown} want @param {string} got @param {boolean} reveal @returns {string[]} */
function wrongInBody(want, got, reveal) {
  if (want === undefined) return got === '' ? [] : ['the request must have no body'];
  const differences = differencesOf(want, typeof want === 'string' ? got : parsed(got), 'the body');
  if (!reveal) return differences.length > 0 ? ['the body does not have the values that belong to the input'] : [];
  return differences.map((d) => `${d.at} must be ${d.want}, not ${d.got}`);
}

/**
 * @param {ReplayExchange[]} exchanges
 * @param {{ reveal?: boolean }} [options] `reveal: false`: failures do not give the recorded values away
 * @returns {{ fetch: typeof globalThis.fetch, calls: string[], problems: string[], unused(): ReplayExchange[] }}
 *   `calls`: every request that was made; `problems`: those that no recorded one fits; `unused`: recorded requests
 *   that were never made
 */
export function createReplay(exchanges, { reveal = true } = {}) {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const problems = [];
  const recorded = exchanges.map((exchange) => ({ exchange, left: exchange.times ?? 1, isUsed: false }));

  /** @param {string} place @param {string} text */
  const refuse = (place, text) => {
    problems.push(`${place}: ${text}`);
    return new WrongRequest(`${place}: ${text}`);
  };

  /** @type {typeof globalThis.fetch} */
  const fetch = async (input, init = {}) => {
    const place = placeInSource(new Error().stack ?? '') || UNKNOWN_PLACE;
    const address = String(typeof input === 'object' && 'url' in input ? input.url : input);
    if (!URL.canParse(address)) {
      throw refuse(place, `a request needs a complete address that starts with https://${reveal ? `, not ${show(address)}` : ''}`);
    }
    const got = await requestOf(/** @type {any} */ (input), init);
    calls.push(`${got.method} ${got.url.href}`);
    const [best] = recorded.filter((entry) => entry.left > 0)
      .map((entry) => ({ entry, wrong: wrongIn(entry.exchange.request, got, reveal) }))
      .sort((a, b) => a.wrong.length - b.wrong.length); // stable: of equal ones the first recorded is answered first
    if (!best || best.wrong.length > 0) {
      const what = reveal ? `${got.method} ${got.url.href} is a request that this source does not know`
        : 'this request is not one that this source knows';
      throw refuse(place, best ? `${what}: ${best.wrong.join('; ')}`
        : `one more request than needed${reveal ? ` (${got.method} ${got.url.href})` : ''}: the answers so far are enough here`);
    }
    best.entry.left--;
    best.entry.isUsed = true;
    const { status = 200, headers = {}, body } = best.entry.exchange.response;
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response([204, 205, 304].includes(status) ? null : text, { status, headers });
  };

  return {
    fetch, calls, problems, unused: () => recorded.filter((entry) => !entry.isUsed).map(({ exchange }) => exchange),
  };
}

/** Two long texts from shortly before the place where they part; otherwise both would be shown as the same beginning.
 * @param {string} want @param {string} got @returns {[string, string]} */
function fromParting(want, got) {
  let at = 0;
  while (at < want.length && want[at] === got[at]) at++;
  if (at < SHOWN_CHARS / 2) return [show(want), show(got)];
  const part = (/** @type {string} */ text) => `…${show(text.slice(at - 30))}`;
  return [part(want), part(got)];
}

/**
 * Every place in which two JSON values differ. The order of the fields of an object does not matter.
 * @param {unknown} want @param {unknown} got @param {string} [at] name of the whole value
 * @returns {Array<{ at: string, want: string, got: string }>} `nothing` stands for a field that is not there
 */
export function differencesOf(want, got, at = 'result') {
  if (JSON.stringify(want) === JSON.stringify(got)) return [];
  if (Array.isArray(want) && Array.isArray(got)) {
    if (want.length !== got.length) return [{ at, want: `${want.length} entries`, got: `${got.length} entries` }];
    return want.flatMap((entry, i) => differencesOf(entry, got[i], `${at}[${i}]`));
  }
  if (isRecord(want) && isRecord(got)) {
    const names = [...new Set([...Object.keys(want), ...Object.keys(got)])];
    return names.flatMap((name) => differencesOf(want[name], got[name], `${at}.${name}`));
  }
  const [left, right] = typeof want === 'string' && typeof got === 'string' ? fromParting(want, got) : [show(want), show(got)];
  return [{ at, want: left, got: right }];
}
