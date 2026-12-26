// @ts-check
/**
 * The random id of a browser. Whoever knows it is this visitor, so it stays between the browser and the service: it is
 * in a cookie that no script can read, no log line contains it, an answer that contains it is not sent, and a request
 * that brings it anywhere else is refused, so it is never in what is stored as a text.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { HttpError } from './errors.js';
import { cookie } from './security.js';

/** The id of a browser is kept for a year after its first visit. */
const VISITOR_SEC = 365 * 24 * 60 * 60;
/** So many ids that were given out are remembered; the oldest makes room. */
const MAX_KNOWN = 10_000;
const LENGTH = 22;
const FORM = /^[\w-]{22}$/;

/** What belongs to the request that runs now. @type {AsyncLocalStorage<{ id: string, admin: boolean }>} */
const current = new AsyncLocalStorage();

/** For log lines: without the id of the visitor whose request runs. @param {string} text */
export const hideVisitor = (text) => {
  const id = current.getStore()?.id;
  return id ? text.replaceAll(id, '[hidden]') : text;
};

/** @param {string} cookieSuffix tells the cookies of several projects on one computer apart */
export function createVisitors(cookieSuffix) {
  const NAME = `visitor_${cookieSuffix}`;
  /**
   * Only ids that were made here since the start. One that a browser brings could be invented: whoever sent a public
   * code as a cookie would otherwise stop every answer that contains this code.
   * @type {Set<string>}
   */
  const known = new Set();

  return {
    /** Run what answers one request. @template T @param {() => T} fn @returns {T} */
    during: (fn) => current.run({ id: '', admin: false }, fn),

    /**
     * The id of a browser. A page brings it before its scripts run, because two of their first requests at the same
     * moment would get two. A program that only asks routes gets a cookie when a handler asks for the id.
     * @param {import('node:http').ServerResponse} res @param {Record<string, string>} cookies @param {boolean} secure
     */
    of(res, cookies, secure) {
      const request = current.getStore() ?? { id: '', admin: false };
      request.id = FORM.test(cookies[NAME] ?? '') ? cookies[NAME] : '';
      return () => {
        if (request.id === '') {
          request.id = randomBytes(16).toString('base64url');
          if (known.size >= MAX_KNOWN) known.delete(String(known.keys().next().value));
          known.add(request.id);
          res.appendHeader('Set-Cookie', cookie(NAME, request.id, { secure, maxAgeSec: VISITOR_SEC }));
        }
        return request.id;
      };
    },

    /**
     * A visitor can read the own id in the browser. Sent as a text and stored, it would stop every answer that shows
     * this text, for everybody.
     * @param {unknown[]} sent all that a handler gets, except the cookie of the id: texts, lists and objects of them
     * @throws {HttpError} 400 when the id of any visitor is in it, also inside of a longer word
     */
    requireNoneSent(sent) {
      const own = current.getStore()?.id ?? '';
      const holds = (/** @type {string} */ text) => {
        if (own !== '' && text.includes(own)) return true;
        for (const [run] of known.size === 0 ? [] : text.matchAll(/[\w-]{22,}/g)) {
          for (let at = 0; at + LENGTH <= run.length; at++) if (known.has(run.slice(at, at + LENGTH))) return true;
        }
        return false;
      };
      const left = [...sent];
      while (left.length > 0) {
        const one = left.pop();
        if (typeof one === 'object' && one !== null) for (const [key, value] of Object.entries(one)) left.push(key, value);
        else if (typeof one === 'string' && holds(one)) {
          throw new HttpError(400, 'This request contains something that cannot be used here. Please change what you entered.');
        }
      }
    },

    /** Whether this is the cookie of the id. @param {string} name */
    isCookie: (name) => name === NAME,

    /** The answer comes from a route of the owner, who may see which entries belong to one visitor. */
    answersOwner() {
      const request = current.getStore();
      if (request) request.admin = true;
    },

    /**
     * @param {unknown} body what the handler returned @param {string} sent the same as it would be sent
     * @param {Record<string, string | string[]>} headers
     * @throws {Error} when the id of this visitor would be sent, or to somebody else than the owner that of another one
     */
    requireNone(body, sent, headers) {
      const { id = '', admin = false } = current.getStore() ?? {};
      const all = [sent, ...Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'set-cookie').flat(2)];
      const found = id !== '' && all.some((text) => String(text).includes(id)) ? id
        : admin || known.size === 0 ? undefined
          : all.flatMap((text) => String(text).split(/[^\w-]+/)).find((word) => word !== id && known.has(word));
      if (found === undefined) return;
      let field = '';
      if (typeof body === 'object' && !(body instanceof Uint8Array)) {
        JSON.stringify(body, (key, value) => {
          if (typeof value === 'string' && value.includes(found)) field ||= ` in the field "${key}"`;
          return value;
        });
      }
      throw new Error(`The answer contains the secret id of ${found === id ? 'this' : 'another'} visitor${field}, so it was `
        + "not sent. Use visitor only to find the visitor's own rows; never send it. To mark them, send mine: true.");
    },
  };
}
