// @ts-check
/**
 * For the pages: talking to the server, building page elements, showing what is wrong in a form.
 * `import { api, el, showFieldErrors } from './lib/api.js';` in a script directly in public/, loaded as a module.
 */

const TIMEOUT_MS = 30_000;
const ME = '/api/admin/me';

/** An answer that is not a success. `message` can be shown as it is. */
export class ApiError extends Error {
  /** @param {number} status 0 when the server was not reached @param {string} message @param {any} [error] */
  constructor(status, message, error = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    /** Messages by the name of the field. @type {Record<string, string>} */
    this.fields = error.fields ?? {};
    this.code = error.code ?? '';
  }
}

/** Sent by lib/router.js, and only by it, while the tests of the project run. */
const UNDER_TEST = 'X-Under-Test';

/**
 * For the tests: an answer that says so when a script reads a field that it does not have. Without this the script gets
 * `undefined` and goes on, and the page shows the wrong part or nothing. The data itself stays an ordinary object: only
 * its prototype, which is asked when there is no such field, is another one.
 * @param {any} value @param {string} what for the message @returns {any} the same value
 */
function namesItsFields(value, what) {
  if (typeof value !== 'object' || value === null) return value;
  const isList = Array.isArray(value);
  const inside = isList ? `an entry of ${what.replace(/^an entry of /, '')}` : what;
  for (const child of Object.values(value)) namesItsFields(child, inside);
  const known = isList ? `is a list with ${value.length} entries` : `has: ${Object.keys(value).join(', ') || 'nothing'}`;
  return Object.setPrototypeOf(value, new Proxy(Object.getPrototypeOf(value), {
    get(target, key, receiver) {
      // `then` is read by every await, `toJSON` by JSON.stringify, a number by a loop over a list.
      if (typeof key === 'symbol' || key in target || key === 'then' || key === 'toJSON' || (isList && /^\d+$/.test(key))) {
        return Reflect.get(target, key, receiver);
      }
      const error = new TypeError(`${what} has no field ${key}; it ${known}`);
      reportError(error); // also when the script catches it
      throw error;
    },
  }));
}

/** Proves to the server that a change comes from this page. Known once the owner is signed in. */
let csrf = '';

/** @param {string} method @param {string} path @param {unknown} body */
async function send(method, path, body) {
  /** @type {Response} */
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(csrf && method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(0, 'The server cannot be reached. Please check your connection and try again.');
  }
  const text = await response.text();
  let data = null;
  try {
    data = text === '' ? null : JSON.parse(text);
  } catch {
    if (response.ok) data = text;
  }
  if (response.ok) return { data, strict: response.headers.has(UNDER_TEST) };
  throw new ApiError(response.status, data?.error?.message ?? `The server reported an error (${response.status}).`,
    data?.error ?? {});
}

/**
 * Call the server: `await api('POST', '/api/notes', { text })`.
 * @param {string} method @param {string} path @param {unknown} [body] an object, or the values of a form:
 *   `Object.fromEntries(new FormData(form))`
 * @returns {Promise<any>} the answer
 * @throws {ApiError} with `message`, `status` and `fields`
 */
export async function api(method, path, body) {
  const verb = method.toUpperCase();
  let answer;
  try {
    answer = await send(verb, path, body);
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== 'csrf') throw err;
    // The page was loaded after signing in, or somebody signed in again in another tab. Nothing was done so far.
    csrf = (await send('GET', ME, undefined)).data.csrf;
    answer = await send(verb, path, body);
  }
  const { data, strict } = answer;
  if (typeof data?.csrf === 'string' && path.startsWith('/api/admin/')) csrf = data.csrf;
  return strict ? namesItsFields(data, `the answer of ${verb} ${path.split('?')[0]}`) : data;
}

/** Set as properties: the attribute of the same name only means the first value. */
const PROPERTIES = new Set(['value', 'checked', 'disabled', 'selected', 'hidden']);
/** Names of properties that people write in place of the attribute, or of a child. */
const OTHER_NAMES = new Map([['classname', 'class'], ['htmlfor', 'for']]);
const TEXTS = new Set(['textcontent', 'innertext']);
const ADDRESSES = new Set(['href', 'src', 'action', 'formaction']);
const SAFE_ADDRESS = new Set(['http:', 'https:', 'mailto:', 'tel:', 'blob:']);

/** @param {string} address @returns {string} `#` for `javascript:` and the like */
function safeAddress(address) {
  const url = URL.canParse(address, location.href) ? new URL(address, location.href) : null;
  return url && SAFE_ADDRESS.has(url.protocol) ? address : '#';
}

/** @param {HTMLElement} node @param {string} name @param {any} value */
function setAttribute(node, name, value) {
  const key = name.toLowerCase();
  if (/html$|^srcdoc$/.test(key)) throw new TypeError(`el() does not take "${name}": give the text as a child`);
  if (key.startsWith('on')) {
    if (typeof value !== 'function') throw new TypeError(`el(): "${name}" must be a function`);
    node.addEventListener(key.slice(2), value);
  } else if (TEXTS.has(key)) return; // el() has made it a child
  else if (key === 'style') node.style.cssText = value;
  // As in HTML, where <option disabled=""> is disabled; only an empty `value` is an empty text.
  else if (PROPERTIES.has(key)) /** @type {any} */ (node)[key] = value === '' && key !== 'value' ? true : value;
  else if (ADDRESSES.has(key)) node.setAttribute(key, safeAddress(String(value)));
  else if (value !== false) node.setAttribute(OTHER_NAMES.get(key) ?? name, value === true ? '' : String(value));
}

/**
 * Build an element. Children that are no elements become text, so nothing that people typed can change the page:
 * `el('li', { class: 'note' }, note.text, el('button', { onclick: remove }, 'Delete'))`.
 * @param {string} tag
 * @param {any} [attributes] `null` and `undefined` leave an attribute out; may itself be left out
 * @param {...any} children elements, texts, numbers or lists of them; `null` and `false` are left out
 * @returns {HTMLElement}
 */
export function el(tag, attributes, ...children) {
  const node = document.createElement(tag);
  const isChild = typeof attributes !== 'object' || Array.isArray(attributes) || attributes instanceof Node;
  if (isChild) children.unshift(attributes);
  else children.unshift(attributes?.textContent, attributes?.innerText);
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  // After the children: the value of a select can only be set when its options exist.
  if (!isChild) {
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value !== null && value !== undefined) setAttribute(node, name, value);
    }
  }
  return node;
}

/**
 * Show the messages next to their fields and go to the first one. Call it with `{}` to remove them.
 * @param {HTMLFormElement} form @param {Record<string, string>} fields `fields` of an ApiError
 */
export function showFieldErrors(form, fields) {
  for (const old of form.querySelectorAll('.field-error')) old.remove();
  for (const marked of form.querySelectorAll('[aria-invalid]')) {
    marked.removeAttribute('aria-invalid');
    marked.removeAttribute('aria-describedby');
  }
  /** @type {HTMLElement | null} */
  let first = null;
  for (const [name, message] of Object.entries(fields)) {
    const id = `error-${name}`;
    const note = el('p', { class: 'field-error', id }, message);
    const found = form.elements.namedItem(name);
    const control = /** @type {HTMLElement | null} */ (found instanceof RadioNodeList ? found[0] : found);
    if (!control || /** @type {any} */ (control).type === 'hidden') {
      form.prepend(note); // no field to put it next to
      continue;
    }
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', id);
    (control.closest('label') ?? control).after(note);
    first ??= control;
  }
  first?.focus();
}
