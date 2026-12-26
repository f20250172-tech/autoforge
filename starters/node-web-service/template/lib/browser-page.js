// @ts-check
/**
 * For lib/browser-testing.js: one page in the browser, and what a test can do with it. Every action waits until it is
 * possible, at most a few seconds, and every failure says what was expected and what the page showed instead.
 */
import { besideText } from './browser-beside.js';
import { inPage } from './browser-in-page.js';
import { pause } from './browser-program.js';
import { createWatch } from './browser-watch.js';
import { errorMessage, namesWhatExists } from './errors.js';
import { serverErrorDigest } from './testing.js';

/** @typedef {import('./browser-in-page.js').Job} Job */
/** @typedef {import('./browser-watch.js').Send} Send */
/** @typedef {import('./browser-watch.js').Asked} Asked */
/** @typedef {Awaited<ReturnType<typeof import('./testing.js').startTestService>>} Site */
/** @typedef {Awaited<ReturnType<typeof openPage>>} Page */
/**
 * `why`: nobody can see it, or ''; `text`: as a person reads it; `written`: before the style changes its letters;
 * `shown`: the text that was asked for can be seen in it; `unseen`: it is there and cannot be seen; `there`: the element
 * or, when one was asked for, the text is in the page, neither removed nor hidden; `hiddenBy`: why it is not seen then
 * @typedef {{ name: string, why: string, text: string, written: string, style: string, shown: boolean,
 *   unseen: string, there: boolean, hiddenBy: string }} Item
 */

/** How long something may take to appear in the page. */
export const WAIT_MS = 4000;
/** So long nothing may be loading before the page counts as finished with what it was doing. */
const QUIET_MS = 50;
const LOGIN = '/api/admin/login';

/**
 * These three take a selector and nothing else. A second argument used to be ignored: a test that meant "this entry
 * is gone" then waited for the whole list to vanish, or passed for another reason.
 * @param {string} action @param {string} selector @param {unknown[]} more
 */
function onlySelector(action, selector, more) {
  if (more.length === 0) return;
  throw new TypeError(`page.${action}('${selector}') takes a selector and nothing else. For a text use `
    + `page.waitForText(selector, text) or page.waitForTextGone(selector, text).`);
}

const PAGE_MEMBERS = ['click(selector, text)', 'fill(selector, value)', 'select(selector, option)',
  'check(selector, true or false)', 'text(selector)', 'isVisible(selector)', 'waitForText(selector, text)',
  'waitForTextGone(selector, text)', 'options(selector)', 'waitForVisible(selector)', 'waitForHidden(selector)', 'signInAsOwner()', 'open(address)', 'errors'];

/** @type {WeakMap<object, { asked: Asked[], holds: (name: string, args: any[]) => Promise<boolean> }>} */
const insides = new WeakMap();
/** For test/foundation/project-pages-browser.test.js: what a page has asked for. @param {Page} page */
export const requestsOf = (page) => insides.get(page)?.asked ?? [];
/** For AutoForge: whether a wait would be over at once. @param {Page} page @param {string} name @param {any[]} args */
export const holdsNow = async (page, name, args) => await insides.get(page)?.holds(name, args) ?? false;

/**
 * @param {import('./browser-watch.js').Connection} connection @param {Site} site @param {string} address
 * @param {number} waitMs
 */
export async function openPage(connection, site, address, waitMs) {
  if (typeof site?.url !== 'string' || typeof site.signInAsAdmin !== 'function') {
    throw new TypeError("browser.open(site, '/index.html'): site must be what startTestService returned: "
      + 'const site = await startTestService(createApp)');
  }
  const watch = createWatch(site.url, (method, path) => {
    const line = site.logs.findLast((text) => text.includes(` ${method} ${path} failed: `));
    return line === undefined ? '' : serverErrorDigest(line.trim());
  });
  const { browserContextId } = await connection.send('Target.createBrowserContext');
  const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
  /** @type {Send} */
  const send = (method, params) => connection.send(method, params, sessionId);
  connection.listen(sessionId, (method, params) => {
    watch.onEvent(method, params);
    // alert() and confirm() stop the page until somebody answers: the person agrees.
    if (method === 'Page.javascriptDialogOpening') {
      void send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }
  });
  await Promise.all(['Page', 'Runtime', 'Network', 'Log'].map((domain) => send(`${domain}.enable`)));
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  /** @param {Job} job @returns {Promise<any>} */
  const run = async (job) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${inPage})(${JSON.stringify(job)}, ${besideText})`, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  /** While a page is left for another one there is nothing to ask. @param {Job} job @returns {Promise<any>} */
  const ask = async (job) => {
    try {
      return await run(job);
    } catch (err) {
      if (/context|navigated|frame/i.test(errorMessage(err))) return { problem: 'the page is still loading' };
      throw err;
    }
  };

  /** Wait until the page has finished what it was doing. One that never stops loading is looked at as it is. */
  let [patience, limit] = [WAIT_MS, waitMs]; // `limit`: how long an action or a wait is tried
  const settle = async () => {
    const deadline = Date.now() + patience;
    await pause(QUIET_MS); // what a click starts is heard of a moment later
    while (Date.now() < deadline) {
      if (watch.quietFor() >= QUIET_MS && (await ask({ what: 'page' })).ready && watch.quietFor() >= QUIET_MS) return;
      await pause(10);
    }
    patience = WAIT_MS / 10; // it did not finish once, and need not be waited for as long again
  };

  /** @param {string} what @returns {Promise<Error>} with everything that helps to find the cause */
  const failure = async (what) => {
    const { path = '', ids = [], text = '' } = await ask({ what: 'page' });
    const lines = [`${what.replace(/\.$/, '')}.`,
      `The page ${path} shows: ${text === '' ? '(nothing)' : JSON.stringify(text)}`];
    if (what.includes('no element matches')) {
      lines.push(`It has these ids: ${ids.map((/** @type {string} */ id) => `#${id}`).join(', ') || '(none)'}`);
    }
    const refused = watch.asked.filter((one) => one.status >= 400 && one.path !== '/favicon.ico').slice(-5)
      .map((one) => `${one.method} ${one.path} → ${one.status}`);
    if (refused.length > 0) lines.push(`Requests of the page that were refused: ${refused.join(', ')}`);
    const errors = watch.errors();
    if (errors.length > 0) lines.push('Errors in the page:', ...errors.slice(0, 5).map((error) => `- ${error}`));
    return new Error(lines.join('\n'));
  };

  /**
   * Try until it works or the time is over. @template T
   * @param {string} what for the message @param {() => Promise<T | { problem: string, final?: boolean }>} attempt
   * @returns {Promise<T>}
   */
  const until = async (what, attempt) => {
    const deadline = Date.now() + limit;
    for (;;) {
      const result = /** @type {any} */ (await attempt());
      if (!result?.problem) return result;
      if (result.final || Date.now() > deadline) throw await failure(`${what}: ${result.problem}`);
      await pause(25);
    }
  };

  /** @param {string} what @param {Omit<Job, 'what'>} job */
  const clickOn = async (what, job) => {
    const at = await until(what, () => ask({ what: 'point', ...job }));
    if (at.done) return;
    const mouse = { x: at.x, y: at.y, button: 'left', clickCount: 1 };
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { ...mouse, type, ...(type === 'mouseMoved' ? { button: 'none' } : {}) });
    }
    await settle();
  };
  /** @param {string} what @param {string | null} selector @param {string} value */
  const type = async (what, selector, value) => {
    const { done } = await until(what, () => ask({ what: 'fill', selector, value }));
    if (done) return;
    if (value !== '') await send('Input.insertText', { text: value });
    await until(what, () => ask({ what: 'filled', selector, value }));
  };
  /** @param {string} selector @param {string | RegExp} [wanted] a text to look for @returns {Promise<Item[]>} */
  const look = async (selector, wanted) => {
    const { items, problem, final } = await ask({ what: 'look', selector,
      ...(wanted instanceof RegExp ? { pattern: [wanted.source, wanted.flags] } : { text: wanted }) });
    if (final) throw await failure(problem);
    return items ?? [];
  };
  /** Why nobody can see it. @param {string} selector @param {Item[]} items */
  const unseen = (selector, items) => (items.length === 0 ? `no element matches "${selector}"`
    : `the element ${items[0].name} is not visible: ${items[0].why}`);

  /** @param {string} target */
  const go = async (target) => {
    if (typeof target !== 'string' || !target.startsWith('/')) {
      throw new TypeError(`An address of the site begins with "/", for example '/index.html', not `
        + JSON.stringify(target));
    }
    patience = WAIT_MS;
    const before = watch.asked.length;
    const { errorText } = await send('Page.navigate', { url: site.url + target });
    if (errorText && errorText !== 'net::ERR_ABORTED') throw new Error(`The page ${target} did not open: ${errorText}`);
    await settle();
    const answer = watch.asked.slice(before).find((one) => one.type === 'Document');
    if (answer && answer.status >= 400) {
      throw await failure(`The page ${target} did not open: the service answered ${answer.status}`);
    }
  };

  /** Give this browser the session of an owner who has signed in elsewhere. */
  const takeSession = async () => {
    const { cookieJar } = await site.signInAsAdmin();
    for (const cookie of cookieJar.header().split('; ')) {
      const at = cookie.indexOf('=');
      const [name, value] = [cookie.slice(0, at), cookie.slice(at + 1)];
      await send('Network.setCookie', { url: site.url, name, value, httpOnly: true });
    }
    await send('Page.reload');
    await settle();
  };

  const signInWithForm = async () => {
    const what = 'page.signInAsOwner()';
    await until(what, () => ask({ what: 'password' }));
    await type(what, null, site.adminPassword);
    const before = watch.asked.length;
    await clickOn(what, { selector: null, submit: true });
    const answer = /** @type {Asked} */ (await until(what, async () => (
      watch.asked.slice(before).find((one) => one.path === LOGIN && one.method === 'POST')
        ?? { problem: `after a click on the button of the sign-in form the page did not send POST ${LOGIN} `
          + '{ password }' })));
    if (answer.status !== 200) {
      throw await failure(`${what}: the page sent POST ${LOGIN}, but the right password was answered with `
        + `${answer.status}. The page must send { password } with what was typed`);
    }
    await until(what, async () => {
      const { items } = await ask({ what: 'look', selector: null });
      if (!items || items.length === 0 || items[0].why !== '') return {};
      return { problem: `the sign-in worked (POST ${LOGIN} → 200), but the page still shows the sign-in form with `
        + `${items[0].name}${stillShown(items[0])}. After the sign-in the page must hide the form and show the part `
        + 'of the owner' };
    });
  };

  const actions = {
    /**
     * Click the first visible element; with `text` the first that shows this text.
     * With `beside`: the only one in the entry that shows this other text:
     * `page.click('button', 'Delete', { beside: 'Ann' })`.
     * @param {string} selector @param {string} [text] @param {{ beside?: string }} [options]
     */
    async click(selector, text, options = {}) {
      const { beside, ...others } = options;
      const wrong = typeof text === 'object' ? JSON.stringify(text) : Object.keys(others)[0];
      if (wrong !== undefined || (beside !== undefined && String(beside).trim() === '')) {
        throw new TypeError(`page.click('${selector}', …) cannot use ${wrong ?? 'an empty text'}. Write `
          + `page.click('${selector}', 'text of the button', { beside: 'text of the entry' })`);
      }
      await clickOn(`page.click('${selector}'${text === undefined ? '' : `, '${text}'`})`, { selector, text, beside });
    },
    /** Type into a field, in place of what it contains. @param {string} selector @param {string | number} value */
    async fill(selector, value) {
      await type(`page.fill('${selector}', …)`, selector, String(value));
    },
    /**
     * Choose in a `<select>`, by the value or the text of an option.
     * @param {string} selector @param {string | number} option
     */
    async select(selector, option) {
      const value = String(option);
      await until(`page.select('${selector}', '${value}')`, () => ask({ what: 'select', selector, value }));
      await settle();
    },
    /** Tick a checkbox or radio button. @param {string} selector @param {boolean} [checked] */
    async check(selector, checked = true) {
      const what = `page.check('${selector}', ${checked})`;
      await clickOn(what, { selector, checked });
      await until(what, async () => {
        const state = await ask({ what: 'point', selector, checked });
        if (state.done || state.missing) return {};
        return { problem: state.problem ?? 'a click did not change it', final: true };
      });
    },
    /**
     * What a person reads in the element, with the letters as they are written also when a style shows others
     * (text-transform), or the value of a field; '' when it is hidden. @param {string} selector
     */
    async text(selector) {
      await settle();
      const { all } = /** @type {{ all: Item[] }} */ (await until(`page.text('${selector}')`, async () => {
        const all = await look(selector);
        return all.length > 0 ? { all } : { problem: `no element matches "${selector}"` };
      }));
      return all.find((item) => item.why === '')?.written ?? '';
    },
    /** Whether a person can see such an element now. @param {string} selector @param {...unknown} more @returns {Promise<boolean>} */
    async isVisible(selector, ...more) {
      onlySelector('isVisible', selector, more);
      await settle();
      return (await look(selector)).some((item) => item.why === '');
    },
    /** @param {string} selector @param {string | RegExp} expected a part of the text is enough */
    async waitForText(selector, expected) {
      if (!(expected instanceof RegExp) && (typeof expected !== 'string' || expected.trim() === '')) {
        throw new TypeError(`page.waitForText('${selector}', text) needs the text that is expected, not `
          + JSON.stringify(expected));
      }
      const wanted = typeof expected === 'string' ? expected.replace(/\s+/g, ' ').trim() : expected;
      const shown = typeof wanted === 'string' ? JSON.stringify(wanted) : wanted;
      await until(`page.waitForText('${selector}', …) waited for ${shown}`,
        async () => {
          const items = await look(selector, wanted);
          if (items.some((item) => item.shown)) return {};
          const visible = items.filter((item) => item.why === '');
          const unseenText = visible.find((item) => item.unseen !== '')?.unseen;
          if (unseenText) return { problem: `the text is there, but the element ${unseenText}` };
          if (visible.length === 0) return { problem: unseen(selector, items) };
          return { problem: `the element ${visible[0].name} shows instead: `
            + visible.slice(0, 10).map((item) => JSON.stringify(item.text.slice(0, 300))).join(', ') };
        });
    },
    /**
     * Until no element that matches has the text any more, for example an entry of a list that was deleted. A text that
     * is only covered, cut off or out of view is still there: something that failed may lie over it.
     * @param {string} selector @param {string} text
     */
    async waitForTextGone(selector, text) {
      const gone = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (gone === '') throw new TypeError(`page.waitForTextGone('${selector}', text) needs the text that must go`);
      await settle();
      await until(`page.waitForTextGone('${selector}', '${gone}')`, async () => {
        const left = (await look(selector, gone)).find((item) => item.there);
        if (!left) return {};
        return { problem: `the element ${left.name} still ${left.shown ? 'shows' : 'has'} `
          + `${JSON.stringify(left.text.slice(0, 300))}${left.shown ? '' : `: ${stillThere(left)}`}` };
      });
    },
    /** The texts of all options of a `<select>` that can be chosen now. @param {string} selector @returns {Promise<string[]>} */
    async options(selector) {
      await settle();
      return (await until(`page.options('${selector}')`, () => ask({ what: 'options', selector }))).options;
    },
    /** @param {string} selector @param {...unknown} more */
    async waitForVisible(selector, ...more) {
      onlySelector('waitForVisible', selector, more);
      await until(`page.waitForVisible('${selector}')`, async () => {
        const items = await look(selector);
        return items.some((item) => item.why === '') ? {} : { problem: unseen(selector, items) };
      });
    },
    /** Until it is removed or hidden, or empty; also when there never was one. One that is only covered, cut off or out of
     * view is still there. @param {string} selector @param {...unknown} more */
    async waitForHidden(selector, ...more) {
      onlySelector('waitForHidden', selector, more);
      await settle();
      await until(`page.waitForHidden('${selector}')`, async () => {
        const items = (await look(selector)).filter((item) => item.there);
        const left = items.find((item) => item.why === '') ?? items[0];
        if (!left) return {};
        return { problem: left.why === '' ? `the element ${left.name} is still visible${stillShown(left)}`
          : `the element ${left.name} is not gone: ${stillThere(left)}` };
      });
    },
    /**
     * Sign in as the owner through the form that the page shows, as the owner does it, and make sure that the form is
     * gone afterwards. `{ form: false }`: only give the browser a session and load the page again.
     * @param {{ form?: boolean }} [options]
     */
    async signInAsOwner({ form = true } = {}) {
      await settle();
      await (form ? signInWithForm() : takeSession());
      await settle();
    },
    /** Go to another address in the same browser window, with the same cookies. @param {string} target */
    async open(target) {
      await go(target);
    },
  };
  // The message is about the page; the line that a reader needs is the one in the test.
  for (const [name, action] of Object.entries(actions)) {
    /** @type {any} */ (actions)[name] = async (/** @type {any[]} */ ...args) => {
      const here = new Error();
      try {
        return await /** @type {any} */ (action)(...args);
      } catch (err) {
        throw atCaller(err, here, `page.${name}(${args.length === 0 ? '' : JSON.stringify(args[0])})`);
      }
    };
  }
  const page = /** @type {typeof actions & { readonly errors: string[] }} */ (actions);
  Object.defineProperty(page, 'errors', { enumerable: true, get: () => watch.errors() });
  Object.setPrototypeOf(page, namesWhatExists('page', PAGE_MEMBERS,
    ' It is not the page object of Playwright or Puppeteer.'));
  insides.set(page, { asked: watch.asked, holds: (name, args) => {
    limit = -1; // one look
    return /** @type {any} */ (page)[name](...args).then(() => true, () => false).finally(() => { limit = waitMs; });
  } });
  await go(address);
  return page;
}

/** @param {{ hiddenBy: string }} item */
const stillThere = ({ hiddenBy: why }) => `it is still in the page, ${why.startsWith('it is ') ? why.slice(6) : `but ${why}`}. `
  + 'Gone is what was removed or hidden. Whether a person can see it now, page.isVisible(selector) tells';

/** @param {{ text: string, style: string }} item */
const stillShown = ({ text, style }) => (text === '' ? '' : ` and shows ${JSON.stringify(text.slice(0, 200))}`)
  + (style === '' ? '' : `. It has the attribute hidden, but the style display: ${style} shows it anyway: add `
    + '[hidden] { display: none !important; } to the style sheet');

/**
 * @param {unknown} err @param {Error} here made when the test called @param {string} what the test called
 * @returns {Error} with the lines of the test
 */
function atCaller(err, here, what) {
  const error = err instanceof Error ? err : new Error(String(err));
  if (!/page\.\w+\(|^The page |^An address /.test(error.message)) error.message = `${what}: ${error.message}`;
  const frames = String(here.stack).split('\n')
    .filter((line) => /^\s+at /.test(line) && !line.includes(import.meta.url));
  error.stack = `${error.name}: ${error.message}\n${frames.join('\n')}`;
  return error;
}
