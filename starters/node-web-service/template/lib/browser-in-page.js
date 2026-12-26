// @ts-check
/**
 * The part of lib/browser-testing.js that runs inside the page. `inPage` is sent there as text, so it can use nothing
 * from outside of itself. Nothing here needs a right that the security policy of the site takes away.
 */

/**
 * @typedef {object} Job
 * @property {'look' | 'page' | 'point' | 'fill' | 'filled' | 'select' | 'options' | 'password'} what
 * @property {string | null} [selector]  null: the password field that the job `password` has found
 * @property {string} [text]             `point`: only an element that shows this text; `look`: which elements show it
 * @property {[string, string]} [pattern] `look`: the same with a regular expression, its source and flags
 * @property {string} [beside]           `point`: of several, the one in the entry that shows this other text
 * @property {string} [value]
 * @property {boolean} [submit]          `point`: the button that sends the form of the element
 * @property {boolean} [checked]         `point`: the element is a box to tick, wanted in this state
 */

/**
 * @param {Job} job @param {typeof import('./browser-beside.js').besideText} besideText sent into the page as well
 * @returns {any} `{ problem }` when it cannot be done now, with `final: true` when waiting changes nothing
 */
export function inPage(job, besideText) {
  const page = /** @type {any} */ (globalThis);
  const { document } = page;
  const FOUND = Symbol.for('password field of the sign-in');
  const tidy = (/** @type {any} */ text) => String(text ?? '').replace(/\s+/g, ' ').trim();
  const quote = (/** @type {any} */ text) => JSON.stringify(tidy(text).slice(0, 300));

  /** @param {any} node @returns {string} its opening tag, short */
  const name = (node) => {
    const parts = ['id', 'name', 'type', 'class'].filter((key) => node.getAttribute(key))
      .slice(0, 2).map((key) => ` ${key}="${node.getAttribute(key).slice(0, 60)}"`);
    return `<${node.localName}${parts.join('')}>`;
  };
  const area = (/** @type {any} */ node) => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  /** Do something while the page has one more style. A layer, because its !important wins over that of the page.
   * @template T @param {string} css @param {() => T} fn @returns {T} */
  const withStyle = (css, fn) => {
    const before = [...document.adoptedStyleSheets];
    const sheet = new page.CSSStyleSheet();
    sheet.replaceSync(`@layer driver { * { ${css} !important } }`);
    document.adoptedStyleSheets = [...before, sheet];
    try {
      return fn();
    } finally {
      document.adoptedStyleSheets = before;
    }
  };

  /* ---------------------------------------------------------------------------------- what a person can see */

  /** Whether it hides what is behind it. Only a background is certain: a picture may have holes. @param {any} node */
  const isOpaque = (node) => {
    const [, comma, slash] = /,\s*([\d.]+)\)$|\/\s*([\d.]+)\)$/.exec(
      page.getComputedStyle(node).backgroundColor.replace(/^rgb\(.*/, '')) ?? [];
    if (Number(comma ?? slash ?? 1) < 0.95) return false;
    for (let at = node; at; at = at.parentElement) if (Number(page.getComputedStyle(at).opacity) < 0.95) return false;
    return true;
  };
  const ACROSS = [0.5, 0.05, 0.95, 0.25, 0.75];
  /**
   * Look at the places where it is drawn, as the page is scrolled now.
   * @param {any} node @param {any} target it, or something inside when it has no size of its own
   * @returns {string} why it cannot be seen there
   */
  const whyNotInView = (node, target) => {
    // Nothing that is inert, as all behind an open dialog, is found at a point.
    const dialog = [...document.querySelectorAll('dialog:modal')].at(-1);
    const inert = node.closest('[inert]') !== null || (dialog !== undefined && !dialog.contains(node));
    let cover = null;
    let inView = false;
    for (const box of [...target.getClientRects()].slice(0, 8)) {
      const [left, top] = [Math.max(box.left, 0), Math.max(box.top, 0)];
      const width = Math.min(box.right, page.innerWidth) - left;
      const height = Math.min(box.bottom, page.innerHeight) - top;
      if (width <= 0 || height <= 0) continue;
      if (inert) return '';
      inView = true;
      for (const down of ACROSS) {
        for (const across of ACROSS) {
          for (const one of document.elementsFromPoint(left + width * across, top + height * down)) {
            if (node.contains(one)) return '';
            if (one.contains(node) || !isOpaque(one)) continue;
            cover ??= one;
            break;
          }
        }
      }
    }
    if (!inView) return 'it is outside of what the page can show, also after scrolling to it';
    // First whether a parent cuts it off: what else lies at that point does not cover it then.
    const drawn = target.getBoundingClientRect();
    for (let at = target; at; at = at.parentElement) {
      const { overflowX, overflowY, display, clip, clipPath } = page.getComputedStyle(at);
      if (!/^(?:auto|)$/.test(clip) || clipPath !== 'none') {
        return `${at === node ? 'it' : `it is inside ${name(at)}, which`} is cut off by the style clip`;
      }
      if ((overflowX === 'visible' && overflowY === 'visible') || /^(?:inline|contents)$/.test(display)) continue;
      const box = at.getBoundingClientRect();
      const empty = at.clientWidth === 0 || at.clientHeight === 0;
      const apart = box.right <= drawn.left || box.left >= drawn.right || box.bottom <= drawn.top || box.top >= drawn.bottom;
      if (!empty && !apart) continue;
      const cause = empty ? `is closed: it has no ${at.clientHeight > 0 ? 'width' : 'height'}` : 'cuts it off';
      return at === node ? `it ${cause}` : `it is inside ${name(at)}, which ${cause}`;
    }
    return cover ? `it is covered by ${name(cover)}` : 'it is cut off: no part of it is shown';
  };
  let reachable = false;
  /** Every element can be found at a point meanwhile. @template T @param {() => T} fn @returns {T} */
  const withAllReachable = (fn) => {
    if (reachable) return fn();
    reachable = true;
    try {
      return withStyle('pointer-events: all', fn);
    } finally {
      reachable = false;
    }
  };
  /** The same after scrolling to it, as far as a person can scroll. The page is left as it was. @param {any} node */
  const whyOutOfSight = (node) => withAllReachable(() => {
    const target = area(node) ? node : [...node.querySelectorAll('*')].find(area);
    if (whyNotInView(node, target) === '') return '';
    const root = document.documentElement;
    const before = [];
    for (let at = target.parentElement; at; at = at.parentElement) {
      // The style of the body counts for the window, unless the root has one of its own.
      const styled = at === root && page.getComputedStyle(root).overflowY === 'visible' ? document.body : at;
      const { overflowX, overflowY } = page.getComputedStyle(styled);
      before.push({ at, left: at.scrollLeft, top: at.scrollTop, x: overflowX, y: overflowY });
    }
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const fixed = (/** @type {string} */ overflow) => overflow === 'hidden' || overflow === 'clip';
    for (const { at, left, top, x, y } of before) {
      if (fixed(x)) at.scrollTo({ left, behavior: 'instant' });
      if (fixed(y)) at.scrollTo({ top, behavior: 'instant' });
    }
    const why = whyNotInView(node, target);
    for (const { at, left, top } of before) at.scrollTo({ left, top, behavior: 'instant' });
    return why;
  });
  const hasRoom = (/** @type {any} */ node) => area(node) || [...node.querySelectorAll('*')].some(area);
  /** @param {any} node @param {(at: any) => string} causeAt @returns {string} the first cause in it or around it */
  const outward = (node, causeAt) => {
    for (let at = node; at; at = at.parentElement) {
      const cause = causeAt(at);
      if (cause !== '') return at === node ? `it ${cause}` : `it is inside ${name(at)}, which ${cause}`;
    }
    return '';
  };
  /** Why it is not there for a person. Not so when it is only covered, cut off or outside: then nothing took it away.
   * @param {any} node @returns {string} '' when it is there, seen or not */
  const whyGone = (node) => {
    const none = outward(node, (at) => (page.getComputedStyle(at).display !== 'none' ? ''
      : at.hidden ? 'has the attribute hidden' : 'has the style display: none'));
    if (none !== '') return none;
    const { visibility, display } = page.getComputedStyle(node);
    if (visibility !== 'visible') return `it has the style visibility: ${visibility}`;
    if (display !== 'contents' && node.checkVisibility?.() === false) {
      const closed = node.parentElement?.closest('details:not([open])');
      return `it is inside ${closed ? name(closed) : 'something'}, which is closed`;
    }
    return !hasRoom(node) && textOf(node) === '' ? 'it is empty and takes no room' : '';
  };
  /** @param {any} node @returns {string} why nobody can see it; '' when it is visible */
  const whyHidden = (node) => whyGone(node)
    || outward(node, (at) => (page.getComputedStyle(at).opacity === '0' ? 'has the style opacity: 0' : ''))
    || (hasRoom(node) ? whyOutOfSight(node) : 'it is closed: it takes no room');

  /* ------------------------------------------------------------------------------------------------- texts */

  const textOf = (/** @type {any} */ node) => {
    if (node.localName === 'select') return tidy([...node.selectedOptions].map((one) => one.label).join(', '));
    return tidy(/^(?:input|textarea)$/.test(node.localName) ? node.value : node.innerText);
  };
  const isLetter = (/** @type {string} */ sign) => /^[\p{L}\p{N}]$/u.test(sign);
  /** Whether no word goes on at this place of a text. @param {string} text @param {number} at */
  const wordEnds = (text, at) => !isLetter(text.charAt(at - 1)) || !isLetter(text.charAt(at));
  /** Where a text holds another one. @param {string} text @param {string} part @returns {number[]} */
  const placesOf = (text, part) => [...Array(text.length).keys()].filter((at) => part !== '' && text.startsWith(part, at));
  /**
   * Whether a shown text holds a wanted one. The words must be there as written, with one exception: the first letter
   * may be a capital or not where the words begin the text or a sentence, because "No dates are open." is the message
   * "no dates are open" (a real build lost a finished step over that capital). Anywhere else another letter is another
   * word: "Deleted" is not in "The note could not be deleted", nor "Booked" in "Not possible: booked by somebody else",
   * nor "Open" in "opening failed". A test that waits for the one must not pass on the other.
   * @param {string} text @param {any} part
   */
  const has = (text, part) => {
    const want = tidy(part);
    if (text.includes(want)) return true;
    const first = want.charAt(0);
    const other = first === first.toLowerCase() ? first.toUpperCase() : first.toLowerCase();
    if (other === first) return false;
    const same = other + want.slice(1);
    return placesOf(text, same).some((at) => (at === 0 || /[.!?] $/.test(text.slice(0, at))) && wordEnds(text, at + same.length));
  };
  /** The texts as they are written, before the style changes their letters. @param {() => any} fn */
  const asWritten = (fn) => withStyle('text-transform: none', fn);
  /**
   * Which elements show a text, for an action that must take the right one: when one of them has it as whole words, only
   * those count ("Ann" is not "Annabel" then, nor "Go" "Google"), otherwise its letters as written, and only then `has`.
   * @param {any[]} nodes @param {any} part @returns {(node: any) => boolean}
   */
  const showing = (nodes, part) => {
    const want = tidy(part);
    const isWhole = (/** @type {string} */ text) => placesOf(text, want)
      .some((at) => wordEnds(text, at) && wordEnds(text, at + want.length));
    const ways = [isWhole, (/** @type {string} */ text) => text.includes(want), (/** @type {string} */ text) => has(text, want)]
      .map((fits) => (/** @type {any} */ node) => fits(textOf(node)) || fits(asWritten(() => textOf(node))));
    return ways.find((shows) => nodes.some(shows)) ?? ways[2];
  };
  const isDrawn = (/** @type {any} */ node) => page.getComputedStyle(node).display !== 'none';
  /** The smallest elements that show a text.
   * @param {any} node @param {(text: string) => boolean} fits @returns {any[]} */
  const smallest = (node, fits) => {
    const inside = [...node.children].filter((one) => isDrawn(one) && fits(textOf(one)))
      .flatMap((one) => smallest(one, fits));
    const own = [...node.childNodes].filter((one) => one.nodeType === 3).map((one) => one.data).join(' ');
    return inside.length === 0 || fits(tidy(own)) ? [node, ...inside] : inside;
  };

  if (job.what === 'page') {
    return {
      ready: document.readyState === 'complete',
      path: page.location.pathname,
      ids: [...document.querySelectorAll('[id]')].map((node) => node.id).slice(0, 40),
      text: tidy(document.body?.innerText).slice(0, 400),
    };
  }
  if (job.what === 'password') {
    const fields = [...document.querySelectorAll('input[type="password"]')].filter((node) => whyHidden(node) === '');
    page[FOUND] = fields.find((node) => node.name === 'password') ?? fields[0];
    return page[FOUND] ? {} : { problem: 'the page shows no password field' };
  }

  /** @type {any[]} */
  let found;
  try {
    found = job.selector === null ? [page[FOUND]].filter((node) => node?.isConnected)
      : [...document.querySelectorAll(job.selector)];
  } catch {
    return { final: true, problem: `"${job.selector}" is no CSS selector. Write one like "#send", "form button" or `
      + '"[name=email]"' };
  }
  if (job.what === 'look') {
    const pattern = job.pattern && new RegExp(...job.pattern);
    const fits = (/** @type {string} */ text) => (
      pattern ? text.search(pattern) >= 0 : has(text, job.text));
    const asked = pattern !== undefined || job.text !== undefined;
    const written = asWritten(() => found.map(textOf));
    const items = found.map((node, i) => ({ node, text: textOf(node), written: written[i] }));
    const fitting = asked ? items.filter((item) => fits(item.text) || fits(item.written)) : [];
    const describe = (/** @type {typeof items[0]} */ { node, text, written: plain }) => {
      const why = whyHidden(node);
      const style = node.hidden && why === '' ? page.getComputedStyle(node).display : '';
      const item = { name: name(node), why, text, written: plain, style, shown: false, unseen: '',
        there: whyGone(node) === '', hiddenBy: why };
      if (!asked || !item.there) return item;
      item.there = false;
      if (!(fits(text) || fits(plain))) return item;
      // The element is there, but the text may be in a part of it that is closed.
      const parts = /** @type {any[]} */ (fits(text) ? smallest(node, fits) : asWritten(() => smallest(node, fits)));
      const hidden = parts.slice(0, 50).map((one) => ({ one, why: one === node ? why : whyHidden(one) }));
      const left = hidden.find((part) => part.why === '') ?? hidden.find((part) => whyGone(part.one) === '');
      Object.assign(item, { there: left !== undefined, hiddenBy: left?.why ?? '', shown: left?.why === '' });
      if (!item.shown && why === '') item.unseen = `${name(hidden[0].one)} is not visible: ${hidden[0].why}`;
      return item;
    };
    return withAllReachable(() => {
      const left = [];
      for (const one of asked ? fitting : items.slice(200).filter((item) => whyGone(item.node) === '').slice(0, 1)) {
        const item = describe(one);
        if (item.shown) return { items: [item] };
        if (item.there && left.length === 0) left.push(item);
      }
      return { items: [...items.slice(0, 200).map(describe), ...left] };
    });
  }

  const wanted = job.text === undefined ? found : found.filter(showing(found, job.text));
  if (wanted.length === 0) {
    if (found.length === 0) return { problem: `no element matches "${job.selector}"`, missing: true };
    return { problem: `no element that matches "${job.selector}" shows the text ${quote(job.text)}. `
      + `They show: ${found.slice(0, 10).map((node) => quote(textOf(node))).join(', ')}` };
  }
  let node = wanted.find((one) => whyHidden(one) === '') ?? wanted[0];
  if (job.beside !== undefined) {
    const text = job.beside;
    const shows = showing([document.body], text);
    if (!shows(document.body)) return { problem: `the page shows no ${quote(text)} beside "${job.selector}"` };
    const visible = wanted.filter((one) => whyHidden(one) === '');
    if (visible.length === 0) return { problem: `the element ${name(node)} is not visible: ${whyHidden(node)}` };
    const what = `"${job.selector}"${job.text === undefined ? '' : ` and shows ${quote(job.text)}`}`;
    const { problem, meant } = besideText({ wanted: visible, what, text: quote(text), shows, textOf, name, quote });
    if (problem) return { problem };
    node = meant;
  }

  if (job.submit) {
    let around = node.form ?? node.parentElement;
    const visible = (/** @type {string} */ selector) => (
      [...around.querySelectorAll(selector)].find((one) => whyHidden(one) === ''));
    while (!node.form && around.parentElement && !visible('button, input[type="submit"]')) {
      around = around.parentElement;
    }
    const empty = [...(node.form?.elements ?? [])].find((one) => one.willValidate && !one.validity.valid);
    if (empty && !node.form.noValidate) {
      return { problem: `the browser does not send the form, because of ${name(empty)}: ${empty.validationMessage}` };
    }
    node = visible('button:not([type="button"]):not([type="reset"]), input[type="submit"]')
      ?? visible('button, input[type="button"]');
    if (!node) return { problem: 'the form with the password field has no visible button' };
  }
  if (job.checked !== undefined) {
    if (!/^(?:checkbox|radio)$/.test(node.type ?? '')) {
      return { final: true, problem: `${name(node)} is no checkbox or radio button` };
    }
    if (node.checked === job.checked) return { done: true };
    // Many pages hide the box itself and draw another one in its label.
    if (whyHidden(node) !== '') node = [...(node.labels ?? [])].find((one) => whyHidden(one) === '') ?? node;
  }

  const why = whyHidden(node);
  if (why !== '') return { problem: `the element ${name(node)} is not visible: ${why}` };
  if (node.matches(':disabled')) return { problem: `the element ${name(node)} is disabled` };

  if (/^(?:point|fill|select)$/.test(job.what)) {
    node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  }
  if (job.what === 'point') {
    node.closest('[target]')?.removeAttribute('target'); // it opens here and not in a window that no test sees
    const box = [...node.getClientRects()].find((one) => one.width > 0 && one.height > 0)
      ?? node.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    const top = document.elementFromPoint(x, y);
    if (top && !node.contains(top) && !top.contains(node) && top.closest('label')?.control !== node) {
      return { problem: `the element ${name(node)} is covered by ${name(top)}, so a click does not reach it` };
    }
    return { x, y };
  }

  if (job.what === 'options') {
    if (node.localName !== 'select') return { final: true, problem: `${name(node)} is no <select>` };
    return { options: [...node.options].filter((one) => !one.disabled && !one.hidden).map((one) => tidy(one.label)) };
  }
  if (job.what === 'select') {
    if (node.localName !== 'select') return { final: true, problem: `${name(node)} is no <select>. Use page.click` };
    const options = [...node.options];
    const option = options.find((one) => one.value === job.value)
      ?? options.find((one) => tidy(one.label) === tidy(job.value));
    if (!option || option.disabled || option.parentElement.disabled) {
      const all = options.map((one) => `${quote(one.value)} (${tidy(one.label)}${one.disabled ? ', disabled' : ''})`);
      return { problem: `${name(node)} has no option ${quote(job.value)} that can be chosen. `
        + `It has: ${all.slice(0, 30).join(', ') || 'no options'}` };
    }
    node.focus();
    option.selected = true;
    for (const type of ['input', 'change']) node.dispatchEvent(new page.Event(type, { bubbles: true }));
    return { done: true };
  }

  const type = node.localName === 'textarea' ? 'text' : node.localName === 'input' ? node.type : '';
  if (/^(?:|checkbox|radio|file|submit|button|image|reset|hidden)$/.test(type) && !node.isContentEditable) {
    const instead = node.localName === 'select' ? 'Use page.select'
      : /^(?:checkbox|radio)$/.test(type) ? 'Use page.check' : 'Name the input or textarea itself';
    return { final: true, problem: `nothing can be typed into ${name(node)}. ${instead}` };
  }
  if (node.readOnly) return { problem: `the element ${name(node)} is read-only` };
  if (job.what === 'filled') {
    node.blur(); // the person goes on, and the page hears of the change
    const now = node.isContentEditable ? node.innerText : node.value;
    // A page may write what was typed in another form, such as a phone number with spaces. Lost text is a mistake.
    const [is, typed] = [tidy(now), tidy(job.value)];
    if (is === typed || (is !== '' && !typed.startsWith(is))) return { done: true };
    const longest = node.maxLength > 0 ? ` It takes at most ${node.maxLength} characters.` : '';
    return { final: true, problem: `${name(node)} contains ${quote(now)} after typing ${quote(job.value)}.${longest}` };
  }
  node.focus();
  if (/^(?:date|time|datetime-local|month|week|color|range)$/.test(type)) {
    // These are not typed but chosen in a small window of the browser.
    Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value')?.set?.call(node, job.value);
    if (node.value !== job.value) {
      return { final: true, problem: `${name(node)} does not take ${quote(job.value)}. A field of the type ${type} `
        + `takes a value like ${/** @type {Record<string, string>} */ ({
          date: '2026-05-31', time: '14:30', 'datetime-local': '2026-05-31T14:30', month: '2026-05', week: '2026-W22',
          color: '#336699',
        })[type] ?? 'a number between its min and max'}` };
    }
    for (const event of ['input', 'change']) node.dispatchEvent(new page.Event(event, { bubbles: true }));
    return { done: true };
  }
  if (node.isContentEditable) page.getSelection().selectAllChildren(node);
  else node.select();
  document.execCommand('delete');
  return {};
}
