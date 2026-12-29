// @ts-check
/**
 * Stand-in for `fetch` that answers from recorded exchanges, and the comparison of a result with the recorded one.
 *
 * Every kit gets a copy of this file as lib/replay.js, so it imports nothing.
 *
 * A failure is written as `src/<file>.js:<line>: …`, because the builder reads that form to find the code that has to
 * change. It names the kind of mistake (cut off, not escaped, escaped twice, too much, missing), because "wrong" alone
 * lets a model change the wrong thing. With `reveal: false` the recorded answers are to stay unknown: a failure then
 * names the rule, the kind of mistake and the parameter, and never a value, an address or a path (words that were asked
 * for can stand in a path).
 */

/** @typedef {import('../types.js').ReplayExchange} ReplayExchange */
/** @typedef {{ at: string, want: string, got: string, why: string }} Difference `nothing` stands for a field that is
 *   not there; `why`: the kind of mistake in words that hold no value, '' when it is none of the known kinds */

const SHOWN_CHARS = 160;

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

/** @param {string} text @returns {string} without its escapes; the text itself when a % in it begins none */
function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** @param {string} text */
const inOneLine = (text) => text.replace(/\s+/g, ' ').trim();

/* ─────────────────────────── kinds of mistakes ─────────────────────────── */

/** @param {string} want @param {string} got @returns {string} how a text differs, whatever it is for */
function mistakeIn(want, got) {
  if (inOneLine(want) === inOneLine(got)) return 'only the spaces differ';
  if (want.toLowerCase() === got.toLowerCase()) return 'only capital and small letters differ';
  if (got !== '' && want.startsWith(got)) return 'its end is missing: only its beginning is there';
  return want !== '' && got.includes(want)
    ? 'it holds more than the value: something before or after it must be taken off' : '';
}

/**
 * Why a value that arrived is not the one that was meant. A value that ends too early has two causes that need
 * different repairs: it was not escaped, and then its rest stands elsewhere in the address, or the code read only its
 * beginning. Short values and numbers tell nothing: that "25" holds a 2 has no meaning.
 * @param {string} want @param {string} got @param {boolean} isSpilled the address holds something that belongs nowhere
 * @returns {string}
 */
function mistakeInParameter(want, got, isSpilled) {
  if (want.length < 3 || !Number.isNaN(Number(want))) return '';
  if (decoded(got) === want) {
    return 'it is escaped twice: give url.searchParams.set(name, value) the plain text, without encodeURIComponent';
  }
  const plain = want.replaceAll('+', ' '); // what a plain + means in an address
  if (plain === got || (isSpilled && got !== '' && plain.startsWith(got))) {
    return 'it is not escaped: build the address with new URL(...) and url.searchParams.set(name, value)';
  }
  if (got !== '' && want.startsWith(got)) {
    return 'its end is missing: the code reads only its beginning from the input. A pattern or a split there stops at '
      + 'a character that belongs to the value, and a list of allowed characters is never complete';
  }
  return mistakeIn(want, got);
}

/** @param {string} want @param {string} got a path without its escapes @param {boolean} isSpilled @returns {string} */
function mistakeInPath(want, got, isSpilled) {
  if (decoded(got) === want) return 'a part of it is escaped twice';
  if (!isSpilled || !want.startsWith(got)) return '';
  return 'a value in it is not escaped: put encodeURIComponent(value) into the address';
}

const LEFTOVERS = /<\/?[a-z][^<>]*>|&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i;

/** @param {string} want @param {string} got @param {boolean} isAddress @returns {string} */
function mistakeInText(want, got, isAddress) {
  if (isAddress && decoded(decoded(got)) === decoded(decoded(want))) {
    return 'a part of it is not escaped, or is escaped twice: use encodeURIComponent once for it';
  }
  if (LEFTOVERS.test(got) && !LEFTOVERS.test(want)) {
    return 'it still holds tags or entities: use textOf(...) of lib/html.js';
  }
  if (/^\d{4}-\d\d-\d\d$/.test(want) && got.startsWith(`${want}T`)) {
    return 'only the day is wanted: the first 10 characters';
  }
  return mistakeIn(want, got);
}

/** @param {string} why @returns {string} */
const inBrackets = (why) => (why ? ` (${why})` : '');

/* ─────────────────────────── requests ─────────────────────────── */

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

/** @param {string} text "a, b" @returns {string[]} */
const namesIn = (text) => text.split(',').map((name) => name.trim());

/**
 * @param {string} name @param {string | number | { $set: string }} want
 * @param {string[]} sent every value it has in the request @param {{ reveal: boolean, isSpilled: boolean }} how
 * @returns {string} '' when it is right
 */
function wrongInParameter(name, want, sent, { reveal, isSpilled }) {
  const value = typeof want === 'object' ? want.$set : String(want);
  if (sent.length === 0) {
    return `the parameter "${name}" is missing${reveal ? ` (here it must be ${show(value)})` : ''}`;
  }
  if (sent.length > 1) return `the parameter "${name}" is sent ${sent.length} times`;
  if (typeof want === 'object') {
    const [wanted, there] = [namesIn(value), namesIn(sent[0])];
    const lacking = wanted.filter((one) => !there.includes(one));
    const extra = there.filter((one) => !wanted.includes(one));
    if (lacking.length + extra.length === 0) return '';
    if (!reveal) return `the parameter "${name}" does not hold exactly the names that the facts list`;
    return `the parameter "${name}" ${[lacking.length > 0 && `lacks ${lacking.join(', ')}`,
      extra.length > 0 && `holds ${extra.join(', ')}, which is not wanted there`].filter(Boolean).join(', and ')}`;
  }
  if (sent[0] === value) return '';
  const why = inBrackets(mistakeInParameter(value, sent[0], isSpilled));
  return reveal ? `the parameter "${name}" must be ${show(value)}, not ${show(sent[0])}${why}`
    : `the parameter "${name}" does not have the value that the input or the facts give it${why}`;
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
  const query = want.query ?? {};
  const strange = [...new Set(got.url.searchParams.keys())]
    .filter((name) => !Object.hasOwn(query, name) && !want.optional?.includes(name));
  const isSpilled = strange.length > 0 || got.url.hash !== '';
  const method = want.method ?? 'GET';
  if (method !== got.method) wrong.push(`the method must be ${method}, not ${got.method}`);
  if (target.origin !== got.url.origin) {
    wrong.push(reveal ? `the server must be ${target.origin}, not ${got.url.origin}`
      : 'the server is not the one that the facts name for this input');
  }
  const [path, asked] = [decoded(target.pathname), decoded(got.url.pathname)];
  if (path !== asked) {
    const why = inBrackets(mistakeInPath(path, asked, isSpilled));
    wrong.push(reveal ? `the path must be ${target.pathname}, not ${got.url.pathname}${why}`
      : `the path is not the one that the facts and the input give${why}`);
  }
  for (const [name, value] of Object.entries(query)) {
    wrong.push(wrongInParameter(name, value, got.url.searchParams.getAll(name), { reveal, isSpilled }));
  }
  for (const name of strange) {
    // Its name comes from the tool, which may have made it from the words that were asked for.
    wrong.push(reveal ? `the parameter "${name}" is not known to this source`
      : 'a parameter is sent that is not known to this source');
  }
  return [...wrong.filter(Boolean), ...wrongInBody(want.body, got.body, reveal)];
}

/** @param {unknown} want @param {string} got @param {boolean} reveal @returns {string[]} */
function wrongInBody(want, got, reveal) {
  if (want === undefined) return got === '' ? [] : ['the request must have no body'];
  const differences = differencesOf(want, typeof want === 'string' ? got : parsed(got), 'the body');
  if (!reveal) return differences.length > 0 ? ['the body does not have the values that belong to the input'] : [];
  return differences.map((d) => `${d.at} must be ${d.want}, not ${d.got}${inBrackets(d.why)}`);
}

/**
 * @param {ReplayExchange[]} exchanges
 * @param {{ reveal?: boolean }} [options] `reveal: false`: failures do not give the recorded values away
 * @returns {{ fetch: typeof globalThis.fetch, calls: string[], problems: string[], unused(): ReplayExchange[] }}
 *   `calls`: every request that was made; `problems`: those that no recorded one fits, each with its place in front
 *   unless the request left no trace of it; `unused`: recorded requests that were never made
 */
export function createReplay(exchanges, { reveal = true } = {}) {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const problems = [];
  const recorded = exchanges.map((exchange) => ({ exchange, left: exchange.times ?? 1, isUsed: false }));
  let lastStatus = 0;

  /** @param {string} place @param {string} text */
  const refuse = (place, text) => {
    const message = place ? `${place}: ${text}` : text;
    problems.push(message);
    return new WrongRequest(message);
  };

  /** @type {typeof globalThis.fetch} */
  const fetch = async (input, init = {}) => {
    const place = placeInSource(new Error().stack ?? '');
    const address = String(typeof input === 'object' && 'url' in input ? input.url : input);
    if (!URL.canParse(address)) {
      const what = reveal ? `, not ${show(address)}` : '';
      throw refuse(place, `a request needs a complete address that starts with https://${what}`);
    }
    const got = await requestOf(/** @type {any} */ (input), init);
    calls.push(`${got.method} ${got.url.href}`);
    const [best] = recorded.filter((entry) => entry.left > 0)
      .map((entry) => ({ entry, wrong: wrongIn(entry.exchange.request, got, reveal) }))
      .sort((a, b) => a.wrong.length - b.wrong.length); // stable: of equal ones the first recorded is answered first
    if (!best && lastStatus === 429) {
      throw refuse(place, 'the source answered 429 (wait), and after that no further request may be sent: '
        + 'let that error leave the function, do not catch it');
    }
    if (!best || best.wrong.length > 0) {
      const what = `${got.method} ${got.url.href}`;
      if (!best) {
        const shown = reveal ? ` (${what})` : '';
        throw refuse(place, `one more request than needed${shown}: the answers so far are enough here`);
      }
      throw refuse(place, `${reveal ? `${what} is a request that this source does not know`
        : 'this request is not one that this source knows'}: ${best.wrong.join('; ')}`);
    }
    best.entry.left--;
    best.entry.isUsed = true;
    const { status = 200, headers = {}, body } = best.entry.exchange.response;
    lastStatus = status;
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response([204, 205, 304].includes(status) ? null : text, { status, headers });
  };

  return {
    fetch, calls, problems, unused: () => recorded.filter((entry) => !entry.isUsed).map(({ exchange }) => exchange),
  };
}

/* ─────────────────────────── results ─────────────────────────── */

/** Two spellings of one address are the same address. @param {string} address */
function addressOf(address) {
  if (!URL.canParse(address)) return address;
  const { origin, pathname, searchParams, hash } = new URL(address);
  return `${origin}${decoded(pathname)}?${[...searchParams].map(String).sort().join('&')}${hash}`;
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
 * Every place in which two JSON values differ. The order of the fields of an object does not matter. A recorded
 * `{ "$any": "text" }` stands for any text that is not empty: its wording is free.
 * @param {unknown} want @param {unknown} got @param {string} [at] name of the whole value
 * @returns {Difference[]}
 */
export function differencesOf(want, got, at = 'result') {
  if (JSON.stringify(want) === JSON.stringify(got)) return [];
  if (isRecord(want) && '$any' in want) {
    return typeof got === 'string' && got.trim() !== '' ? [] : [{ at, want: 'a short text', got: show(got), why: '' }];
  }
  if (Array.isArray(want) && Array.isArray(got)) {
    const [left, right] = [want.length, got.length].map((length) => `${length} entries`);
    if (left !== right) return [{ at, want: left, got: right, why: '' }];
    return want.flatMap((entry, i) => differencesOf(entry, got[i], `${at}[${i}]`));
  }
  if (isRecord(want) && isRecord(got)) {
    const names = [...new Set([...Object.keys(want), ...Object.keys(got)])];
    return names.flatMap((name) => differencesOf(want[name], got[name], `${at}.${name}`));
  }
  if (typeof want !== 'string' || typeof got !== 'string') return [{ at, want: show(want), got: show(got), why: '' }];
  const isAddress = /(?:^|\.)url$/.test(at);
  if (isAddress && addressOf(want) === addressOf(got)) return [];
  const [left, right] = fromParting(want, got);
  return [{ at, want: left, got: right, why: mistakeInText(want, got, isAddress) }];
}

/** @param {Difference} difference @param {string} field @param {boolean} reveal @returns {string} */
function lineOf({ want, got, why }, field, reveal) {
  if (got === 'nothing') {
    return `${field} is missing${reveal ? `: here it must be ${want}` : ', although the source has a value for it'}`;
  }
  if (want === 'nothing') {
    return `${field} must be left out here, because the source has no value for it${reveal ? `; it is ${got}` : ''}`;
  }
  if (!reveal) return `${field} is not what belongs to the answer of the source${inBrackets(why)}`;
  return `${field} must be ${want}, not ${got}${inBrackets(why)}`;
}

/**
 * The differences in words, one line for each field: a mistake that is in every entry is one mistake. A snippet that is
 * wrong together with the text is not named, because it is cut from the text.
 * @param {Difference[]} differences @param {boolean} [reveal] `false`: no line holds a value or the number of an entry
 * @returns {string[]}
 */
export function linesOf(differences, reveal = true) {
  /** @type {Map<string, { line: string, more: number }>} */
  const fields = new Map();
  for (const difference of differences) {
    const at = difference.at.replace(/^result\./, '');
    const field = at.replace(/\[\d+\]/g, '[n]');
    const known = fields.get(field);
    if (known) known.more++;
    else fields.set(field, { line: lineOf(difference, reveal ? at : field, reveal), more: 0 });
  }
  if ([...fields.keys()].some((field) => field.endsWith('.text'))) {
    for (const field of fields.keys()) if (field.endsWith('.snippet')) fields.delete(field);
  }
  return [...fields.values()].map(({ line, more }) => (
    more > 0 && reveal ? `${line} (the same field is wrong in ${more} more)` : line));
}
