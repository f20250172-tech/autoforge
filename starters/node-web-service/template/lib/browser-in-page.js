// @ts-check
/**
 * The part of lib/browser-testing.js that runs inside the page. `inPage` is sent there as text, so it can use nothing
 * from outside of itself. Nothing here needs a right that the security policy of the site takes away.
 */

/**
 * @typedef {object} Job
 * @property {'look' | 'page' | 'point' | 'fill' | 'filled' | 'select' | 'options' | 'password'} what
 * @property {string | null} [selector]  null: the password field that the job `password` has found
 * @property {string} [text]             `point`: only an element that shows this text
 * @property {string} [beside]           `point`: of several, the one that is nearest to this text, in the same entry
 * @property {string} [value]
 * @property {boolean} [submit]          `point`: the button that sends the form of the element
 * @property {boolean} [checked]         `point`: the element is a box to tick, wanted in this state
 */

/**
 * @param {Job} job
 * @returns {any} `{ problem }` when it cannot be done now, with `final: true` when waiting changes nothing
 */
export function inPage(job) {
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
  /** @param {any} node @returns {string} why nobody can see it; '' when it is visible */
  const whyHidden = (node) => {
    for (let at = node; at; at = at.parentElement) {
      const { display, opacity } = page.getComputedStyle(at);
      if (display !== 'none' && opacity !== '0') continue;
      const cause = display !== 'none' ? 'has the style opacity: 0'
        : at.hidden ? 'has the attribute hidden' : 'has the style display: none';
      return at === node ? `it ${cause}` : `it is inside ${name(at)}, which ${cause}`;
    }
    const { visibility, display } = page.getComputedStyle(node);
    if (visibility !== 'visible') return `it has the style visibility: ${visibility}`;
    if (!area(node) && ![...node.querySelectorAll('*')].some(area)) return 'it is empty and takes no room';
    const box = node.getBoundingClientRect();
    const outside = box.right + page.scrollX <= 0 || box.bottom + page.scrollY <= 0;
    if (area(node) && outside) return 'it is outside of the page';
    if (display !== 'contents' && node.checkVisibility?.() === false) return 'it is inside something that is closed';
    return '';
  };
  const textOf = (/** @type {any} */ node) => {
    if (node.localName === 'select') return tidy([...node.selectedOptions].map((one) => one.label).join(', '));
    return tidy(/^(?:input|textarea)$/.test(node.localName) ? node.value : node.innerText);
  };
  const isButton = (/** @type {any} */ node) => (
    node.localName === 'button' || /^(?:submit|button|image|reset)$/.test(node.type ?? ''));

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
    return { items: found.slice(0, 200).map((node) => {
      const why = whyHidden(node);
      const style = node.hidden && why === '' ? page.getComputedStyle(node).display : '';
      return { name: name(node), why, text: textOf(node), style };
    }) };
  }

  const wanted = job.text === undefined ? found : found.filter((node) => (
    (isButton(node) && node.localName === 'input' ? tidy(node.value) : textOf(node)).includes(tidy(job.text))));
  if (wanted.length === 0) {
    if (found.length === 0) return { problem: `no element matches "${job.selector}"`, missing: true };
    return { problem: `no element that matches "${job.selector}" shows the text ${quote(job.text)}. `
      + `They show: ${found.slice(0, 10).map((node) => quote(textOf(node))).join(', ')}` };
  }
  let node = wanted.find((one) => whyHidden(one) === '') ?? wanted[0];
  if (job.beside !== undefined) {
    // How far up one has to go from each until the text is there: the button of the entry itself has the shortest way.
    const steps = wanted.filter((one) => whyHidden(one) === '').map((one) => {
      let [at, up] = [one, 0];
      while (at && !textOf(at).includes(tidy(job.beside))) [at, up] = [at.parentElement, up + 1];
      return { one, up: at ? up : Infinity };
    }).sort((a, b) => a.up - b.up);
    if (steps.length === 0 || steps[0].up === Infinity) return { problem: `the page shows no ${quote(job.beside)} beside "${job.selector}"` };
    if (steps[1]?.up === steps[0].up) return { problem: `several elements that match "${job.selector}" are equally near to ${quote(job.beside)}` };
    node = steps[0].one;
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

  if (job.what === 'point') {
    node.closest('[target]')?.removeAttribute('target'); // it opens here and not in a window that no test sees
    node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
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
