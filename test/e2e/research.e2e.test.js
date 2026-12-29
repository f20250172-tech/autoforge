// @ts-check
/**
 * The deep research in a real browser: its states against the mock API, and one whole research against the real server
 * with the model and the web of a story. Skipped when Playwright or its browser is not installed.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { createApp } from '../../src/app.js';
import { createServer } from '../../src/server/server.js';
import { deepOutput, restingTool, usedUpTool } from '../helpers/deep-research-fixture.js';
import { XSS, startMockDashboard } from '../helpers/mock-dashboard-api.js';
import { useTempDir } from '../helpers/tmp.js';
import { VIADUCT } from '../unit/research/deep/stories.js';
import { createWorld } from '../unit/research/deep/world.js';

const QUESTION = 'How long is the Marbeck Viaduct, and what did it cost?';
const PHONE = { viewport: { width: 360, height: 740 } };

/** @type {any} */
let browser;
let reason = '';
try {
  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
} catch (err) {
  reason = `needs Playwright with Chromium: ${String(err instanceof Error ? err.message : err).split('\n')[0]}`;
}
after(() => browser?.close());

/**
 * A signed-in page. A script error, a refused script or a request to another site fails the test.
 * @param {import('node:test').TestContext} t @param {string} link @param {object} [options]
 */
async function openPage(t, link, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options });
  context.setDefaultTimeout(8_000);
  const page = await context.newPage();
  /** @type {string[]} */
  const complaints = [];
  page.on('pageerror', (/** @type {Error} */ e) => complaints.push(e.message));
  page.on('console', (/** @type {any} */ m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) complaints.push(m.text()); });
  page.on('request', (/** @type {any} */ r) => { if (!r.url().startsWith(new URL(link).origin)) complaints.push(`request to ${r.url()}`); });
  await page.goto(link);
  t.after(async () => {
    const pwned = await page.evaluate(() => /** @type {any} */ (window).__pwned);
    await context.close();
    assert.deepEqual([pwned, ...complaints], [undefined]);
  });
  return page;
}

/** @param {import('node:test').TestContext} t @param {any} [run] @param {object} [options] of the browser */
async function openResearch(t, run = {}, options) {
  const mock = await startMockDashboard();
  t.after(() => mock.close());
  const { id } = mock.addRun({ kind: 'research', title: QUESTION, input: { question: QUESTION, depth: 'deep', size: 'medium' }, ...run });
  const page = await openPage(t, mock.signInUrl, options);
  /** @param {string} hash */
  const show = async (hash) => {
    await page.goto(`${mock.origin}/#/${hash}`);
    await page.waitForFunction(() => document.querySelector('#main .skeleton') === null);
  };
  return { mock, id, page, show, open: () => show(`research?run=${id}`) };
}

/** Is it wider than the screen, does a control have no name, and is a level of heading left out? @param {any} page */
const flaws = (page) => page.evaluate(() => {
  const levels = [...document.querySelectorAll('#main :is(h1, h2, h3, h4, h5)')].map((n) => Number(n.tagName[1]));
  return {
    over: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    unnamed: [...document.querySelectorAll('button, select, a[href]')].filter((n) => !(/** @type {any} */ (n).labels?.length || n.getAttribute('aria-label') || n.textContent?.trim())).length,
    skipped: levels.filter((level, i) => level > (levels[i - 1] ?? 0) + 1),
  };
});
const NO_FLAWS = { over: 0, unnamed: 0, skipped: [] };

describe('deep research in the browser', { skip: browser ? false : reason }, () => {
  test('the size is asked only for a deep research, and the older depths go where they went before', async (t) => {
    const { mock, page, show } = await openResearch(t);
    await show('research');
    const size = page.getByLabel('How many questions to the language model?');
    assert.equal(await size.isVisible(), false);
    await page.getByLabel('Ask a research question').fill('What is moss?');
    await page.getByRole('button', { name: 'Start research' }).click();
    await page.waitForURL(/#\/runs\/run_\d+$/);

    await show('research');
    await page.getByLabel('How thorough?').selectOption('deep');
    await size.selectOption({ label: 'Large: at most 100' });
    await page.getByLabel('Ask a research question').fill('What is fern?');
    await page.getByRole('button', { name: 'Start research' }).press('Enter');
    await page.waitForURL(/#\/research\?run=run_\d+$/);
    await page.getByRole('heading', { level: 1, name: 'What is fern?' }).waitFor();
    assert.deepEqual(mock.requests.filter((r) => r.path === '/api/research/ask').map((r) => r.body), [
      { question: 'What is moss?', depth: 'standard' }, { question: 'What is fern?', depth: 'deep', size: 'large' },
    ]);
  });

  test('a research shows how far it is, waits, and then its report without a reload', async (t) => {
    const { mock, id, page, show, open } = await openResearch(t, { status: 'running', progress: { phase: `Reading 2 of 6: ${XSS.image}`, percent: 30 } }, PHONE);
    await show('research');
    await page.getByRole('link', { name: QUESTION }).click();
    await page.getByRole('heading', { level: 1, name: QUESTION }).waitFor();
    await page.getByText(`Reading 2 of 6: ${XSS.image}`).waitFor();
    await page.getByText('Not planned yet').waitFor();

    const step = await page.locator('[aria-live]', { hasText: 'Reading 2' }).elementHandle();
    mock.state.progress[id] = { pagesRead: 2, points: { asked: 3, found: 1 }, calls: { used: 4, most: 40 } };
    mock.updateRun(id, { progress: { phase: 'Reading 3 of 6: Repairs', percent: 37 } });
    await page.getByText('Reading 3 of 6: Repairs').waitFor();
    await page.getByText('1 of 3', { exact: true }).waitFor();
    await page.getByText('4 of at most 40').waitFor();
    assert.equal(await page.getByRole('progressbar').evaluate((/** @type {HTMLProgressElement} */ n) => n.value), 37);
    assert.equal(await step.evaluate((/** @type {Element} */ n) => n.isConnected && n.textContent), 'Reading 3 of 6: Repairs', 'a screen reader hears the change');
    assert.deepEqual(await flaws(page), NO_FLAWS);

    mock.updateRun(id, { status: 'waiting_quota', wakeAt: Date.now() + 7_200_000 });
    await page.getByText('You do not have to do anything.').waitFor();
    mock.updateRun(id, { status: 'succeeded', output: deepOutput(''), finishedAt: Date.now() });
    await page.getByRole('heading', { name: 'Report' }).waitFor();
    await page.getByText('2 of 3 (1 not certain)').waitFor();
    assert.equal(await page.getByRole('progressbar').count(), 0);
    await open();
    await page.getByText('Not found: 1 point.').waitFor();
    assert.deepEqual(await flaws(page), NO_FLAWS);
  });

  test('a number in the report opens its source with the keyboard, and hostile text stays text', async (t) => {
    const { page, open } = await openResearch(t, { status: 'succeeded', output: deepOutput(XSS.image), finishedAt: Date.now() }, { ...PHONE, colorScheme: 'dark' });
    await open();
    const number = page.getByRole('button', { name: /^Source 2: Marbeck Viaduct$/ }).first();
    await number.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Source 2' });
    await dialog.getByText(`it is one of the longer bridges of the region. ${XSS.image}`).waitFor();
    await dialog.getByText('reference work, no date').waitFor();
    assert.match(await dialog.innerText(), /2,310 metres \[2\] it is/, 'a number that stands on the page is no number of ours');
    assert.equal(await dialog.getByRole('link', { name: 'Marbeck Viaduct' }).getAttribute('href'), 'https://lexicon.example/marbeck-viaduct');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await number.evaluate((/** @type {Element} */ n) => n === document.activeElement), 'the focus is back on the number');

    await page.getByRole('button', { name: /^Source 3: Repairs/ }).first().click();
    await page.getByRole('dialog').getByText('news, 12 May 2019. Same text: evening.example').waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByText('Show all 4 quotations').press('Enter');
    await page.getByText('withdrawn').waitFor();
    assert.equal(await page.locator('.evidence-list > li').count(), 4);
    assert.equal(await page.locator('table').count(), 0, 'the wide table has become the list');
    assert.equal(await page.locator('#app :is(img, script, [onerror])').count(), 0);
    assert.deepEqual(await flaws(page), NO_FLAWS);
  });

  test('in the list of answers the quotations of a report still look like something that opens', async (t) => {
    const { mock, page, show } = await openResearch(t, {}, PHONE);
    mock.state.notes.unshift({ ...mock.state.notes[0], ...deepOutput(''), id: 'note_deep', question: QUESTION });
    await show('research');
    await page.locator('.note > summary', { hasText: QUESTION }).click();
    const inside = page.locator('.note summary', { hasText: 'Show all 4 quotations' });
    await inside.waitFor();
    assert.equal(await inside.evaluate((/** @type {Element} */ n) => getComputedStyle(n).display), 'list-item', 'only then it has its triangle');
    assert.deepEqual(await flaws(page), NO_FLAWS);
  });

  test('the page of the run shows the same report, once, and leads to the page of the research', async (t) => {
    const { id, page, show } = await openResearch(t, { status: 'succeeded', output: deepOutput(XSS.image), finishedAt: Date.now() }, PHONE);
    await show(`runs/${id}`);
    await page.getByRole('heading', { name: 'Report', exact: true }).waitFor();
    assert.equal(await page.locator('table').count(), 0, 'the wide table has become the list');
    assert.equal(await page.getByText('Show all 4 quotations').count(), 1);
    assert.equal(await page.locator('.citations').count(), 0, 'no second list of the sources');
    await page.getByRole('button', { name: /^Source 1: / }).first().click();
    await page.getByRole('dialog', { name: 'Source 1' }).locator('blockquote').waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    assert.deepEqual(await flaws(page), NO_FLAWS);
    await page.getByRole('link', { name: 'Open the research' }).click();
    await page.waitForURL(new RegExp(`#/research\\?run=${id}$`));

    // The answer of the older depths keeps its list of sources, and has no page of its own.
    await show('runs/run_research');
    await page.getByRole('heading', { name: 'Answer', exact: true }).waitFor();
    assert.equal(await page.locator('.citations').count(), 1);
    assert.equal(await page.getByRole('link', { name: 'Open the research' }).count(), 0);
  });

  test('without a model the page says so before a question is asked, and a failed research leads to the setup', async (t) => {
    const mock = await startMockDashboard({ configured: false });
    t.after(() => mock.close());
    const { id } = mock.addRun({ kind: 'research', title: QUESTION, input: { question: QUESTION, depth: 'deep' }, status: 'failed', error: { message: 'No LLM provider is configured.' }, finishedAt: Date.now() });
    const page = await openPage(t, mock.signInUrl, PHONE);
    await page.goto(`${mock.origin}/#/research`);
    await page.getByText('No language model is set up yet, and a research needs one.').waitFor();
    await page.goto(`${mock.origin}/#/research?run=${id}`);
    await page.getByRole('link', { name: 'Set up a language model' }).click();
    await page.waitForURL(/#\/setup$/);

    const { page: ready, show } = await openResearch(t);
    await show('research');
    assert.equal(await ready.getByText('No language model is set up yet').isVisible(), false);
  });

  test('the settings say that a deep research reads as many pages as its size allows', async (t) => {
    const { page, show } = await openResearch(t);
    await show('settings/research');
    await page.getByText('How many pages a deep research reads depends on the size you choose for it.').waitFor();
  });

  test('a research that failed or is gone says so, and what to do', async (t) => {
    const { mock, id, page, show, open } = await openResearch(t, { status: 'failed', error: { message: 'No model provider is set up.' }, finishedAt: Date.now() });
    await open();
    await page.getByText('This research failed. No model provider is set up.').waitFor();
    await page.getByRole('link', { name: 'Open the run' }).last().click();
    await page.waitForURL(new RegExp(`#/runs/${id}$`));
    await show('research?run=run_gone');
    await page.getByRole('alert').filter({ hasText: 'Not found' }).waitFor();
    // An answer of the older depths has a list of sources instead of quotations, and opens them the same way.
    await show('research?run=run_research');
    await page.getByRole('button', { name: /^Source 1: / }).first().click();
    await page.getByRole('dialog', { name: 'Source 1' }).getByRole('link').waitFor();
    assert.equal(mock.state.runs.find((r) => r.id === 'run_research').input.depth, undefined);
  });

  test('the sources say who made them and why they rest, and a resting one can be used again', async (t) => {
    const { mock, page, show } = await openResearch(t, { status: 'succeeded', output: deepOutput('') }, PHONE);
    const [roadmap] = mock.state.roadmaps;
    const items = roadmap.items;
    roadmap.items = items.map((/** @type {any} */ i) => ({ ...i, state: 'not started' }));
    await show('research');
    await page.getByText('AutoForge can build search tools for you.').waitFor();
    await page.getByRole('link', { name: 'See the tools' }).click();
    await page.getByRole('heading', { name: 'Tools for deep research' }).waitFor();
    await page.waitForFunction(() => window.scrollY > 200, null, { timeout: 3_000 });
    assert.ok(await page.getByRole('heading', { name: 'Tools for deep research' }).isVisible());
    const top = await page.getByRole('heading', { name: 'Tools for AutoForge itself' }).evaluate((/** @type {Element} */ n) => n.getBoundingClientRect().top);
    const bar = await page.locator('.topbar').evaluate((/** @type {Element} */ n) => n.getBoundingClientRect().bottom);
    assert.ok(top >= bar && top < 200, `the tools are in sight, neither below the queue nor behind the bar: ${top}`);

    mock.state.tools.sources.push(restingTool(`It fell over ${XSS.image}`), usedUpTool());
    roadmap.items = items;
    await show('research');
    await page.getByText('AutoForge is building search tools for you.').waitFor();
    const row = page.getByRole('listitem').filter({ hasText: 'Moss search' });
    await row.getByText(`It failed 3 times in a row. Last problem: It fell over ${XSS.image}`).waitFor();
    assert.match(await row.innerText(), /Built by AutoForge, searches for pages\s+3 of 200 requests today · 410 results so far · 12 statements used in reports/);
    assert.equal(await page.getByRole('button', { name: /^Use .+ now$/ }).count(), 1, 'a daily limit cannot be lifted');
    assert.deepEqual(await flaws(page), NO_FLAWS);
    await page.getByRole('button', { name: 'Use Moss search now' }).press('Enter');
    await row.getByText('Ready').waitFor();
    await page.getByText('Moss search is asked again.').waitFor();

    mock.state.tools = { webEnabled: false, sources: mock.state.tools.sources.slice(2, 3) };
    await page.reload();
    await page.getByText('Web access is turned off, so only your research base is searched.').waitFor();
  });

  test('a tool that was built but not installed says what to do on the page of its run', async (t) => {
    const { mock, page, show } = await openResearch(t);
    const run = mock.addRun({ kind: 'build', title: 'Moss tool', status: 'succeeded', projectId: 'prj_shop', input: { kind: 'capability', request: 'x' }, output: { mode: 'scratch', projectId: 'prj_shop', status: 'verified' } });
    await show(`runs/${run.id}`);
    await page.getByText('The tool was built, but not installed. The report of the project says why.').waitFor();
    await show('runs/run_done');
    await page.getByRole('heading', { level: 1, name: 'Repair shop booking page' }).waitFor();
    assert.equal(await page.getByText('not installed').count(), 0);
  });

  test('the real server: a question becomes a report whose numbers open what the pages said', { timeout: 60_000 }, async (t) => {
    const world = createWorld(t, VIADUCT);
    const home = useTempDir(t);
    const app = await createApp({
      home, root: path.resolve(import.meta.dirname, '../..'), llm: world.llm, loadCapabilities: false, logToConsole: false,
      env: { FORGE_PROJECTS: path.join(home, 'projects') },
    });
    Object.assign(app.services.web, world.web);
    const server = createServer(app, { port: 0 });
    const { url, link } = await server.start();
    t.after(async () => {
      await server.stop();
      await app.close();
    });
    const page = await openPage(t, link);
    await page.goto(`${url}/#/research`);
    await page.getByText('Page reader').waitFor();
    await page.getByLabel('Ask a research question').fill(VIADUCT.question);
    await page.getByLabel('How thorough?').selectOption('deep');
    await page.getByRole('button', { name: 'Start research' }).click();
    await page.getByText('Not planned yet').waitFor();
    app.services.engine.tick();
    await page.getByRole('heading', { name: 'Report' }).waitFor({ timeout: 40_000 });
    await page.getByRole('button', { name: /^Source 1: Marbeck Viaduct/ }).first().click();
    await page.getByRole('dialog', { name: 'Source 1' }).locator('blockquote', { hasText: '2,310' }).waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    assert.equal(await page.locator('table').count(), 0, 'the columns of the real report are known');
    assert.deepEqual(await flaws(page), NO_FLAWS);
    await page.goto(`${url}/#/research`);
    await page.getByRole('listitem').filter({ hasText: 'Web search' }).getByText(/[1-9]\d* requests? today/).waitFor();
  });
});
