// @ts-check
/**
 * The dashboard in a real browser: against the mock API for everything that needs scripted events, and once against
 * the real server. Skipped when Playwright or its browser is not installed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../../src/app.js';
import { createMockLlm } from '../../src/llm/mock.js';
import { createServer } from '../../src/server/server.js';
import { startFakeLlmServer } from '../helpers/fake-llm-server.js';
import { XSS, makeGrownProject, makeRoadmapItem, startMockDashboard } from '../helpers/mock-dashboard-api.js';

const WAIT_MS = 8_000;

/** @type {any} */
let browser;
let reason = '';
try {
  // require() also finds a global installation through NODE_PATH.
  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
} catch (err) {
  reason = `needs Playwright with Chromium: ${String(err instanceof Error ? err.message : err).split('\n')[0]}`;
}
after(() => browser?.close());

/**
 * A signed-in page. Anything the browser complains about (script errors, CSP violations) fails the test at the end.
 * @param {string} link @param {any} [options]
 */
async function openPage(link, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options });
  context.setDefaultTimeout(WAIT_MS);
  const page = await context.newPage();
  /** @type {string[]} */
  const complaints = [];
  page.on('pageerror', (/** @type {Error} */ e) => complaints.push(`error: ${e.message}`));
  page.on('console', (/** @type {any} */ m) => {
    // Refused requests are part of some tests; the browser logs each of them.
    if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) complaints.push(`console: ${m.text()}`);
  });
  page.on('request', (/** @type {any} */ r) => {
    if (!r.url().startsWith(new URL(link).origin)) complaints.push(`request to another site: ${r.url()}`);
  });
  await page.goto(link);
  return {
    page,
    async close() {
      assert.equal(await page.evaluate(() => /** @type {any} */ (window).__pwned), undefined, 'untrusted text was executed');
      await context.close();
      assert.deepEqual(complaints, []);
    },
  };
}

/** @param {() => unknown} check @param {string} what */
async function until(check, what) {
  const end = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('dashboard with the mock API', { skip: browser ? false : reason }, () => {
  test('first run: connect FreeLLMAPI, correct a wrong key, choose hours', async (t) => {
    const mock = await startMockDashboard({ configured: false });
    t.after(() => mock.close());
    const { page, close } = await openPage(mock.signInUrl);
    await page.getByRole('heading', { name: 'Set up AutoForge' }).waitFor();
    assert.match(page.url(), /#\/setup$/);
    assert.equal(await page.getByLabel('Address (URL)').inputValue(), 'http://localhost:3001/v1');
    assert.equal(await page.getByRole('link', { name: /FreeLLMAPI dashboard/ }).getAttribute('href'), 'http://localhost:3001/');
    assert.equal(await page.getByRole('radio').first().getAttribute('value'), 'freellmapi');

    const key = page.getByLabel('API key');
    const save = page.getByRole('button', { name: 'Save and test connection' });
    assert.equal(await key.getAttribute('type'), 'password');
    assert.equal(await key.getAttribute('autocomplete'), 'off');
    await save.click();
    await page.getByText('Paste the key first.').waitFor();
    assert.equal(mock.requests.filter((r) => r.method === 'POST').length, 0);

    await key.fill('bad-key');
    await page.getByRole('button', { name: 'Show the key' }).click();
    assert.equal(await key.getAttribute('type'), 'text');
    await save.click();
    await page.getByText(/rejected the key/).waitFor();
    assert.equal(await key.inputValue(), '', 'the key leaves the page');
    assert.equal(await key.getAttribute('type'), 'password');
    assert.equal(await page.getByRole('link', { name: 'Continue' }).count(), 0);

    await key.fill('freellmapi-secret-9876');
    await save.click();
    await page.getByText('Connected. 3 models available.').waitFor();
    await page.getByText('Key saved ••••9876').waitFor();
    assert.ok(!(await page.content()).includes('freellmapi-secret'));
    await page.getByRole('link', { name: 'Continue' }).click();

    await page.getByLabel('Only at certain times').check();
    await page.getByLabel('Sun', { exact: true }).uncheck({ force: true });
    await page.getByLabel('Sat', { exact: true }).uncheck({ force: true });
    await page.getByLabel('From').fill('08:30');
    await page.getByLabel('To', { exact: true }).fill('17:00');
    await page.getByText('Mon–Fri 08:30–17:00').waitFor();
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await page.getByLabel('What should I build?').waitFor();
    assert.deepEqual(mock.state.settings.production.windows, [{ days: [1, 2, 3, 4, 5], start: '08:30', end: '17:00' }]);
    assert.equal(mock.state.settings.production.enabled, true);
    await close();
  });

  test('build, live log, approval in the inbox, project, files, workflow and backlog', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const { page, close } = await openPage(mock.signInUrl);

    // ── Start a build ──
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByText('Describe what you want first.').waitFor();
    await page.getByLabel('What should I build?').fill('A recipe box for my family');
    await page.getByText('Options', { exact: true }).click();
    await page.getByLabel('Name (optional)').fill('Recipe box');
    await page.getByLabel('Before planning').check();
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: 'Recipe box' }).waitFor();
    const posted = mock.requests.find((r) => r.method === 'POST' && r.path === '/api/runs');
    assert.deepEqual(posted?.body, { kind: 'build', input: { request: 'A recipe box for my family', mode: 'auto', kind: 'app', gates: { spec: true, plan: false, release: false }, name: 'Recipe box' } });
    const id = mock.state.runs[0].id;

    // ── Live log: new lines, no duplicates, filter, and catching up after a lost connection ──
    const log = page.getByRole('log');
    await until(() => mock.streamCount() === 1, 'the page listens');
    mock.updateRun(id, { status: 'running', startedAt: Date.now(), progress: { phase: 'specify', percent: 6, detail: 'writing the specification' } });
    for (let i = 1; i <= 60; i++) mock.log(id, `line ${i}`);
    mock.log(id, 'only a detail', 'debug');
    await log.getByText('line 60', { exact: true }).waitFor();
    assert.equal(await log.getByRole('listitem').count(), 60);
    assert.ok(await log.evaluate((/** @type {Element} */ n) => n.scrollTop + n.clientHeight >= n.scrollHeight - 2), 'follows the end');
    await page.getByText('Write the specification: writing the specification').waitFor();
    await page.getByRole('button', { name: 'Pause scrolling' }).click();
    const before = await log.evaluate((/** @type {Element} */ n) => n.scrollTop);
    mock.log(id, 'while paused', 'warn');
    await log.getByText('while paused').waitFor();
    assert.equal(await log.evaluate((/** @type {Element} */ n) => n.scrollTop), before);
    await page.getByLabel('Which log lines to show').selectOption('warn');
    assert.equal(await log.getByRole('listitem').count(), 1);
    await page.getByLabel('Which log lines to show').selectOption('debug');
    assert.equal(await log.getByRole('listitem').count(), 62);

    mock.dropStreams();
    await page.getByText('The connection to AutoForge is lost').waitFor();
    mock.log(id, 'written while offline', 'info', false);
    await log.getByText('written while offline').waitFor();
    await until(async () => !(await page.getByText('The connection to AutoForge is lost').isVisible()), 'the banner goes away');
    assert.equal(await log.getByRole('listitem').count(), 63);

    // ── Approval ──
    const task = mock.ask(id, { kind: 'approval', title: 'Approve the specification?', body: '## Plan\n\n- **Recipes** with photos' });
    await page.getByRole('link', { name: /^Inbox/ }).getByText('1').waitFor();
    await page.getByRole('link', { name: /^Inbox/ }).click();
    // The run page shows the same approval card: wait for the Inbox itself before typing into "the" card.
    await page.getByRole('heading', { level: 1, name: 'Inbox' }).waitFor();
    const card = page.getByRole('article', { name: 'Approve the specification?' });
    await card.locator('strong', { hasText: 'Recipes' }).waitFor();
    await card.getByLabel('Comment').fill('Add a shopping list');
    // Another event refreshes the inbox; what was typed must survive.
    mock.updateRun('run_failed', { status: 'failed' });
    const inboxLoads = () => mock.requests.filter((r) => r.path === '/api/human-tasks').length;
    const loads = inboxLoads();
    await until(() => inboxLoads() > loads, 'the inbox is loaded again');
    assert.equal(await card.getByLabel('Comment').inputValue(), 'Add a shopping list');
    await card.getByRole('button', { name: 'Approve' }).click();
    await page.getByText('Nothing is waiting for you').waitFor();
    assert.deepEqual(task.answer, { approved: true, comment: 'Add a shopping list' });

    // ── The run continues and produces a project ──
    await page.goto(`${mock.origin}/#/runs/${id}`);
    await page.getByRole('heading', { level: 1, name: 'Recipe box' }).waitFor();
    mock.updateRun(id, { status: 'running', progress: { phase: 'implement', percent: 40, detail: 'src/app.js' } });
    await page.getByText('Write the code: src/app.js').waitFor();
    mock.updateRun(id, { status: 'succeeded', projectId: 'prj_shop', output: { mode: 'scratch' }, finishedAt: Date.now(), progress: { phase: 'done', percent: 100 } });
    await page.getByRole('link', { name: 'Open the project' }).click();
    await page.getByRole('heading', { level: 1, name: 'Repair shop booking' }).waitFor();
    await page.getByRole('cell', { name: 'unit tests' }).waitFor();
    await page.getByText('src', { exact: true }).click();
    await page.getByRole('link', { name: 'server.js' }).click();
    await page.getByText("res.end('<h1>Book a repair</h1>');").waitFor();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    const live = page.getByRole('link', { name: 'http://localhost:5123' });
    await live.waitFor();
    assert.equal(await live.getAttribute('rel'), 'noopener noreferrer');
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download ZIP' }).click();
    assert.equal((await download).suggestedFilename(), 'project.zip');

    // ── Workflow ──
    await page.getByRole('link', { name: 'Workflows' }).click();
    const toggle = page.getByRole('switch', { name: 'Daily research digest switched on' });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.click();
    await until(() => mock.state.workflows[0].enabled === true, 'the workflow is on');
    await page.getByText(/next run/).waitFor();
    mock.failures.set('PUT /api/workflows/daily-research-digest', { status: 500, message: 'The database is locked.' });
    await toggle.click();
    await page.getByText('The database is locked.').waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true', 'a change that failed is taken back');
    await page.getByRole('button', { name: 'Run Daily research digest' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByText('Fill in this field.').waitFor();
    await page.getByRole('dialog').getByLabel('Topic').fill('electric cars');
    await page.getByRole('dialog').getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: 'Daily research digest' }).waitFor();
    assert.deepEqual(mock.state.runs[0].input, { topic: 'electric cars' });

    // ── Backlog ──
    await page.getByRole('link', { name: 'Backlog' }).click();
    await page.getByLabel('What should be built?').fill('A birthday calendar');
    await page.getByLabel('Position').selectOption('first');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const queue = page.locator('.queue .row-title');
    await until(async () => (await queue.first().textContent()) === 'A birthday calendar', 'the item is first');
    await page.getByRole('button', { name: 'Move A birthday calendar down' }).click();
    await until(async () => (await queue.nth(1).textContent()) === 'A birthday calendar', 'the item is second');
    await page.getByRole('button', { name: 'Skip Newsletter page' }).click();
    await page.getByRole('button', { name: 'Put Newsletter page back' }).waitFor();
    await close();
  });

  test('a roadmap on the backlog page: how far it is, start, stop, try again', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const waiting = { kind: 'build', input: { request: 'Finds articles.' }, status: 'pending', priority: 0, runId: null, note: '', createdAt: 1, updatedAt: 1 };
    mock.state.backlog.push(
      { ...waiting, id: 'blg_r1', title: 'Crossref search', roadmap: { name: 'deep-research', key: 'crossref', attempts: 1, maxAttempts: 3, notBefore: null } },
      { ...waiting, id: 'blg_r2', title: 'A tool without a card', roadmap: { name: 'gone', key: 'x', attempts: 0, maxAttempts: 3, notBefore: null } },
    );
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/backlog`);
    const card = page.locator('article', { has: page.getByRole('heading', { name: 'Tools for deep research' }) });
    await card.getByText('1 of 5 tools installed').waitFor();
    assert.equal(await card.getByRole('progressbar').getAttribute('value'), '20');
    const row = (/** @type {string} */ title) => card.locator('li', { hasText: title });
    await row('Crossref').getByText(/^Waits until .+ \(attempt 2 of 3\)\. Last time: A check did not pass: a result has a date\.$/).waitFor();
    await row('Github').getByText('No model answered in time.').waitFor();
    assert.equal(await row('Wikipedia').getByRole('link', { name: 'Run' }).getAttribute('href'), '#/runs/run_done');
    assert.equal(await row('Wikipedia').getByRole('link', { name: 'Project' }).getAttribute('href'), '#/projects/prj_shop');
    assert.equal(await row('Arxiv').getByRole('link').count(), 0);
    // The queue does not show a tool twice, but it hides nothing that would be built.
    assert.deepEqual((await page.locator('.queue .row-title').allTextContents()).sort(), ['A tool without a card', 'Newsletter page', 'Stock list']);
    // "At the front" is before the tools as well, although they are not in this list.
    mock.state.backlog.find((b) => b.id === 'blg_r1').priority = 7;
    await page.reload();
    await card.waitFor();
    await page.getByLabel('What should be built?').fill('A birthday calendar');
    await page.getByLabel('Position').selectOption('first');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('.queue').getByText('A birthday calendar').waitFor();
    assert.equal(mock.state.backlog.at(-1).priority, 8);

    await card.getByRole('button', { name: 'Try Github search again' }).click();
    await row('Github').getByText('Waits for its turn (attempt 1 of 3).').waitFor();
    await card.getByRole('button', { name: 'Start Tools for deep research' }).press('Enter');
    await row('Arxiv').getByText('Waits for its turn (attempt 1 of 3).').waitFor();
    await until(() => page.evaluate(() => document.activeElement?.textContent === 'Stop'), 'the focus is on what is there now');
    assert.equal(await card.getByRole('button', { name: /^Start/ }).count(), 0);
    await card.getByRole('button', { name: 'Stop Tools for deep research' }).click();
    await row('Arxiv').getByText('Skipped').waitFor();
    assert.equal(await row('Openalex').getByText('Building').count(), 1, 'what is being built goes on');
    assert.deepEqual(mock.requests.filter((r) => r.method === 'POST' && r.path.includes('roadmaps')).map((r) => r.path), [
      '/api/roadmaps/deep-research/items/github/retry', '/api/roadmaps/deep-research/start', '/api/roadmaps/deep-research/stop',
    ]);

    // A roadmap that cannot be read does not take the queue with it.
    mock.failures.set('GET /api/roadmaps', { status: 500, code: 'E_CONFIG', message: 'roadmaps/deep-research/roadmap.json is not valid.' });
    await page.reload();
    await page.getByText('roadmaps/deep-research/roadmap.json is not valid.').waitFor();
    await page.locator('.queue').getByText('Crossref search').waitFor();
    mock.state.roadmaps = [];
    await page.reload();
    await page.locator('.queue').waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Tools for AutoForge itself' }).count(), 0, 'without a roadmap there is nothing to explain');

    // Its run came to an end, but there is no tool: the page of the run does not call that "Done".
    const run = mock.addRun({ title: 'Crossref search', status: 'succeeded', input: { kind: 'capability', request: 'Finds articles.' }, output: { status: 'unverified' } });
    await page.goto(`${mock.origin}/#/runs/${run.id}`);
    await page.locator('.page-header').getByText('Not installed').waitFor();
    await close();
  });

  test('untrusted text is shown and never executed', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const all = `${XSS.script} ${XSS.image} ${XSS.link}`;
    const run = mock.addRun({ title: `Run ${all}`, status: 'waiting_human', projectId: 'prj_shop', progress: { phase: all, detail: all } });
    mock.log(run.id, `${all} & done`, 'error', false);
    const task = mock.ask(run.id, { kind: 'choice', title: `Choose ${all}`, body: all, options: [{ value: all, label: all }] });
    mock.state.projects[0].name = `Project ${all}`;
    mock.state.projects[0].summary.todo = [all];
    mock.state.running.prj_shop = { port: 1, url: 'javascript:window.__pwned=1' };
    mock.state.files.prj_shop['FORGE_REPORT.md'] = `# Report ${all}\n\n${all}\n\n| ${XSS.image} |\n|---|\n| ${XSS.script} |\n\n[ok](https://example.com/)`;
    mock.state.files.prj_shop[`src/${XSS.image.replaceAll('/', '')}.js`] = all;
    mock.state.workflows[0].name = all;
    mock.state.workflows[0].definition = { ...mock.state.workflows[0].definition, name: all, steps: [{ id: all, name: all, type: 'llm', prompt: all }] };
    mock.state.notes[0].answerMd = all;
    mock.state.notes[0].citations = [{ n: 1, title: all, uri: 'javascript:window.__pwned=1' }];
    mock.state.backlog[0].title = all;
    Object.assign(mock.state.roadmaps[0], { title: all, items: [makeRoadmapItem('x', 'given up', { title: all, why: all })] });
    mock.state.capabilities[0].manifest.description = all;
    const { page, close } = await openPage(mock.signInUrl);
    /** The payload is on the page as text, and none of its elements exist. @param {string} hash */
    const probe = async (hash) => {
      await page.goto(`${mock.origin}/${hash}`);
      await page.waitForFunction(() => document.querySelector('#main .skeleton') === null);
      await page.getByText('onerror="window.__pwned').first().waitFor({ state: 'attached' });
      const found = await page.evaluate(() => ({
        elements: document.querySelectorAll('#app script, #app img, #app iframe, #app [onerror], #app [onclick]').length,
        links: [...document.querySelectorAll('a[href]')].map((a) => /** @type {HTMLAnchorElement} */ (a).protocol).filter((p) => !/^https?:$/.test(p)),
      }));
      assert.deepEqual(found, { elements: 0, links: [] }, hash);
    };
    for (const hash of ['#/', '#/runs', `#/runs/${run.id}`, '#/inbox', '#/projects', '#/projects/prj_shop', '#/workflows', '#/workflows/daily-research-digest', '#/research?q=models', '#/backlog', '#/capabilities']) await probe(hash);

    await page.goto(`${mock.origin}/#/runs/${run.id}`);
    await page.getByRole('log').getByText(`${all} & done`).waitFor();
    await page.getByRole('radio').check();
    await page.getByRole('button', { name: 'Send choice' }).click();
    await until(() => task.status === 'answered', 'the choice arrives');
    assert.deepEqual(task.answer, { value: all });
    await page.goto(`${mock.origin}/#/projects/prj_shop`);
    await page.locator('.markdown h3', { hasText: '<script>' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'ok', exact: true }).getAttribute('target'), '_blank');
    await close();
  });

  test('a project built in steps shows its features, and what was tried, suggested and not built', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject());
    mock.state.projects[2].summary.knownIssues = ['F2 Opening hours is missing: The page never showed Sunday.', 'This wish of the request is in no feature: "I get a message on WhatsApp" (x)', 'Review (high): A real problem'];
    mock.state.files.prj_bakery = { 'test/01-orders.test.js': "import test from 'node:test';\n" };
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/projects`);
    await page.getByText('Verified in part (1 of 3 features)').waitFor();
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    const features = page.getByRole('region', { name: 'Features' });
    await features.waitFor();
    assert.deepEqual(await features.locator('h3').allTextContents(), ['Order bread', 'Opening hours', 'Holiday notice']);
    assert.deepEqual(await features.locator('.badge').allTextContents(), ['In the project', 'Missing', 'Skipped']);
    await features.getByText('The page never showed Sunday.').waitFor();
    await features.getByText('It needs "Opening hours".').waitFor();
    await features.getByText('Tried 2 times').waitFor();
    assert.deepEqual(await features.locator('.statements .meta').allTextContents(), ['Checked by test/01-orders.test.js', 'Checked by test/01-orders.page.test.js · was already true before this step']);
    assert.equal(await page.getByText('This project is not verified.').count(), 0, 'the general notice gives way to the exact one');
    await page.locator('.notice', { hasText: 'Verified in part (1 of 3 features). Every check of what is in the project passed, but 2 features are missing: F2 Opening hours' }).waitFor();

    assert.deepEqual(await page.locator('.notice li').allTextContents(), ['Review (high): A real problem'], 'what the lists below say is not said twice');

    const tried = page.getByRole('region', { name: 'Tried, not added' });
    assert.deepEqual(await tried.locator('h3').allTextContents(), ['Newsletter', 'Vouchers'], 'newest first');
    assert.equal(await tried.getByText('/data/work/last-failed/bakery').count(), 1, 'only the newest attempt can still be read there');
    await tried.getByText('The address was not stored.').waitFor();
    await tried.getByText('Newer wish').waitFor();
    await page.getByRole('region', { name: 'Wishes that were not built' }).getByText('I get a message on WhatsApp').waitFor();

    await features.getByRole('link', { name: 'test/01-orders.test.js' }).click();
    await page.getByText("import test from 'node:test';").waitFor();

    // On a phone nothing is cut off.
    await page.setViewportSize({ width: 360, height: 740 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    await close();
  });

  test('steps are started from the field, a suggestion and the missing features, one at a time', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject());
    const { page, close } = await openPage(mock.signInUrl);
    const posts = () => mock.requests.filter((r) => r.method === 'POST').map(({ path: target, body }) => [target.replace('/api/projects/prj_bakery', ''), body]);
    const add = page.getByRole('button', { name: 'Add this step' });
    const wish = page.getByLabel('What should be added?');
    const finish = async () => {
      mock.updateRun(mock.state.runs[0].id, { status: 'succeeded', finishedAt: Date.now() });
      await until(() => add.isEnabled(), 'the next step can be added');
    };
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    await add.click();
    await page.getByText('Describe what should be added first.').waitFor();
    assert.deepEqual(posts(), []);

    await wish.fill('  Customers can cancel an order  ');
    await add.click();
    const work = page.locator('.notice', { hasText: 'It first shows you what it understood. That question appears in the inbox.' });
    await work.waitFor();
    assert.deepEqual(posts(), [['/steps', { wish: 'Customers can cancel an order' }]]);
    assert.equal(await work.getByRole('link', { name: 'Open the run' }).getAttribute('href'), `#/runs/${mock.state.runs[0].id}`);
    assert.equal(await work.getByRole('link', { name: 'Open the inbox' }).getAttribute('href'), '#/inbox');
    assert.equal(await wish.inputValue(), '');
    // While it runs nothing else can start, and the page says why.
    for (const name of ['Add this step', 'Build what is missing', 'Check again', 'Add this: Print the orders']) {
      await until(() => page.getByRole('button', { name }).isDisabled(), `"${name}" is switched off`);
    }
    await page.getByText('The next step can be added when it is finished.').waitFor();
    // What is typed meanwhile survives the end of the run.
    await wish.fill('A draft');
    await finish();
    assert.equal(await wish.inputValue(), 'A draft');
    assert.equal(await page.getByText('The next step can be added when it is finished.').isVisible(), false);
    assert.equal(await page.getByRole('link', { name: 'Open the inbox' }).count(), 0);

    await page.getByRole('button', { name: 'Add this: Print the orders' }).click();
    await until(() => posts().length === 2, 'the suggestion is sent');
    assert.deepEqual(posts()[1], ['/steps', { wish: 'Print the orders\n- The owner opens a page for printing.\n- It lists the orders of today.' }]);
    await until(() => add.isDisabled(), 'the step runs');
    await finish();
    await page.getByRole('button', { name: 'Build what is missing' }).click();
    await until(() => posts().length === 3, 'the missing features are asked for');
    assert.deepEqual(posts()[2], ['/steps', { missing: true }]);
    await until(() => add.isDisabled(), 'the step runs');
    await finish();
    await page.getByRole('button', { name: 'Check again' }).click();
    await until(() => posts().length === 4, 'the check is asked for');
    assert.deepEqual(posts()[3], ['/check', {}]);
    await page.getByText('The new check of this project waits for its turn').waitFor();
    mock.updateRun(mock.state.runs[0].id, { status: 'running', startedAt: Date.now() });
    await page.getByText('AutoForge runs all checks of this project again.').waitFor();
    await finish();

    // A refusal is shown, and the text stays.
    mock.failures.set('POST /api/projects/prj_bakery/steps', { status: 409, message: 'Somebody else was faster.' });
    await add.click();
    await page.getByText('Somebody else was faster.').waitFor();
    assert.equal(await wish.inputValue(), 'A draft');
    await close();
  });

  test('a suggestion that is too long for one step goes into the field to be shortened', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject({ suggestions: [{ title: 'Long', description: '', statements: ['a'.repeat(2_000)] }] }));
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    await page.getByRole('button', { name: 'Add this: Long' }).click();
    await page.getByText('This is longer than 2000 characters.').waitFor();
    assert.match(await page.getByLabel('What should be added?').inputValue(), /^Long\n- a+$/);
    assert.equal(mock.requests.filter((r) => r.method === 'POST').length, 0);
    await close();
  });

  test('markup in everything a step stores stays text', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const all = `${XSS.script} ${XSS.image} ${XSS.link}`;
    const statements = [{ id: 'F1.1', text: `Statement ${all}`, test: `test/${all}` }];
    mock.state.projects.push(makeGrownProject({
      features: [{ id: 'F1', title: `Title ${all}`, description: '', state: 'kept', attempts: 1, statements }, { id: 'F2', title: 'x', description: '', state: 'missing', attempts: 1, why: `Why ${all}`, statements }],
      tried: [{ at: Date.now(), wish: `Wish ${all}`, title: all, statements: [`Tried ${all}`], why: all, lastFailedDir: `/x/${all}` }],
      suggestions: [{ title: all, description: all, statements: [`Suggested ${all}`] }],
      unmet: [{ quote: `Quote ${all}`, why: all }],
      uncompared: [`Invented ${all}`],
    }, { summary: { pagesNotTried: all, partial: '' } }));
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    for (const word of ['Title', 'Statement', 'Why', 'Wish', 'Quote', 'Invented', 'Tried', 'Suggested']) await page.getByText(`${word} ${all}`, { exact: true }).first().waitFor();
    assert.deepEqual(await page.evaluate(() => ({
      elements: document.querySelectorAll('#app script, #app img, #app iframe, #app [onerror]').length,
      links: [...document.querySelectorAll('a[href]')].map((a) => /** @type {HTMLAnchorElement} */ (a).protocol).filter((p) => !/^https?:$/.test(p)),
    })), { elements: 0, links: [] });
    await close();
  });

  test('a project built in one piece says so instead of offering steps, and pages that nobody opened are named', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const reason = 'no Chrome, Edge or Chromium that starts was found on this computer';
    mock.state.projects.push(makeGrownProject({}, { summary: { partial: '', verify: { ok: false }, pagesNotTried: reason, knownIssues: [`Checks passed, pages not tried in a browser: ${reason}`, 'Another problem.'] } }));
    mock.state.projects.push({ ...mock.state.projects[0], id: 'prj_new', name: 'Just begun', status: 'building', summary: {} });
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/projects/prj_shop`);
    await page.getByText(/This project was built in one piece/).waitFor();
    for (const name of ['Add this step', 'Check again', 'Build what is missing']) assert.equal(await page.getByRole('button', { name }).count(), 0, name);
    assert.equal(await page.getByLabel('What should be added?').isVisible(), false);
    assert.equal(await page.getByRole('region', { name: 'Features' }).count(), 0);

    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    await page.locator('.page-title .badge', { hasText: 'Checks passed, pages not tried in a browser' }).waitFor();
    await page.locator('.notice', { hasText: `${reason}. Install one, then press "Check again".` }).waitFor();
    assert.equal(await page.getByText(reason).count(), 1, 'said once');
    await page.getByText('Another problem.').waitFor();
    assert.equal(await page.getByText('This project is not verified.').count(), 0);
    assert.equal(await page.getByText(/built in one piece/).isVisible(), false);

    await page.goto(`${mock.origin}/#/projects/prj_new`);
    await page.getByRole('heading', { level: 1, name: 'Just begun' }).waitFor();
    assert.equal(await page.getByText(/built in one piece/).isVisible(), false, 'nobody knows that yet');
    await close();
  });

  test('what a label leaves out stands next to it: in the list, on the project page and on the page of a run', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const why = 'the reviewing model gave no usable answer';
    mock.state.projects.push(makeGrownProject({}, { summary: { notReviewed: why, knownIssues: [`Checks passed, not reviewed: ${why}`, 'Another problem.'] } }));
    mock.addRun({ id: 'run_part', title: 'Bakery', status: 'succeeded', projectId: 'prj_bakery', output: { status: 'unverified' } });
    const { page, close } = await openPage(mock.signInUrl);
    const remark = page.getByText('Also: 1 wish not built, not reviewed');
    for (const place of ['#/projects', '#/', '#/runs/run_part']) {
      await page.goto(`${mock.origin}/${place}`);
      await remark.waitFor();
      await page.getByText('Verified in part (1 of 3 features)').waitFor();
      assert.equal(await page.locator('.project-remarks').count(), 1, 'a project with nothing to add says nothing');
    }
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    const notice = page.locator('.notice', { hasText: 'Verified in part (1 of 3 features).' });
    await notice.getByText(`Nobody has looked at the code: ${why}.`).waitFor();
    assert.deepEqual(await page.locator('.notice li').allTextContents(), ['Another problem.']);
    await close();
  });

  test('the notice on a project follows its run: working, asking, answered, paused, waiting', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject());
    const run = mock.addRun({ title: 'Bakery: cancel', status: 'running', startedAt: Date.now(), projectId: 'prj_bakery', input: { step: { project: 'prj_bakery', wish: 'cancel' } } });
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    const work = page.locator('[role=status] .notice');
    await work.getByText('It first shows you what it understood.').waitFor();
    const task = mock.ask(run.id, { kind: 'approval', stepKey: 'step:statements', title: 'Add this to Bakery orders?', body: 'x' });
    await work.getByText('The question "Add this to Bakery orders?" is in the inbox.').waitFor();
    Object.assign(task, { status: 'answered', answer: { approved: true } });
    mock.updateRun(run.id, { status: 'running' });
    await work.getByText('AutoForge works on the step that you asked for. If it has another question, that appears in the inbox.').waitFor();
    assert.equal(await work.getByText(/Add this to|first shows/).count(), 0);
    mock.updateRun(run.id, { status: 'paused' });
    await work.getByText('The step that you asked for is paused.').waitFor();
    mock.updateRun(run.id, { status: 'waiting_quota', wakeAt: Date.now() + 3_600_000 });
    await work.getByText(/waits for free model capacity\. AutoForge asks again at about .*\d\d:\d\d\./).waitFor();
    mock.updateRun(run.id, { status: 'sleeping', waitReason: 'outside the production hours', wakeAt: Date.now() + 3_600_000 });
    await work.getByText(/goes on when the production hours begin \(.*\d\d:\d\d\)/).waitFor();
    mock.updateRun(run.id, { status: 'succeeded', finishedAt: Date.now() });
    await until(async () => await page.getByText('The step that you asked for').count() === 0, 'the notice is gone');
    await close();
  });

  test('the page of a run says what came of a step and of a check', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject());
    const all = `${XSS.script} ${XSS.image}`;
    /** @param {string} id @param {any} input @param {any} output */
    const add = (id, input, output) => mock.addRun({ id, title: `Bakery ${id}`, status: 'succeeded', finishedAt: Date.now(), projectId: 'prj_bakery', input, output });
    const step = { step: { project: 'prj_bakery', wish: 'x' } };
    const lost = { title: `News ${all}`, state: 'not kept', statements: [], why: `The address was not stored. ${all}`, lastFailedDir: '/data/work/last-failed/bakery' };
    add('run_lost', step, { status: 'verified', steps: [lost] });
    add('run_kept', step, { status: 'verified', steps: [{ id: 'F2', title: 'Orders', state: 'kept', statements: [{ id: 'F2.1', text: 'A visitor orders.', test: 'test/02-orders.test.js' }] }] });
    add('run_no', step, { status: 'verified', steps: [{ title: 'News', state: 'not kept', statements: [], why: 'not added, you said no' }] });
    add('run_check', { check: { project: 'prj_bakery' } }, { status: 'unverified', verify: { ok: false, failures: [{ check: 'tests', title: 'F1.2 fails' }] } });
    add('run_strike', { strike: { project: 'prj_bakery', unmet: 0 } }, { status: 'verified', struck: { quote: 'WhatsApp' } });
    const { page, close } = await openPage(mock.signInUrl);
    const title = page.locator('.page-title .badge');
    /** @param {string} id @param {string} label @param {string} section */
    const open = async (id, label, section) => {
      await page.goto(`${mock.origin}/#/runs/${id}`);
      await page.getByRole('heading', { level: 1, name: `Bakery ${id}` }).waitFor();
      assert.equal(await title.textContent(), label);
      return page.getByRole('region', { name: section });
    };
    const notKept = await open('run_lost', 'Not kept', 'What came of it');
    await notKept.getByText(`Not kept: News ${all}`, { exact: true }).waitFor();
    await notKept.getByText(`The address was not stored. ${all}`).waitFor();
    await notKept.getByText('/data/work/last-failed/bakery').waitFor();
    const kept = await open('run_kept', 'Done', 'What came of it');
    await kept.getByRole('heading', { name: 'Kept: Orders' }).waitFor();
    assert.deepEqual(await kept.locator('.statements p').allTextContents(), ['A visitor orders.', 'Checked by test/02-orders.test.js']);
    await (await open('run_no', 'Not added', 'What came of it')).getByText('You said no to this step.').waitFor();
    await (await open('run_check', 'Problems found', 'What the checks found')).getByText('F1.2 fails').waitFor();
    await (await open('run_strike', 'Done', 'What came of it')).getByText('WhatsApp').waitFor();
    // The lists say the same.
    await page.goto(`${mock.origin}/#/runs`);
    const row = page.locator('.row', { hasText: 'Bakery run_lost' });
    await row.getByText('Not kept', { exact: true }).waitFor();
    assert.equal(await page.locator('#app img, #app script').count(), 0);
    // A later attempt took the place of this one.
    mock.state.projects[2].summary.growth.tried.push({ at: Date.now() + 1_000, wish: 'y', title: 'y', statements: [], why: 'y', lastFailedDir: '/data/work/last-failed/bakery' });
    await open('run_lost', 'Not kept', 'What came of it');
    assert.equal(await page.getByText('The attempt can be read in').count(), 0);
    await close();
  });

  test('a build in steps shows which feature it is at', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject({}, { status: 'building' }));
    const run = mock.addRun({ title: 'Bakery', status: 'running', projectId: 'prj_bakery', input: { request: 'x' }, progress: { phase: 'plan', percent: 10, detail: 'laying the foundation' } });
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/runs/${run.id}`);
    const now = page.locator('.timeline [aria-current=step]');
    await now.getByText('Lay the foundation').waitFor();
    mock.updateRun(run.id, { progress: { phase: 'step', percent: 40, detail: 'F2 Opening hours: writing the page' } });
    await now.getByText('Build the features: 2 of 3, Opening hours').waitFor();
    assert.equal(await page.locator('.phase.is-done').count(), 3);
    await page.getByText('Build a feature: F2 Opening hours: writing the page').waitFor();
    await close();
  });

  test('a wish of the request that was not built is built or struck', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject({ unmet: [{ quote: 'a message on WhatsApp', why: 'x' }, { quote: `print ${XSS.image}`, why: 'y' }] }));
    const { page, close } = await openPage(mock.signInUrl);
    const posts = () => mock.requests.filter((r) => r.method === 'POST').map(({ path: target, body }) => [target.replace('/api/projects/prj_bakery', ''), body]);
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    const wishes = page.getByRole('region', { name: 'Wishes that were not built' });
    await wishes.getByRole('button', { name: 'Build this: a message on WhatsApp' }).click();
    await page.getByText('It first shows you what it understood.').waitFor();
    assert.deepEqual(posts(), [['/steps', { unmet: 0, quote: 'a message on WhatsApp' }]]);
    const strike = wishes.getByRole('button', { name: 'Not needed: print' });
    await until(() => strike.isDisabled(), 'one thing at a time');
    mock.updateRun(mock.state.runs[0].id, { status: 'succeeded', finishedAt: Date.now() });
    await until(() => strike.isEnabled(), 'the run has ended');
    // Thinking again changes nothing.
    await strike.click();
    await page.getByRole('dialog').getByText('AutoForge then runs all checks of the project again, which can take some minutes').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click();
    assert.equal(posts().length, 1);
    await strike.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Not needed' }).click();
    await until(() => posts().length === 2, 'the wish is struck');
    assert.deepEqual(posts()[1], ['/steps/strike', { unmet: 1, quote: `print ${XSS.image}` }]);
    assert.deepEqual(mock.state.runs[0].input.strike, { project: 'prj_bakery', unmet: 1, quote: `print ${XSS.image}` });
    await page.getByText('Taking a wish off the list waits for its turn').waitFor();
    // The list changed on the server while this page was open: nothing is started for another wish.
    mock.updateRun(mock.state.runs[0].id, { status: 'succeeded', finishedAt: Date.now() });
    await until(() => strike.isEnabled(), 'the run has ended');
    mock.state.projects[2].summary.growth.unmet.shift();
    const runs = mock.state.runs.length;
    await wishes.getByRole('button', { name: 'Build this: a message on WhatsApp' }).click();
    await page.getByText('The wishes that were not built have changed since.').waitFor();
    assert.equal(mock.state.runs.length, runs);
    await close();
  });

  test('a project whose release nobody has decided says so everywhere, and leads to the run that asks', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const issue = 'The release is open: nobody has decided yet whether it may be released.';
    mock.state.projects.push(makeGrownProject({}, { summary: { partial: '', releaseOpen: { run: 'run_ask' }, knownIssues: [issue, 'Another problem.'] } }));
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/projects`);
    await page.getByText('Checks passed, release not decided').waitFor();
    await page.getByText('Also: 2 of 3 features missing, 1 wish not built').waitFor();
    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    await page.locator('.page-title .badge', { hasText: 'Checks passed, release not decided' }).waitFor();
    const notice = page.locator('.notice', { hasText: 'Nobody has decided yet whether it may be released.' });
    assert.equal(await notice.getByRole('link', { name: 'Open the run that asks' }).getAttribute('href'), '#/runs/run_ask');
    assert.deepEqual(await page.locator('.notice li').allTextContents(), ['Another problem.']);
    assert.equal(await page.getByText('This project is not verified.').count(), 0);
    // The longest labels fit on a phone, also in the card of the project on the page of a run.
    mock.addRun({ id: 'run_ask', title: 'Bakery ask', status: 'cancelled', finishedAt: Date.now(), projectId: 'prj_bakery', input: { step: { project: 'prj_bakery', wish: 'x' } } });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`${mock.origin}/#/runs/run_ask`);
    await page.locator('.project-link .badge', { hasText: 'Checks passed, release not decided' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    await close();
  });

  test('a run that was cancelled, failed or waits names what it has moved in, what is open there, and offers a new check', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const all = `${XSS.script} ${XSS.image}`;
    const grown = makeGrownProject({}, { summary: { knownIssues: [`Checks passed, not reviewed: ${all}`] } });
    Object.assign(grown.summary.growth.features[0], { run: 'run_cut', title: `Order ${all}` });
    mock.state.projects.push(grown);
    const step = { step: { project: 'prj_bakery', wish: 'Orders' } };
    mock.addRun({ id: 'run_other', title: 'Bakery other', status: 'cancelled', finishedAt: Date.now(), projectId: 'prj_bakery', input: step });
    mock.addRun({ id: 'run_cut', title: 'Bakery cut', status: 'waiting_human', waitReason: 'Release?', projectId: 'prj_bakery', input: step });
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/runs/run_cut`);
    const there = page.getByRole('region', { name: 'In the project already' });
    const check = there.getByRole('button', { name: 'Check again' });
    await there.getByText(`F1 Order ${all}`, { exact: true }).waitFor();
    await there.getByText('Still open in the project').waitFor();
    await there.getByText(`Checks passed, not reviewed: ${all}`, { exact: true }).waitFor();
    assert.equal(await check.isDisabled(), true, 'one run at a time');
    await there.getByText('All checks can run again when this run is finished.').waitFor();
    for (const status of ['failed', 'cancelled']) {
      mock.updateRun('run_cut', { status, error: status === 'failed' ? { message: 'The disk is full.' } : null, finishedAt: Date.now() });
      await page.locator('.page-title .badge', { hasText: status === 'failed' ? 'Failed' : 'Cancelled' }).waitFor();
      await until(() => check.isEnabled(), `a check can start after "${status}"`);
      await there.getByText(`F1 Order ${all}`, { exact: true }).waitFor();
    }
    // Somebody else works on the project: that is said, and nothing starts.
    mock.failures.set('POST /api/projects/prj_bakery/check', { status: 409, message: 'Somebody else was faster.' });
    await check.click();
    await page.getByText('Somebody else was faster.').waitFor();
    mock.failures.clear();
    await check.click();
    await page.getByRole('heading', { level: 1, name: 'Bakery orders: check again' }).waitFor();
    assert.deepEqual(mock.state.runs[0].input, { check: { project: 'prj_bakery' } });
    // A run that moved nothing in claims nothing.
    await page.goto(`${mock.origin}/#/runs/run_other`);
    await page.getByRole('heading', { level: 1, name: 'Bakery other' }).waitFor();
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    assert.equal(await there.count(), 0);
    assert.equal(await page.locator('#app img, #app script').count(), 0);
    await close();
  });

  test('a wish that stays after its step was kept is said with the reason, and can be struck from there', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const all = `${XSS.script} ${XSS.image}`;
    mock.state.projects.push(makeGrownProject({ unmet: [{ quote: 'by mail', why: 'x' }, { quote: `a message ${all}`, why: 'y' }] }));
    const steps = [{ id: 'F4', title: 'Phone', state: 'kept', statements: [], notes: [`the table "orders" was tried only without a row ${all}`], wishStays: { quote: `a message ${all}`, why: `you corrected what is built ${all}` } }];
    mock.addRun({ id: 'run_stays', title: 'Bakery stays', status: 'succeeded', finishedAt: Date.now(), projectId: 'prj_bakery', input: { step: { project: 'prj_bakery', unmet: 1, wish: 'x' } }, output: { status: 'unverified', steps } });
    const { page, close } = await openPage(mock.signInUrl);
    const posts = () => mock.requests.filter((r) => r.method === 'POST').map(({ path: target, body }) => [target.replace('/api/projects/prj_bakery', ''), body]);
    await page.goto(`${mock.origin}/#/runs/run_stays`);
    const came = page.getByRole('region', { name: 'What came of it' });
    await came.getByText(`stays on the list of what is not built, because you corrected what is built ${all}.`).waitFor();
    await came.getByText(`Note: the table "orders" was tried only without a row ${all}`, { exact: true }).waitFor();
    assert.equal(await page.locator('#app img, #app script').count(), 0);
    const strike = came.getByRole('button', { name: 'Not needed: a message' });
    await strike.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click();
    assert.deepEqual(posts(), []);
    await strike.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Not needed' }).click();
    await page.getByRole('heading', { level: 1, name: /^Bakery orders: not needed: a message/ }).waitFor();
    assert.deepEqual(posts(), [['/steps/strike', { unmet: 1, quote: `a message ${all}` }]]);
    // It is off the list now, so there is nothing left to say about it.
    mock.state.projects[2].summary.growth.unmet.pop();
    await page.goto(`${mock.origin}/#/runs/run_stays`);
    await came.getByRole('heading', { name: 'Kept: Phone' }).waitFor();
    assert.equal(await strike.count(), 0);
    await close();
  });

  test('a run that another one has overtaken says so instead of a result, and quotes that nobody could compare have no buttons', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject({ uncompared: ['customers pay with PayPal'] }));
    mock.addRun({ id: 'run_old', title: 'Bakery old', status: 'succeeded', finishedAt: Date.now(), projectId: 'prj_bakery', input: { check: { project: 'prj_bakery' } }, output: { status: 'unverified', verify: null, outdated: true } });
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/runs/run_old`);
    await page.locator('.notice', { hasText: 'Another run has stored the state of this project since. So this run has changed nothing' }).waitFor();
    assert.equal(await page.getByRole('region', { name: 'What the checks found' }).count(), 0);
    assert.equal(await page.locator('.page-title .badge').textContent(), 'Done');
    await page.goto(`${mock.origin}/#/runs`);
    await page.locator('.row', { hasText: 'Bakery old' }).getByText('Another run has stored the state of the project since').waitFor();

    await page.goto(`${mock.origin}/#/projects/prj_bakery`);
    const invented = page.getByRole('region', { name: 'Could not be compared with your request' });
    await invented.getByText('customers pay with PayPal').waitFor();
    assert.equal(await invented.getByRole('button').count(), 0);
    const names = await page.locator('section h2').allTextContents();
    assert.equal(names.indexOf('Could not be compared with your request'), names.indexOf('Wishes that were not built') + 1);
    await page.getByRole('region', { name: 'Wishes that were not built' }).getByText(/stays also after its step was kept/).waitFor();
    await close();
  });

  test('a run that may not go on says why and offers the same step as a new one', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    mock.state.projects.push(makeGrownProject());
    const step = { step: { project: 'prj_bakery', wish: 'Orders' } };
    const old = mock.addRun({ title: 'Bakery: Orders', status: 'cancelled', finishedAt: Date.now(), projectId: 'prj_bakery', input: step });
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/runs/${old.id}`);
    const fresh = page.getByRole('button', { name: 'Start the step again as a new one' });
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    assert.equal(await fresh.count(), 0, 'nothing is refused yet');
    const other = mock.addRun({ title: 'Bakery: other', status: 'running', projectId: 'prj_bakery', input: step });
    mock.failures.set(`POST /api/runs/${old.id}/retry`, { status: 409, code: 'E_CONFLICT', message: '"Bakery" is still being worked on.', details: { runId: other.id } });
    await retry.click();
    await page.getByText('This run cannot go on. "Bakery" is still being worked on.').waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open the other run' }).getAttribute('href'), `#/runs/${other.id}`);
    // Still busy: the new one is refused with its reason, and the offer stays.
    await fresh.click();
    await page.getByText('"Bakery orders" is still being worked on.').waitFor();
    mock.updateRun(other.id, { status: 'succeeded', finishedAt: Date.now() });
    await fresh.click();
    await page.getByRole('heading', { level: 1, name: 'Bakery orders: Orders' }).waitFor();
    assert.deepEqual(mock.state.runs[0].input, step);

    // The builder refused it after it was started again.
    mock.updateRun(old.id, { status: 'failed', error: { code: 'E_CONFLICT', message: 'The project has changed since.' } });
    await page.goto(`${mock.origin}/#/runs/${old.id}`);
    await page.getByText('This run cannot go on. The project has changed since.').waitFor();
    assert.equal(await page.getByText('The project has changed since.').count(), 1, 'said once');
    await fresh.waitFor();
    // Every other failure keeps its words and is not called a refusal.
    mock.updateRun(old.id, { status: 'failed', error: { code: 'E_NOT_GREEN', message: 'Its checks fail.' } });
    await page.getByText('Finished steps are kept, so "Try again" continues from there.').waitFor();
    assert.equal(await fresh.count(), 0);
    await close();
  });

  test('the two questions of a step are answered in the inbox', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const run = mock.addRun({ title: 'Bakery orders: cancel', status: 'running' });
    const body = '**Cancel an order**\n\n1. A visitor opens the order and cancels it.\n2. The owner sees that it was cancelled.';
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/inbox`);
    await page.getByText('Nothing is waiting for you').waitFor();

    const first = mock.ask(run.id, { kind: 'approval', stepKey: 'step:statements', title: 'Add this to Bakery orders?', body });
    const card = page.getByRole('article', { name: 'Add this to Bakery orders?' });
    await card.waitFor();
    assert.deepEqual(await card.locator('ol > li').allTextContents(), ['A visitor opens the order and cancels it.', 'The owner sees that it was cancelled.']);
    assert.equal(await card.locator('ol').evaluate((/** @type {Element} */ n) => getComputedStyle(n).listStyleType), 'decimal');
    await card.getByRole('button', { name: 'Send the correction' }).click();
    await card.getByText('Write what should be different first.').waitFor();
    await card.getByLabel('Correction').fill('Only before noon');
    // A correction that was written must not be lost by pressing "Yes".
    await card.getByRole('button', { name: 'Yes, add this' }).click();
    await card.getByText('You wrote a correction.').waitFor();
    assert.equal(first.status, 'pending');
    await card.getByRole('button', { name: 'Send the correction' }).click();
    await until(() => first.status === 'answered', 'the correction arrives');
    assert.deepEqual(first.answer, { approved: false, comment: 'Only before noon' });

    // Applied once: the second time there is no field that would be ignored.
    const second = mock.ask(run.id, { kind: 'approval', stepKey: 'step:statements:2', title: 'Add this to Bakery orders?', body });
    await card.getByText('Your correction is included.').waitFor();
    assert.equal(await card.getByRole('textbox').count(), 0);
    await card.getByRole('button', { name: 'Yes, add this' }).click();
    await until(() => second.status === 'answered', 'the yes arrives');
    assert.deepEqual(second.answer, { approved: true });

    const third = mock.ask(run.id, { kind: 'approval', stepKey: 'step:statements', title: 'Add this to Bakery orders?', body });
    await card.getByRole('button', { name: 'Stop' }).click();
    await until(() => third.status === 'answered', 'the stop arrives');
    assert.deepEqual(third.answer, { approved: false });

    const failed = mock.ask(run.id, { kind: 'choice', stepKey: 'step:after-failure:F2', title: 'The step did not pass', body: 'Expected: cancelled', options: [{ value: 'again', label: 'Try again' }, { value: 'stop', label: 'Stop' }] });
    const choice = page.getByRole('article', { name: 'The step did not pass' });
    await choice.getByRole('radio', { name: 'Try again' }).check();
    assert.equal(await choice.getByRole('textbox').count(), 0, 'nobody would read a comment');
    await choice.getByRole('button', { name: 'Send choice' }).click();
    await until(() => failed.status === 'answered', 'the choice arrives');
    assert.deepEqual(failed.answer, { value: 'again' });
    await close();
  });

  test('server errors, lost sessions and unknown pages are explained', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const { page, close } = await openPage(mock.signInUrl);
    // Home loads the projects too; the prepared failure is for the next page.
    await page.getByRole('heading', { name: 'Repair shop booking', exact: true }).waitFor();
    mock.failures.set('GET /api/projects', { status: 500, message: 'The disk is full.' });
    await page.goto(`${mock.origin}/#/projects`);
    await page.getByRole('alert').getByText('The disk is full.').waitFor();
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('heading', { name: 'Repair shop booking' }).waitFor();

    await page.goto(`${mock.origin}/#/runs/nope`);
    await page.getByText('Not found: run nope').first().waitFor();
    await page.goto(`${mock.origin}/#/runs/..`);
    await page.getByText('This link is not valid.').first().waitFor();
    await page.goto(`${mock.origin}/#/nowhere/at/all`);
    await page.getByRole('heading', { name: 'Page not found' }).waitFor();

    await page.goto(`${mock.origin}/#/workflows/idea-to-backlog`);
    const editor = page.getByLabel('Definition (JSON)');
    await until(async () => (await editor.inputValue()).includes('idea-to-backlog'), 'the editor is filled');
    await editor.fill('{\n  "id": 1,\n  oops }');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText(/not valid JSON \(line 3\)/).waitFor();
    await editor.fill('{ "id": "idea-to-backlog", "name": "X", "steps": [] }');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.locator('.editor-problems').getByText('needs at least one step').waitFor();

    await page.goto(`${mock.origin}/#/runs/run_failed`);
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep it running' }).click();
    assert.equal(mock.state.runs.find((r) => r.id === 'run_failed')?.status, 'queued');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel the run' }).click();
    await until(() => mock.state.runs.find((r) => r.id === 'run_failed')?.status === 'cancelled', 'the run is cancelled');

    mock.state.signedIn = false;
    await page.goto(`${mock.origin}/#/backlog`);
    await page.getByRole('heading', { name: 'Please sign in again' }).waitFor();
    await page.getByText('/?token=…').waitFor();
    await close();
  });

  test('works with the keyboard on a phone, moves the focus, and never scrolls sideways', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const { page, close } = await openPage(mock.signInUrl, { viewport: { width: 360, height: 740 }, colorScheme: 'dark' });
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.focus();
    await page.keyboard.press('Enter');
    assert.equal(await menu.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    assert.ok(await menu.evaluate((/** @type {Element} */ n) => n === document.activeElement));
    await menu.press('Enter');
    await page.getByRole('link', { name: 'Projects', exact: true }).press('Enter');
    await until(() => page.evaluate(() => document.activeElement?.tagName === 'H1' && document.activeElement.textContent === 'Projects'), 'the heading has the focus');
    assert.equal(await page.title(), 'Projects · AutoForge');

    await page.goto(`${mock.origin}/#/projects/prj_shop`);
    const remove = page.getByRole('button', { name: 'Delete' });
    await remove.press('Enter');
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await until(() => remove.evaluate((/** @type {Element} */ n) => n === document.activeElement), 'the focus returns to the button');
    assert.equal(mock.state.projects[0].status, 'verified');

    for (const hash of ['', 'setup', 'setup/hours', 'runs', 'runs/run_failed', 'inbox', 'projects', 'projects/prj_shop?file=src/server.js', 'workflows', 'workflows/idea-to-backlog', 'new-workflow', 'capabilities', 'research', 'lessons', 'backlog', 'settings/providers', 'settings/hours', 'settings/builder', 'settings/safety', 'settings/research']) {
      await page.goto(`${mock.origin}/#/${hash}`);
      await page.waitForFunction(() => document.querySelector('#main .skeleton') === null);
      const { over, unnamed } = await page.evaluate(() => ({
        over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        unnamed: [...document.querySelectorAll('button, input, select, textarea, a[href]')].filter((n) => {
          const control = /** @type {any} */ (n);
          return !(control.labels?.length || n.getAttribute('aria-label') || n.textContent?.trim());
        }).map((n) => n.outerHTML.slice(0, 120)),
      }));
      assert.deepEqual({ over, unnamed }, { over: 0, unnamed: [] }, `#/${hash}`);
      assert.equal(await page.locator('h1').count(), 1, `one main heading on #/${hash}`);
    }
    await menu.press('Enter');
    await page.getByRole('button', { name: 'Theme: system' }).click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');
    await page.reload();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    await close();
  });

  test('models that are not offered any more are marked, and a test of the provider removes them from the list', async (t) => {
    const mock = await startMockDashboard();
    t.after(() => mock.close());
    const [provider] = mock.state.providers;
    const route = { provider: provider.id, model: 'retired-model' };
    mock.state.routes.code = [route, { provider: provider.id, model: 'auto' }];
    mock.state.routeStates = [{ role: 'code', ...route, modelGone: true, lastError: `closed to new users ${XSS}` }];
    const { page, close } = await openPage(mock.signInUrl);
    await page.goto(`${mock.origin}/#/settings/providers`);
    const list = page.getByRole('group', { name: 'Writing code' });
    await list.getByText(/The provider answered that it does not offer this model\. "Test" on the provider asks it again now\. \(closed to new users/).waitFor();
    assert.equal(await page.locator('.route-gone:visible').count(), 1);

    const text = 'retired-model: no longer offered by the provider, so it is left out (closed).';
    mock.state.probe = { answered: false, summary: 'No model answered just now.', keyProblem: null, models: [{ model: 'retired-model', state: 'gone', text }] };
    mock.state.routes.code = [{ provider: provider.id, model: 'auto' }];
    mock.state.routeStates = [];
    await page.getByRole('button', { name: `Test ${provider.label}` }).click();
    await page.getByText('The connection works, the models do not answer yet.').waitFor();
    await page.getByText(text).waitFor();
    await page.getByText('No model answered just now.').waitFor();
    await until(async () => (await list.getByLabel(/choice 1: model/).inputValue()) === 'auto', 'the list of models is up to date');
    assert.equal(await page.locator('.route-gone:visible').count(), 0);
    await close();
  });
});

describe('dashboard with the real server', { skip: browser ? false : reason }, () => {
  /** @type {string} */
  let dir;
  /** @type {any} */
  let app;
  /** @type {any} */
  let server;
  /** @type {any} */
  let gateway;
  /** @type {any} */
  let info;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'));
    app = await createApp({ home: path.join(dir, 'home'), env: { ...process.env, FORGE_PROJECTS: path.join(dir, 'projects') }, llm: createMockLlm(), loadCapabilities: false, logToConsole: false });
    server = createServer(app, { port: 0 });
    info = await server.start();
    gateway = await startFakeLlmServer();
  });
  after(async () => {
    await server?.stop();
    await gateway?.close();
    await app?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  test('every page loads, settings are saved, and a question is answered', async () => {
    const { services } = app;
    services.engine.registerKind('demo', async (/** @type {any} */ ctx) => {
      ctx.log('info', `hello ${XSS.image}`);
      const answer = await ctx.human('ask', { kind: 'input', title: 'Your shop', schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, size: { type: 'integer' } } } });
      return `Welcome, **${answer.name}**`;
    });
    const run = services.engine.createRun({ kind: 'demo', title: 'Demo run' });
    const project = services.projects.create({ name: 'Real project', kind: 'app', request: 'x' });
    fs.writeFileSync(path.join(project.dir, 'FORGE_REPORT.md'), '# Report\n\n**Verified** by a test.');
    services.projects.update(project.id, { status: 'verified' });
    const { page, close } = await openPage(info.link);
    for (const hash of ['', 'runs', 'inbox', 'projects', 'workflows', 'workflows/daily-research-digest', 'capabilities', 'research', 'lessons', 'backlog', 'settings/providers', 'settings/hours', 'settings/builder', 'settings/safety', 'settings/research', 'setup', 'setup/hours']) {
      await page.goto(`${info.url}/#/${hash}`);
      await page.waitForFunction(() => document.querySelector('#main .skeleton') === null);
      assert.equal(await page.getByRole('alert').filter({ hasText: /\S/ }).count(), 0, `no error on #/${hash}`);
    }

    // Provider and hours through the setup pages.
    await page.goto(`${info.url}/#/setup`);
    await page.getByLabel('Address (URL)').fill(gateway.baseUrl);
    await page.getByLabel('API key').fill('unified-key-4321');
    await page.getByRole('button', { name: 'Save and test connection' }).click();
    await page.getByText(/Connected\. 2 models available/).waitFor();
    await page.getByText('Key saved ••••4321').waitFor();
    await page.getByRole('link', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await page.getByLabel('What should I build?').waitFor();

    for (const [name, button] of [['providers', 'Save models'], ['providers', 'Save limits'], ['hours', 'Save'], ['builder', 'Save'], ['safety', 'Save'], ['research', 'Save']]) {
      await page.goto(`${info.url}/#/settings/${name}`);
      const answered = page.waitForResponse((/** @type {any} */ r) => r.request().method() === 'PUT');
      await page.getByRole('button', { name: button, exact: true }).click();
      const response = await answered;
      assert.equal(response.status(), 200, `${name}: ${await response.text()}`);
    }

    // The live log and an answer.
    await page.goto(`${info.url}/#/runs/${run.id}`);
    services.engine.tick();
    await page.getByRole('log').getByText('hello <img src=x').waitFor();
    await page.getByLabel('Name').fill('Bike shop');
    await page.getByRole('button', { name: 'Send answer' }).click();
    await until(() => services.engine.getRun(run.id).status === 'queued', 'the answer is stored');
    services.engine.tick();
    await page.locator('.markdown strong', { hasText: 'Bike shop' }).waitFor();

    // Project report, backlog, research note, workflow switch.
    await page.goto(`${info.url}/#/projects/${project.id}`);
    await page.locator('.markdown strong', { hasText: 'Verified' }).waitFor();
    await page.goto(`${info.url}/#/backlog`);
    await page.getByLabel('What should be built?').fill('A birthday calendar');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'Skip A birthday calendar' }).click();
    await page.getByRole('button', { name: 'Put A birthday calendar back' }).waitFor();
    await page.goto(`${info.url}/#/research`);
    await page.getByText('Add a web page or a note').click();
    await page.getByLabel('Title').fill('Opening hours');
    await page.getByLabel('Text', { exact: true }).fill('The workshop opens at nine in the morning.');
    await page.getByRole('button', { name: 'Add the note' }).click();
    await page.getByText('Opening hours', { exact: true }).waitFor();
    await page.getByLabel('Search what is already known').fill('workshop');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.locator('mark', { hasText: 'workshop' }).waitFor();
    await page.goto(`${info.url}/#/workflows/idea-to-backlog`);
    await page.getByRole('switch').click();
    await until(() => services.workflows.get('idea-to-backlog')?.enabled === false, 'the workflow is off');
    const editor = page.getByLabel('Definition (JSON)');
    await editor.fill('{ "id": "idea-to-backlog", "name": "X", "steps": [{ "id": "a", "type": "nope" }] }');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.locator('.editor-problems').getByText('Not saved').waitFor();

    // A build started from Home reaches the engine as the contract says.
    await page.goto(`${info.url}/#/`);
    await page.getByLabel('What should I build?').fill('A recipe box');
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: /recipe box/i }).waitFor();
    const [build] = services.engine.listRuns({ kind: 'build' });
    assert.equal(build.input.request, 'A recipe box');
    assert.equal(build.input.mode, 'auto');
    await close();
  });
});
