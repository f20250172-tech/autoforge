/**
 * Public pages: records the visit and sends the request form without leaving the page. Everything here is optional:
 * without JavaScript the browser sends the form itself (POST /interest).
 */
(() => {
  'use strict';

  /** The visit of this page view, shared by the scripts of the page. */
  const shared = /** @type {Window & { siteVisit?: Promise<any> }} */ (window);

  /** @param {string} id @returns {any} */
  const byId = (id) => document.getElementById(id);

  /* ------------------------------------------------------------------------------------------- visit */

  /** Resolves to `{ isNew, chatEnabled }`, or null. The chat waits for it, so that both use the same visitor. */
  async function recordVisit() {
    /** @type {Record<string, string>} */
    const utm = {};
    for (const [key, value] of new URLSearchParams(location.search)) {
      if (/^utm_(source|medium|campaign|term|content)$/.test(key)) utm[key.slice(4)] = value.slice(0, 100);
    }
    try {
      const res = await fetch('/api/visit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: location.pathname, referrer: document.referrer.split(/[?#]/)[0], utm }),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null; // Counting visits must never get in the visitor's way.
    }
  }

  shared.siteVisit = recordVisit();

  /* -------------------------------------------------------------------------------------------- menu */

  const menu = /** @type {HTMLDetailsElement | null} */ (document.querySelector('.nav-menu'));
  if (menu) {
    menu.addEventListener('click', (event) => {
      if (/** @type {Element} */ (event.target).closest('a')) menu.open = false;
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    });
    document.addEventListener('click', (event) => {
      if (!menu.contains(/** @type {Node} */ (event.target))) menu.open = false;
    });
  }

  /* -------------------------------------------------------------------------------------------- form */

  if (!byId('request-form')) return;
  const form = /** @type {HTMLFormElement} */ (byId('request-form'));

  const submit = /** @type {HTMLButtonElement} */ (byId('request-submit'));
  const message = byId('form-message');
  const submitLabel = submit.textContent;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let sending = false;

  // The checks below give better messages than the ones built into browsers.
  form.noValidate = true;

  /** @param {string} name @returns {any} form control */
  const control = (name) => (name === 'kind'
    ? form.querySelector('[name="kind"]:checked') ?? form.querySelector('[name="kind"]') : byId(`field-${name}`));

  /** @param {string} name @param {string} text '' removes the message */
  function setError(name, text) {
    const box = byId(`error-${name}`);
    if (!box) return;
    box.textContent = text;
    box.hidden = text === '';
    const input = control(name);
    if (text) input?.setAttribute('aria-invalid', 'true');
    else input?.removeAttribute('aria-invalid');
  }

  /** @param {string} text */
  function setMessage(text) {
    message.textContent = text;
    message.hidden = text === '';
  }

  function read() {
    const data = new FormData(form);
    /** @param {string} name */
    const text = (name) => String(data.get(name) ?? '').trim();
    return {
      kind: text('kind'),
      offeringKey: text('offeringKey'),
      message: text('message'),
      quantity: text('kind') === 'inquiry' ? '' : text('quantity'),
      name: text('name'),
      phone: text('phone'),
      email: text('email'),
      consent: data.get('consent') !== null,
      website: String(data.get('website') ?? ''),
    };
  }

  /** What can be told at once; the server checks everything again. @param {ReturnType<typeof read>} body */
  function problemsOf(body) {
    /** @type {Record<string, string>} */
    const problems = {};
    const { badInput } = byId('field-quantity').validity;
    if (badInput || (body.quantity && !/^[1-9]\d{0,3}$/.test(body.quantity))) {
      problems.quantity = 'Enter a whole number between 1 and 9999.';
    }
    if ([...body.name].length < 2) problems.name = 'Enter your name (2–80 characters).';
    if (!body.phone && !body.email) {
      problems.phone = 'Enter a phone number or an e-mail address.';
      problems.email = problems.phone;
    }
    if (body.phone && body.phone.replace(/\D/g, '').length < 6) {
      problems.phone = 'Enter a valid phone number including the country code, for example +1 555 010 0200.';
    }
    if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email)) {
      problems.email = 'Enter a valid e-mail address.';
    }
    if (!body.consent) problems.consent = 'Please agree to be contacted, otherwise we cannot answer you.';
    return problems;
  }

  /** @param {Record<string, string>} problems @param {string} text */
  function showProblems(problems, text) {
    for (const box of form.querySelectorAll('[data-error-for]')) {
      const name = box.getAttribute('data-error-for') ?? '';
      setError(name, typeof problems[name] === 'string' ? problems[name] : '');
    }
    setMessage(text);
    const first = [...form.querySelectorAll('[aria-invalid="true"]')][0];
    if (first) /** @type {HTMLElement} */ (first).focus();
    else if (text) message.focus();
  }

  /** @param {boolean} on */
  function setSending(on) {
    sending = on;
    submit.disabled = on;
    submit.textContent = on ? 'Sending…' : submitLabel;
    form.setAttribute('aria-busy', String(on));
  }

  /** @param {string} tag @param {string} [className] @param {string} [text] */
  function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  /** @param {string} label @param {string} href @param {string} className */
  function linkButton(label, href, className) {
    const link = /** @type {HTMLAnchorElement} */ (element('a', className, label));
    link.href = href;
    return link;
  }

  /** @param {{ orderCode?: string, whatsappLink?: string, whatsappNote?: string, confirmationNote?: string }} result */
  function showSuccess(result) {
    const code = typeof result.orderCode === 'string' ? result.orderCode : '';
    const panel = element('div', 'success-panel');
    panel.id = 'request-success';
    const title = element('h3', '', code ? 'Thank you, we have your order' : 'Thank you, we have your request');
    title.tabIndex = -1;
    panel.append(title);
    if (code) {
      panel.append(
        element('p', '', 'Your tracking code is'),
        element('p', 'tracking-code', code),
        element('p', '', 'Keep it: with this code you can see at any time how far your order is.'),
      );
    } else {
      panel.append(element('p', '', 'We will read it and get back to you with the contact details you gave us.'));
    }
    if (code && typeof result.confirmationNote === 'string') panel.append(element('p', 'hint', result.confirmationNote));
    if (typeof result.whatsappNote === 'string') panel.append(element('p', 'hint', result.whatsappNote));
    const buttons = element('p', 'button-row');
    // Relative on purpose: the absolute address from the server is only right when PUBLIC_URL is configured.
    if (code) buttons.append(linkButton('Track this order', `/track?code=${encodeURIComponent(code)}`, 'button'));
    if (typeof result.whatsappLink === 'string' && result.whatsappLink.startsWith('https://wa.me/')) {
      const link = linkButton('Continue on WhatsApp', result.whatsappLink, 'button button-quiet');
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      buttons.append(link);
    }
    const again = /** @type {HTMLButtonElement} */ (element('button', 'button button-quiet', 'Send another request'));
    again.type = 'button';
    again.addEventListener('click', () => {
      panel.remove();
      form.hidden = false;
      control('kind').focus();
    });
    buttons.append(again);
    panel.append(buttons);

    // The contact details stay for a second request; what it was about does not.
    for (const name of ['message', 'quantity', 'offeringKey']) control(name).value = '';
    form.hidden = true;
    form.after(panel);
    title.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    const body = read();
    const problems = problemsOf(body);
    if (Object.keys(problems).length > 0) {
      showProblems(problems, 'Please check the highlighted fields.');
      return;
    }
    showProblems({}, '');
    setSending(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      await shared.siteVisit;
      const res = await fetch('/api/interest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const answer = await res.json().catch(() => null);
      setSending(false);
      if (res.ok && answer?.ok) {
        showSuccess(answer);
        return;
      }
      const fields = answer?.error?.fields ?? {};
      showProblems(fields, answer?.error?.message
        ?? 'Your request could not be sent. Please try again in a moment.');
    } catch {
      setSending(false);
      submit.textContent = 'Try again';
      setMessage('We could not reach the server, so your request may not have arrived. Check your internet connection '
        + 'and try again. Nothing you typed is lost.');
      message.focus();
    } finally {
      clearTimeout(timer);
    }
  });

  // A message disappears as soon as the visitor starts to correct the field.
  form.addEventListener('input', (event) => {
    const { name } = /** @type {HTMLInputElement} */ (event.target);
    if (!name || byId(`error-${name}`)?.hidden !== false) return;
    setError(name, '');
    if (name === 'phone' || name === 'email') {
      // "Enter a phone number or an e-mail address" stands below both.
      const other = name === 'phone' ? 'email' : 'phone';
      if (!control(other).value.trim()) setError(other, '');
    }
  });

  const quantityField = byId('quantity-field');
  const showQuantity = () => {
    quantityField.hidden = control('kind').value === 'inquiry';
  };
  form.addEventListener('change', showQuantity);
  // Browsers restore form fields after "back" without an event.
  addEventListener('pageshow', showQuantity);
  showQuantity();

  /* --------------------------------------------------------------------------------- offering cards */

  for (const link of document.querySelectorAll('a[data-offering]')) {
    link.addEventListener('click', (event) => {
      const { ctrlKey, metaKey, shiftKey } = /** @type {MouseEvent} */ (event);
      if (ctrlKey || metaKey || shiftKey) return;
      event.preventDefault();
      byId('request-success')?.remove();
      form.hidden = false;
      const select = control('offeringKey');
      select.value = link.getAttribute('data-offering') ?? '';
      setError('offeringKey', '');
      byId('request-card').scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      select.focus({ preventScroll: true });
    });
  }
})();
