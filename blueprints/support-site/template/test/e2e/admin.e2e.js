// @ts-check
/**
 * The owner's day in a real browser: `npm run test:e2e`. Needs Playwright (`npm install --no-save playwright` and
 * `npx playwright install chromium`); without it the file reports that and succeeds.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { ADMIN, CookieJar, minimalConfig, startTestApp, waitUntil } from '../helpers.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 '
  + 'Safari/537.36';
const PROBE = '<img src=x onerror=alert(1)>';
const OWNER = '+44 20 7946 0000';

const config = minimalConfig({
  business: { name: 'Oak & Co' },
  offerings: [{ key: 'table', name: 'Tables', priceFrom: 100, leadTime: '3 weeks' }],
  faq: [{ q: 'Which woods do you use?', a: 'Oak, walnut and ash.' }],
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
if (!playwright) console.log('Admin browser tests skipped: Playwright is not installed.');
const options = { skip: playwright ? false : 'Playwright is not installed', timeout: 60_000 };

/** @type {any} */
let browser;
before(async () => {
  browser = await playwright?.chromium.launch();
});
after(async () => {
  await browser?.close();
});

/** @param {import('node:test').TestContext} t @param {{ viewport?: { width: number, height: number } }} [context] */
async function setUp(t, { viewport = { width: 1280, height: 850 } } = {}) {
  const site = await startTestApp({ config });
  t.after(site.close);
  site.app.settings.setMany({ 'whatsapp.ownerNumber': OWNER, 'whatsapp.autoReply': 'all' });
  const context = await browser.newContext({ viewport, userAgent: USER_AGENT });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  /** @type {string[]} */
  const problems = [];
  page.on('dialog', (/** @type {any} */ dialog) => {
    problems.push(`dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  page.on('pageerror', (/** @type {Error} */ err) => problems.push(`script error: ${err.message}`));
  page.on('console', (/** @type {any} */ message) => {
    if (/Content Security Policy/.test(message.text())) problems.push(message.text());
  });

  /** @param {string} path @param {any} body @param {CookieJar} [cookieJar] */
  const visitor = async (path, body, cookieJar = site.jar) => {
    const res = await site.request('POST', path, { body, cookieJar, headers: { 'user-agent': USER_AGENT } });
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  const signIn = async (password = ADMIN.password) => {
    await page.getByLabel('User name').fill(ADMIN.username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };
  /** @param {string} name */
  const heading = (name) => page.getByRole('heading', { level: 1, name, exact: true });
  /** @param {string} name */
  const menu = (name) => page.locator('.sidebar nav').getByRole('link', { name }).click();
  return { site, page, problems, visitor, signIn, heading, menu };
}

/** @param {any} page @param {string} text */
const toast = (page, text) => page.locator('.toast').getByText(text, { exact: true }).first().waitFor();

test('from the first message to the finished order', options, async (t) => {
  const { site, page, problems, visitor, signIn, heading, menu } = await setUp(t);
  await visitor('/api/visit', { path: '/' });
  await page.goto(`${site.url}/admin/`);
  await signIn('wrong-password');
  await page.getByText('The user name or password is not correct.').waitFor();
  await signIn();
  await heading('Overview').waitFor();
  assert.match(await page.locator('.kpi', { hasText: 'Visitors today' }).innerText(), /\n1\n/);

  await t.test('a chat appears live, is answered, taken over and handed back', async () => {
    await menu('Inbox');
    await page.getByText('No conversations yet').waitFor();
    await visitor('/api/chat/messages', { text: 'Do you make round tables?' });
    const row = page.locator('.chat-row');
    await row.waitFor();
    assert.equal(await row.locator('.dot').count(), 1, 'unread');
    await page.locator('.sidebar .badge', { hasText: '1' }).waitFor();
    await row.click();
    const log = page.getByRole('log', { name: 'Messages' });
    await log.getByText('Do you make round tables?').waitFor();
    await row.locator('.dot').waitFor({ state: 'detached' });

    await page.getByRole('button', { name: 'Take over' }).click();
    await page.getByRole('button', { name: 'Hand back to assistant' }).waitFor();
    await page.getByLabel('Reply').fill('Yes, up to 1.60 m.');
    await page.getByLabel('Reply').press('Shift+Enter');
    await page.getByLabel('Reply').pressSequentially('Shall I send a drawing?');
    await page.getByLabel('Reply').press('Enter');
    await log.getByText('Shall I send a drawing?').waitFor();
    assert.equal(await page.getByLabel('Reply').inputValue(), '');
    const seen = await site.request('GET', '/api/chat', { cookieJar: site.jar });
    assert.equal(seen.json.messages.at(-1).body, 'Yes, up to 1.60 m.\nShall I send a drawing?');

    await visitor('/api/chat/messages', { text: 'Yes please' });
    await log.getByText('Yes please').waitFor();
    await page.getByRole('button', { name: 'Hand back to assistant' }).click();
    await page.getByRole('button', { name: 'Take over' }).waitFor();
  });

  await t.test('a lead becomes an order and moves two stages', async () => {
    await visitor('/api/interest', {
      name: 'Ann Lee', phone: '+15550100200', kind: 'quote', offeringKey: 'table', message: 'Oak, 1.40 m', consent: true,
    });
    await menu('Leads');
    await page.getByRole('link', { name: 'Ann Lee' }).click();
    await page.getByRole('button', { name: 'Convert to order' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('What is ordered').fill('Round oak table');
    await dialog.getByLabel('Amount').fill('450.50');
    await dialog.getByRole('button', { name: 'Create order' }).click();
    await heading('Round oak table').waitFor();

    await page.getByLabel('Note for the customer').fill('We start on Monday.');
    assert.equal(await page.getByLabel('Notify the customer on WhatsApp').isChecked(), true);
    await page.getByRole('button', { name: 'Update order' }).click();
    await page.locator('.step-current', { hasText: 'Confirmed' }).waitFor();
    await page.getByRole('button', { name: 'Update order' }).click();
    await page.locator('.step-current', { hasText: 'In progress' }).waitFor();
    await page.locator('.history').getByText('We start on Monday.').waitFor();
  });

  await t.test('WhatsApp shows the messages, and the simulator answers', async () => {
    await menu('WhatsApp');
    const table = page.getByRole('table', { name: 'WhatsApp messages' });
    const update = table.getByRole('row').filter({ hasText: 'We start on Monday.' });
    await update.getByText('Simulated').waitFor();
    const phone = page.locator('.phone-screen');
    await page.getByLabel('Message from this phone').fill('What do you offer?');
    await page.getByLabel('Message from this phone').press('Enter');
    await phone.locator('.bubble-site', { hasText: 'Tables' }).waitFor();
    await page.getByLabel('You, the owner').check();
    await phone.getByText('Round oak table').first().waitFor();
    await page.getByRole('button', { name: 'leads', exact: true }).click();
    await waitUntil(async () => (await phone.locator('.bubble-own').count()) === 1, { timeoutMs: 8000 });
  });

  await t.test('knowledge base and settings are saved', async () => {
    await menu('Knowledge base');
    await page.getByText('From site.config.json', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'New entry' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Question').fill('Do you deliver abroad?');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.getByText('Enter an answer.').waitFor();
    await dialog.getByLabel('Answer').fill('Within Europe.');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('heading', { name: 'Do you deliver abroad?' }).waitFor();

    await menu('Settings');
    await page.getByRole('switch', { name: 'New chats' }).uncheck();
    await page.getByRole('button', { name: 'Save notifications' }).click();
    await toast(page, 'Saved.');
    assert.equal(site.app.settings.effective('notifications').owner.chatStarted, false);

    const key = page.getByLabel('API key', { exact: true });
    assert.equal(await key.getAttribute('type'), 'password');
    await key.fill('sk-test-1234567890');
    await page.getByRole('button', { name: 'Save AI settings' }).click();
    await page.getByPlaceholder('saved ••••7890').waitFor();
    assert.equal(await key.inputValue(), '', 'never filled in again');
    assert.equal(site.app.settings.effective('ai').apiKey, 'sk-test-1234567890');
  });

  await t.test('signing out closes the door', async () => {
    await page.locator('.sidebar').getByRole('button', { name: 'Sign out' }).click();
    await heading('Sign in').waitFor();
    assert.equal(await page.evaluate("fetch('api/overview').then((res) => res.status)"), 401);
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(site.errors(), []);
});

test('a link to an order survives the login and an expired session', options, async (t) => {
  const { site, page, problems, signIn, heading } = await setUp(t);
  const { customers, orders } = site.app.services;
  const { id } = customers.upsertByContact({ name: 'Bob', email: 'bob@example.com' });
  const order = orders.createOrder({ customerId: id, title: 'Tall shelf', by: 'admin' });
  await page.goto(`${site.url}/admin/#/orders/${order.id}`);
  await signIn();
  await heading('Tall shelf').waitFor();
  const notify = page.getByLabel('Notify the customer on WhatsApp');
  assert.equal(await notify.isDisabled(), true);
  // Below the checkbox and in the card about the updates.
  await page.getByText('This customer has no phone number.').first().waitFor();

  site.app.db.run('DELETE FROM admin_sessions');
  await page.getByRole('button', { name: 'Save details' }).click();
  await page.getByText('Your session has ended. Please sign in again.').waitFor();
  await signIn();
  await heading('Tall shelf').waitFor();
  await page.goto(`${site.url}/admin/#/orders/999`);
  await heading('This order does not exist.').waitFor();
  await page.goto(`${site.url}/admin/#/inbox/999`);
  await page.getByText('This conversation does not exist').waitFor();
  assert.deepEqual(problems, []);
});

test('an order shows where its updates go, and the owner can release it', options, async (t) => {
  const { site, page, problems, signIn, heading } = await setUp(t);
  const { customers, orders } = site.app.services;
  const { id } = customers.upsertByContact({
    name: 'Ann', phone: '+15550100200', email: 'ann@example.com', waOptIn: true, source: 'admin',
  });
  const order = orders.createOrder({ customerId: id, title: 'Oak table', contact: { email: 'ann@example.com' } });
  await page.goto(`${site.url}/admin/#/orders/${order.id}`);
  await signIn();
  await heading('Oak table').waitFor();
  const card = page.locator('.card', { hasText: 'Updates for this order' });
  await card.getByText('No. This order came without a phone number.').waitFor();
  const release = card.getByRole('button', { name: 'Use all addresses on the customer’s record' });
  await release.click();
  await page.getByRole('dialog').getByText('+15550100200', { exact: true }).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Use all addresses' }).click();
  await card.getByText('+15550100200').waitFor();
  assert.equal(await release.count(), 0);
  assert.equal(orders.getOrder(order.id)?.contact_bound, 0);
  assert.equal(await page.getByLabel('Notify the customer on WhatsApp').isChecked(), true);
  assert.deepEqual(problems, []);
});

test('an order entered by hand: the owner sees where the confirmation goes and is asked about known details', options,
  async (t) => {
    const { site, page, problems, visitor, signIn, heading } = await setUp(t);
    const { customers, orders } = site.app.services;
    await visitor('/api/interest', {
      name: 'Vic', phone: '+15556666666', email: 'victoria@example.com', kind: 'inquiry', consent: true,
    });
    await page.goto(`${site.url}/admin/#/orders`);
    await signIn();
    await heading('Orders').waitFor();
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'New order' }).click();
    await dialog.getByRole('button', { name: /Vic/ }).click();
    const [unknown, mail] = [dialog.getByLabel('+15556666666 by WhatsApp'), dialog.getByLabel('victoria@example.com by e-mail')];
    await dialog.getByText(/^Typed in the website form on .*, never confirmed\.$/).first().waitFor();
    assert.deepEqual([await unknown.isChecked(), await mail.isChecked()], [false, false], 'the owner chooses');
    await dialog.getByLabel('What is ordered').fill('Oak bench');
    await dialog.getByRole('button', { name: 'Create order' }).click();
    await dialog.getByText('Tick where messages about this order go, or “Send no messages about this order”.').waitFor();
    assert.equal(orders.listOrders().total, 0, 'forgetting to choose creates nothing');
    await mail.check();
    await dialog.getByRole('button', { name: 'Create order' }).click();
    await heading('Oak bench').waitFor();
    const { contact_phone: phone, contact_email: email } = orders.getOrder(1);
    assert.deepEqual([phone, email], [null, 'victoria@example.com']);

    await page.goto(`${site.url}/admin/#/orders`);
    await page.getByRole('button', { name: 'New order' }).click();
    await dialog.getByLabel('New customer').check();
    await dialog.getByLabel('Name', { exact: true }).fill('Victoria Victim');
    await dialog.getByLabel('E-mail').fill('victoria@example.com');
    await dialog.getByLabel('What is ordered').fill('Oak table');
    await dialog.getByRole('button', { name: 'Create order' }).click();
    await dialog.getByText('These details belong to customer #1 (Vic), who also has +15556666666.').waitFor();
    assert.equal(orders.listOrders().total, 1);
    await dialog.getByRole('button', { name: 'Use customer #1' }).click();
    await heading('Oak table').waitFor();
    assert.deepEqual([orders.getOrder(2).contact_phone, orders.getOrder(2).contact_name], [null, 'Victoria Victim']);
    await page.locator('.card', { hasText: 'Requested by' }).getByText('Victoria Victim').waitFor();
    assert.equal(customers.find().total, 1);
    assert.deepEqual(problems, []);
  });

test('no order is created before the addresses of the chosen customer are on the screen', options, async (t) => {
  const { site, page, problems, visitor, signIn, heading } = await setUp(t);
  const { orders } = site.app.services;
  await visitor('/api/interest', { name: 'Ann', email: 'ann@example.com', kind: 'inquiry', consent: true });
  await page.goto(`${site.url}/admin/#/orders`);
  await signIn();
  await heading('Orders').waitFor();
  /** @type {(() => void) | undefined} */
  let release;
  let fails = true;
  await page.route('**/admin/api/customers/1', async (/** @type {any} */ route) => {
    if (fails) {
      await route.fulfill({ status: 503, body: '' });
      return;
    }
    await new Promise((resolve) => { release = () => resolve(undefined); });
    await route.continue();
  });
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'New order' }).click();
  await dialog.getByLabel('What is ordered').fill('Oak table');
  await dialog.getByRole('button', { name: /Ann/ }).click();
  await dialog.getByText(/could not be loaded, so the order cannot be created yet/).waitFor();
  const create = dialog.getByRole('button', { name: 'Create order' });
  await create.click();
  assert.equal(orders.listOrders().total, 0, 'nothing is created after a failure');

  fails = false;
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await dialog.getByText('Loading the addresses of this customer …').waitFor();
  await create.click();
  await waitUntil(() => release !== undefined);
  assert.equal(orders.listOrders().total, 0, 'nor while they are on the way');
  release?.();
  await dialog.getByText('The addresses are here now. Check them, then choose “Create order” again.').waitFor();
  assert.equal(orders.listOrders().total, 0);
  assert.equal(await dialog.getByLabel('What is ordered').inputValue(), 'Oak table', 'nothing typed is lost');
  await dialog.getByLabel('ann@example.com by e-mail').check();
  await create.click();
  await heading('Oak table').waitFor();
  assert.equal(orders.getOrder(1).contact_email, 'ann@example.com');
  assert.deepEqual(problems, []);
});

test('two records of one person are merged or deleted together', options, async (t) => {
  const { site, page, problems, visitor, signIn, heading } = await setUp(t);
  const { customers } = site.app.services;
  const form = { name: 'Ann Lee', email: 'ann@example.com', kind: 'inquiry', consent: true };
  await visitor('/api/interest', form, new CookieJar());
  await visitor('/api/interest', { ...form, phone: '+15550100200' }, new CookieJar());
  await page.goto(`${site.url}/admin/#/customers/1`);
  await signIn();
  await heading('Ann Lee').waitFor();
  const card = page.locator('.card', { hasText: 'Possibly the same person' });
  await card.getByRole('link', { name: '#2 Ann Lee' }).waitFor();
  await card.getByRole('button', { name: 'Merge into this customer' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Merge the two customers' }).click();
  await toast(page, 'The two customers are one now.');
  await card.waitFor({ state: 'detached' });
  assert.deepEqual([customers.get(1).phone, customers.get(2)], ['15550100200', null]);

  // Somebody who has no link to this customer.
  customers.upsertByContact({ name: 'Annie', email: 'annie@example.com' });
  await page.getByRole('button', { name: 'Merge with another customer' }).click();
  await dialog.getByLabel('Customer').fill('annie');
  await dialog.getByRole('button', { name: /Annie/ }).click();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: 'Merge the two customers' }).click();
  await waitUntil(() => customers.find().total === 1);

  const other = customers.upsertByContact({ name: 'Bob', phone: '+15550100200', email: 'bob@example.com' });
  await page.reload();
  await heading('Ann Lee').waitFor();
  await page.getByRole('button', { name: 'Delete personal data' }).click();
  await dialog.getByLabel('Type DELETE to confirm').fill('delete');
  await dialog.getByRole('button', { name: 'Delete personal data' }).click();
  await dialog.getByText('Choose what happens to it.').waitFor();
  assert.equal(customers.get(1).anonymized_at, null);
  await dialog.getByText(/named an address of the older record together with a new one, /).waitFor();
  await dialog.getByLabel(`#${other.id} Bob`).selectOption('together');
  await dialog.getByRole('button', { name: 'Delete personal data' }).click();
  await toast(page, 'The personal data was deleted.');
  assert.deepEqual([customers.get(1).name, customers.get(other.id).name], ['', '']);
  assert.deepEqual(problems, []);
});

test('a stranger’s proved number next to a customer’s typed e-mail address: the owner is warned and chooses', options,
  async (t) => {
    const { site, page, problems, visitor, signIn, heading } = await setUp(t);
    const { orders, whatsapp } = site.app.services;
    const { orderCode } = await visitor('/api/interest', {
      name: 'Vera Victim', email: 'vera@victim.example', kind: 'order', consent: true,
    });
    await whatsapp.simulateInbound({ from: '+15556666666', text: `Where is ${orderCode}?` });
    await page.goto(`${site.url}/admin/#/orders`);
    await signIn();
    await heading('Orders').waitFor();
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'New order' }).click();
    await dialog.getByLabel('Customer', { exact: true }).fill('vera@victim');
    await dialog.getByRole('button', { name: /Vera/ }).click();
    await dialog.getByText('These may be two people.').waitFor();
    await dialog.getByText(/^Wrote to you from this number on /).waitFor();
    await dialog.getByText(/^Typed in the website form on .*, never confirmed\.$/).waitFor();
    const number = dialog.getByLabel('+15556666666 by WhatsApp');
    assert.equal(await number.isChecked(), false);
    await dialog.getByLabel('vera@victim.example by e-mail').check();
    await dialog.getByLabel('What is ordered').fill('Oak table for Elm Street 3');
    await dialog.getByRole('button', { name: 'Create order' }).click();
    await heading('Oak table for Elm Street 3').waitFor();
    const { contact_phone: phone, contact_email: email } = orders.getOrder(2);
    assert.deepEqual([phone, email], [null, 'vera@victim.example']);

    // The next time the address that the owner used is chosen; the number still is not.
    await page.goto(`${site.url}/admin/#/customers/1`);
    await page.getByRole('button', { name: 'New order' }).click();
    assert.equal(await dialog.getByLabel('vera@victim.example by e-mail').isChecked(), true);
    assert.equal(await number.isChecked(), false);
    assert.deepEqual(problems, []);
  });

test('a corrected number, and a "stop" that only a deliberate click ends', options, async (t) => {
  const { site, page, problems, visitor, signIn, heading } = await setUp(t);
  const { customers, orders, whatsapp } = site.app.services;
  const form = { name: 'Ann Lee', phone: '+15550100200', kind: 'order', consent: true };
  await visitor('/api/interest', { ...form, kind: 'inquiry' }, new CookieJar());
  await visitor('/api/interest', { ...form, email: 'ann@example.com' }, new CookieJar());
  await page.goto(`${site.url}/admin/#/customers/1`);
  await signIn();
  await heading('Ann Lee').waitFor();
  const dialog = page.getByRole('dialog');
  await page.getByLabel('Phone', { exact: true }).fill('+15550100299');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.getByText('1 order of customer #2 also uses the old number. Change it, too?').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(customers.get(1).phone, '15550100200', 'closing the question saves nothing');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.getByRole('button', { name: 'Change them, too' }).click();
  await toast(page, 'Saved.');
  assert.deepEqual([customers.get(1).phone, orders.getOrder(1).contact_phone], ['15550100299', '15550100299']);

  await whatsapp.simulateInbound({ from: '+15550100299', text: 'stop' });
  await page.reload();
  const card = page.locator('.card', { hasText: 'Contact details' });
  await card.getByText(/Asked to stop WhatsApp messages on /).waitFor();
  assert.equal(await card.getByLabel('Has agreed to receive WhatsApp messages').count(), 0);
  await card.getByRole('button', { name: 'Switch on again' }).click();
  await dialog.getByRole('button', { name: 'Switch on again' }).click();
  await toast(page, 'WhatsApp messages are switched on again.');
  await card.getByRole('button', { name: 'The person asked to stop WhatsApp messages' }).waitFor();
  assert.deepEqual([customers.get(1).wa_opt_in, customers.get(1).wa_opt_out_at], [1, null]);
  assert.deepEqual(problems, []);
});

test('the link of the command signs in while strangers use up all attempts', options, async (t) => {
  const { site, page, problems, signIn, heading } = await setUp(t);
  const { auth } = site.app.services;
  for (let i = 0; i < 40; i++) {
    await auth.login({ username: ADMIN.username, password: 'wrong-password', ipKey: `ip${i}` }).catch(() => {});
  }
  await page.goto(`${site.url}/admin/`);
  await signIn();
  await page.getByText(/^Too many attempts from browsers this site does not know\..*open the link it prints\.$/).waitFor();
  // In the same tab, where only the part behind the # changes.
  const link = `${site.url}/admin/#/sign-in/${auth.createLink(ADMIN.username)}`;
  await page.goto(link);
  await heading('Overview').waitFor();
  assert.equal(page.url().includes('sign-in'), false, 'the secret part leaves the address');
  await page.locator('.sidebar').getByRole('button', { name: 'Sign out' }).click();
  await heading('Sign in').waitFor();
  await signIn();
  await heading('Overview').waitFor();

  await page.context().clearCookies();
  await page.goto('about:blank');
  await page.goto(link);
  await page.getByText(/^Too many attempts|^This sign-in link was used already\./).first().waitFor();
  assert.deepEqual(problems, []);
});

test('markup from customers and visitors stays text on every page', options, async (t) => {
  const { site, page, problems, visitor, signIn, heading } = await setUp(t);
  await visitor('/api/visit', { path: `/${PROBE}`, referrer: 'javascript:alert(3)', utm: { source: PROBE } });
  await visitor('/api/chat/messages', { text: `${PROBE} talk to a person` });
  await visitor('/api/interest', {
    name: PROBE, phone: '+15550100200', kind: 'order', offeringKey: 'table', message: PROBE, consent: true,
  });
  const { services } = site.app;
  services.orders.updateOrder(1, { title: PROBE });
  services.orders.setStatus(1, 'confirmed', { note: PROBE, by: 'admin' });
  services.kb.create({ question: PROBE, answer: PROBE, tags: PROBE });
  await services.whatsapp.simulateInbound({ from: '+15550100200', text: PROBE, name: PROBE });

  await page.goto(`${site.url}/admin/`);
  await signIn();
  await heading('Overview').waitFor();
  for (const address of ['overview', 'inbox', 'inbox/1', 'inbox/2', 'leads', 'leads/1', 'orders', 'orders/1',
    'customers', 'customers/1', 'whatsapp', 'kb']) {
    await page.evaluate((/** @type {string} */ hash) => {
      /** @type {any} */ (globalThis).location.hash = hash;
    }, `#/${address}`);
    await page.locator('#main').getByText(PROBE).first().waitFor();
    assert.equal(await page.locator('#app img, #app script').count(), 0, address);
    assert.equal(await page.locator('a[href^="javascript" i]').count(), 0, address);
  }
  assert.deepEqual(problems, []);
});

test('answering from a phone', options, async (t) => {
  const { site, page, problems, visitor, signIn, heading } = await setUp(t, { viewport: { width: 390, height: 780 } });
  await visitor('/api/chat/messages', { text: 'Are you open today?' });
  await page.goto(`${site.url}/admin/#/inbox/1`);
  await signIn();
  await page.getByRole('log').getByText('Are you open today?').waitFor();
  assert.equal(await page.locator('.tabbar').isVisible(), false, 'room for the conversation');
  await page.getByLabel('Reply').fill('Yes, until six.');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByRole('log').getByText('Yes, until six.').waitFor();
  await page.getByRole('link', { name: 'Back to all conversations' }).click();
  await page.locator('.chat-row').waitFor();
  for (const [name, title] of [['Customers', 'Customers'], ['Settings', 'Settings'], ['WhatsApp', 'WhatsApp']]) {
    await page.locator('.tabbar').getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog').getByRole('link', { name }).click();
    await heading(title).waitFor();
    const width = await page.evaluate('document.documentElement.scrollWidth');
    assert.ok(width <= 390, `${name} is ${width} px wide`);
  }
  assert.deepEqual(problems, []);
});

test('without the live stream the inbox still updates by asking every few seconds', options, async (t) => {
  const { site, page, visitor, signIn } = await setUp(t);
  await page.route('**/admin/api/stream', (/** @type {any} */ route) => route.fulfill({ status: 503, body: '' }));
  await page.goto(`${site.url}/admin/#/inbox`);
  await signIn();
  await page.getByText('Reconnecting').waitFor();
  await visitor('/api/chat/messages', { text: 'Still there?' }, new CookieJar());
  await page.locator('.chat-row').waitFor();
});
