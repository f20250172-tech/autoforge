// @ts-check
/**
 * Visitor journeys in a real browser: `npm run test:e2e`. Needs Playwright (`npm install --no-save playwright` and
 * `npx playwright install chromium`); without it the file reports that and succeeds.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { minimalConfig, startTestApp, waitUntil } from '../helpers.js';

/** Headless Chromium says so in its own signature and would count as a bot. */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 '
  + 'Safari/537.36';
const PROBE = '<img src=x onerror=alert(1)><script>alert(2)</script>';

const config = minimalConfig({
  business: { name: 'Oak & Co', whatsappNumber: '15550001111' },
  offerings: [{ key: 'table', name: 'Tables', priceFrom: 100, leadTime: '3 weeks' }, { key: 'desk', name: 'Desks' }],
  faq: [{ q: 'Which woods do you use?', a: 'Oak, walnut and ash.' }],
  chat: { assistantName: 'Maya', greeting: "Hi! I'm Maya. How can I help?" },
});

/** @returns {any} */
function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return null;
  }
}

const playwright = loadPlaywright();
if (!playwright) console.log('Browser tests skipped: Playwright is not installed.');
const options = { skip: playwright ? false : 'Playwright is not installed', timeout: 60_000 };

/** @type {any} */
let browser;
before(async () => {
  browser = await playwright?.chromium.launch();
});
after(async () => {
  await browser?.close();
});

/**
 * An app of its own and one page in a fresh browser profile. Fails the test on script errors and dialogs.
 * @param {import('node:test').TestContext} t @param {Record<string, any>} [contextOptions]
 */
async function visit(t, contextOptions = {}) {
  const site = await startTestApp({ config });
  t.after(site.close);
  const context = await browser.newContext({ userAgent: USER_AGENT, viewport: { width: 1280, height: 800 },
    ...contextOptions });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  /** @type {string[]} */
  const problems = [];
  context.on('page', (/** @type {any} */ page) => {
    page.on('dialog', (/** @type {any} */ dialog) => {
      problems.push(`dialog: ${dialog.message()}`);
      void dialog.dismiss();
    });
    page.on('pageerror', (/** @type {Error} */ err) => problems.push(`script error: ${err.message}`));
    page.on('console', (/** @type {any} */ message) => {
      if (/Content Security Policy/.test(message.text())) problems.push(message.text());
    });
  });
  const page = await context.newPage();
  return { site, context, page, problems };
}

/** @param {any} page @param {string} text */
const theirs = (page, text) => page.locator('.chat-theirs .chat-bubble', { hasText: text });

/** @param {any} page @param {string} text */
async function write(page, text) {
  await page.locator('#chat-input').fill(text);
  await page.locator('#chat-input').press('Enter');
}

/** @param {any} page @param {Record<string, string>} fields */
async function fillForm(page, fields) {
  for (const [name, value] of Object.entries(fields)) await page.locator(`#field-${name}`).fill(value);
}

test('first visit: teaser, chat, hand-off, order, tracking; a reload keeps the chat', options, async (t) => {
  const { site, page, context, problems } = await visit(t);
  await page.goto(site.url);
  const teaser = page.locator('.chat-teaser');
  assert.equal(await teaser.count(), 0, 'not at once');
  await teaser.waitFor();
  await teaser.getByText("Hi! I'm Maya").click();
  await page.getByRole('dialog', { name: 'Chat with Oak & Co' }).waitFor();
  assert.equal(await teaser.count(), 0);
  await theirs(page, 'How can I help?').waitFor();

  await write(page, 'Which woods do you use?');
  await theirs(page, 'Oak, walnut and ash').waitFor();
  assert.equal(await page.locator('.chat-chips').isVisible(), false);
  await page.locator('#chat-input').fill('first line');
  await page.locator('#chat-input').press('Shift+Enter');
  assert.equal(await page.locator('#chat-input').inputValue(), 'first line\n');

  await write(page, 'Can I talk to a person?');
  await page.locator('.chat-notice', { hasText: 'Waiting for a team member' }).waitFor();
  const { items } = site.app.services.chat.listConversations();
  await site.app.services.chat.sendAdminMessage(items[0].id, 'Hello, this is Ben. See https://oak.example/a?b=1.');
  await page.locator('.chat-notice', { hasText: 'A team member joined' }).waitFor();
  const link = theirs(page, 'this is Ben').locator('a');
  assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('rel'), await link.getAttribute('target')],
    ['https://oak.example/a?b=1', 'noopener noreferrer', '_blank']);

  await page.locator('#chat-input').fill('a draft');
  const before = await page.locator('.chat-message').count();
  await page.reload();
  await theirs(page, 'this is Ben').waitFor();
  assert.equal(await page.locator('.chat-message').count(), before, 'the history is complete and nothing is doubled');
  assert.equal(await page.locator('#chat-input').inputValue(), 'a draft');
  await page.keyboard.press('Tab');
  await page.locator('.chat-close').click();
  await page.locator('.chat-panel').waitFor({ state: 'hidden' });

  await site.app.services.chat.sendAdminMessage(items[0].id, 'Are you still there?');
  await page.locator('.chat-badge', { hasText: '1' }).waitFor();
  assert.match(await page.locator('.chat-launcher').getAttribute('aria-label'), /1 new message/);

  await page.locator('a[data-offering="desk"]').click();
  assert.equal(await page.locator('#field-offeringKey').inputValue(), 'desk');
  await page.locator('#request-submit').click();
  await page.locator('#error-name', { hasText: 'Enter your name' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'field-name');
  await page.getByLabel('Place an order').check();
  await fillForm(page, { name: 'Ann Lee', phone: '123456', message: 'Oak, please' });
  await page.locator('#field-consent').check();
  await page.locator('#request-submit').click();
  await page.locator('#error-phone', { hasText: 'country code' }).waitFor(); // only the server knows
  await fillForm(page, { phone: '+1 555 010 0200' });
  await page.locator('#request-submit').click();
  const code = await page.locator('#request-success .tracking-code').textContent();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.match(await page.getByText('Continue on WhatsApp').getAttribute('href'),
    /^https:\/\/wa\.me\/15550001111\?text=/);
  await page.getByText('Track this order').click();
  await page.waitForURL(`**/track?code=${code}`);
  await page.locator('[aria-current="step"]', { hasText: 'Order received' }).waitFor();

  await page.waitForTimeout(3500);
  assert.equal(await page.locator('.chat-teaser').count(), 0, 'the teaser never comes back');
  assert.equal(site.app.services.visitors.list().total, 1, 'one person, one visitor');
  assert.equal((await context.cookies()).length, 1);
  assert.deepEqual(problems, []);
  assert.deepEqual(site.errors(), []);
});

test('replies arrive by polling when the event stream is blocked', options, async (t) => {
  const { site, page, problems } = await visit(t);
  let attempts = 0;
  await page.route('**/api/chat/stream', (/** @type {any} */ route) => {
    attempts++;
    return route.abort();
  });
  await page.goto(site.url);
  await page.locator('.chat-launcher').click();
  await theirs(page, 'How can I help?').waitFor();
  await waitUntil(() => attempts >= 2, { timeoutMs: 8000, what: 'two failed streams' });
  await write(page, 'Which woods do you use?');
  await theirs(page, 'Oak, walnut and ash').waitFor();
  const { items } = site.app.services.chat.listConversations();
  await site.app.services.chat.sendAdminMessage(items[0].id, 'Ben here.');
  await theirs(page, 'Ben here.').waitFor();
  await page.locator('.chat-notice', { hasText: 'A team member joined' }).waitFor();
  assert.equal(await page.locator('.chat-message').count(), 4);
  assert.deepEqual(problems, []);
});

test('a tunnel that accepts the stream but holds back its events is noticed', options, async (t) => {
  const { site, page } = await visit(t);
  await page.route('**/api/chat/stream', () => {}); // never answered
  await page.goto(site.url);
  // An event source that opens and then stays silent, like behind a buffering proxy.
  await page.addInitScript(() => {
    window.EventSource = /** @type {any} */ (class extends EventTarget {
      constructor() {
        super();
        setTimeout(() => this.dispatchEvent(new Event('open')), 10);
      }

      close() {}
    });
  });
  await page.reload();
  await page.locator('.chat-launcher').click();
  await write(page, 'Which woods do you use?');
  await theirs(page, 'Oak, walnut and ash').waitFor();
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('support-chat') ?? '{}').pollOnly === true);
  const { items } = site.app.services.chat.listConversations();
  await site.app.services.chat.sendAdminMessage(items[0].id, 'Ben here.');
  // By polling: up to two intervals, so that a busy computer does not fail the test for a reply that does arrive.
  await theirs(page, 'Ben here.').waitFor({ timeout: 12_000 });
});

test('a message that could not be sent can be sent again, once', options, async (t) => {
  const { site, page } = await visit(t);
  await page.goto(site.url);
  await page.locator('.chat-launcher').click();
  await theirs(page, 'How can I help?').waitFor();
  let broken = true;
  await page.route('**/api/chat/messages', async (/** @type {any} */ route) => {
    if (!broken) return route.continue();
    broken = false;
    await route.fetch(); // reaches the server, but the answer is lost
    return route.abort();
  });
  await write(page, 'Which woods do you use?');
  await theirs(page, 'Oak, walnut and ash').waitFor();
  // The chat asks the server and finds out by itself that the message had arrived.
  await page.waitForFunction(() => !document.querySelector('.chat-pending, .chat-failed'));

  await page.context().setOffline(true);
  await write(page, 'Second question');
  await page.locator('.chat-failed', { hasText: 'Second question' }).waitFor();
  await page.context().setOffline(false);
  await page.locator('.chat-retry').last().click();
  await page.locator('.chat-mine:not(.chat-failed):not(.chat-pending)', { hasText: 'Second question' }).waitFor();
  const { items } = site.app.services.chat.listConversations();
  const own = site.app.services.chat.listMessages(items[0].id).filter((/** @type {any} */ m) => m.direction === 'in');
  assert.deepEqual(own.map((/** @type {any} */ m) => m.body), ['Which woods do you use?', 'Second question']);
});

test('keyboard only: open, write, send, close', options, async (t) => {
  const { site, page, problems } = await visit(t);
  await page.goto(site.url);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'skip-link');
  for (let i = 0; i < 80; i++) {
    if (await page.evaluate(() => document.activeElement?.classList.contains('chat-launcher'))) break;
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
  await theirs(page, 'How can I help?').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'chat-input');
  await page.keyboard.type('Which woods do you use?');
  await page.keyboard.press('Enter');
  await theirs(page, 'Oak, walnut and ash').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.chat-panel').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'chat-launcher');
  assert.deepEqual(problems, []);
});

test('markup typed by a visitor stays text', options, async (t) => {
  const { site, page, problems } = await visit(t);
  await page.goto(site.url);
  await page.locator('.chat-launcher').click();
  await write(page, `${PROBE} javascript:alert(3) https://x.example/"onmouseover=alert(4)`);
  const bubble = page.locator('.chat-mine .chat-bubble');
  await bubble.waitFor();
  assert.ok((await bubble.textContent()).startsWith(PROBE));
  assert.equal(await page.locator('#support-chat img, #support-chat script').count(), 0);
  assert.equal(await bubble.locator('a').count(), 1);
  assert.equal(await bubble.locator('a').getAttribute('href'), 'https://x.example/');
  const { items } = site.app.services.chat.listConversations();
  await site.app.services.chat.sendAdminMessage(items[0].id, PROBE);
  await theirs(page, PROBE).waitFor();
  await page.locator('.chat-close').click();
  await fillForm(page, { name: PROBE, email: 'a@b.example', message: PROBE });
  await page.locator('#field-consent').check();
  await page.locator('#request-submit').click();
  await page.locator('#request-success').waitFor();
  await page.goto(`${site.url}/track?code=${encodeURIComponent(PROBE)}`);
  await page.locator('#track-error', { hasText: '<img' }).waitFor();
  await page.waitForTimeout(200);
  assert.deepEqual(problems, []);
});

test('small phone: the chat fills the screen, nothing is wider than 320 px', options, async (t) => {
  const { site, page } = await visit(t, { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true,
    reducedMotion: 'reduce' });
  for (const address of ['/', '/track', '/privacy', '/nope']) {
    await page.goto(site.url + address);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), address);
  }
  await page.goto(site.url);
  await page.locator('.nav-menu summary').click();
  await page.locator('.nav-menu').getByText('Questions').click();
  assert.equal(await page.locator('.nav-menu nav').isVisible(), false);
  await page.locator('.chat-launcher').click();
  await theirs(page, 'How can I help?').waitFor();
  const box = await page.locator('.chat-panel').boundingBox();
  assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 320, 568]);
  assert.equal(await page.locator('main').getAttribute('inert'), '');
  await page.locator('.chat-close').click();
  assert.equal(await page.locator('main').getAttribute('inert'), null);
});

test('the form works without JavaScript', options, async (t) => {
  const { site, page } = await visit(t, { javaScriptEnabled: false, reducedMotion: 'reduce' });
  await page.goto(`${site.url}/?offering=desk`);
  await fillForm(page, { name: 'Ann Lee', email: 'ann@x.example' });
  await page.getByLabel('Place an order').check();
  await page.locator('#field-consent').check();
  await page.locator('#request-submit').click();
  await page.getByText('Track this order').click();
  await page.getByRole('heading', { name: 'Desks' }).waitFor();
});
