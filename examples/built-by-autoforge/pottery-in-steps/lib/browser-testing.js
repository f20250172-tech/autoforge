// @ts-check
/**
 * Tests that use a page the way a person does, in a browser that is installed on this computer:
 *
 *   const site = await startTestService(createApp);
 *   t.after(site.close);
 *   const browser = await openBrowser(t);
 *   const page = await browser.open(site, '/index.html');
 *   await page.fill('#name', 'Ann');
 *   await page.click('#send');
 *   await page.waitForText('#message', 'Thank you');
 *
 * Without a browser the test is skipped, with NO_BROWSER_REASON. Nothing waits longer than a few seconds, and every
 * failure says what was expected and what the page showed instead. docs/FOUNDATION.md tells more.
 */
import { openPage, WAIT_MS } from './browser-page.js';
import { findBrowsers, PATH_TOO_LONG, START_MS, startBrowser } from './browser-program.js';
import { connect } from './browser-watch.js';
import { errorMessage, namesWhatExists } from './errors.js';

/** AutoForge looks for this text: with it, the pages of the project were not checked in a browser. */
export const NO_BROWSER_REASON = 'no Chrome, Edge or Chromium is installed';

/**
 * Start a browser for one test; it ends with the test.
 * @param {import('node:test').TestContext} t the `t` of the test
 * @param {{ waitMs?: number }} [options] how long something may take to appear in a page
 */
export async function openBrowser(t, { waitMs = WAIT_MS } = {}) {
  if (typeof t?.after !== 'function' || typeof t.skip !== 'function') {
    throw new TypeError("openBrowser(t) needs the t of the test: test('…', async (t) => { … })");
  }
  /** @param {string} reason @returns {never} */
  const skip = (reason) => {
    t.skip(reason);
    // Only this ends the test here. A test that is marked as skipped does not count as failed.
    throw new Error(`Skipped, not failed: ${reason}`);
  };
  const programs = findBrowsers();
  if (programs.length === 0) skip(NO_BROWSER_REASON);
  /** @type {import('./browser-program.js').RunningBrowser | undefined} */
  let running;
  let why = '';
  const started = Date.now();
  for (const program of programs) {
    if (Date.now() - started > START_MS / 2) break; // one that hangs has taken the time of the others
    try {
      running = await startBrowser(program);
      break;
    } catch (err) {
      if (/** @type {any} */ (err).code === PATH_TOO_LONG) skip(errorMessage(err));
      why ||= errorMessage(err); // of the preferred one; others may be no more than a hint how to install them
    }
  }
  if (!running) return skip(`${NO_BROWSER_REASON} that starts. ${why}`);
  const { address, end } = running;
  /** @type {import('./browser-watch.js').Connection | undefined} */
  let connection;
  t.after(async () => {
    const asked = await connection?.send('Browser.close').then(() => true, () => false);
    connection?.close();
    await end(asked);
  });
  connection = await connect(address);
  const devtools = connection;
  await devtools.send('Browser.setDownloadBehavior', { behavior: 'deny' });

  const browser = {
    /**
     * Open a page of the site as a new visitor: every opened page has cookies of its own.
     * @param {import('./browser-page.js').Site} site what startTestService returned
     * @param {string} address for example `/index.html`
     */
    open: (site, address) => openPage(devtools, site, address, waitMs),
  };
  Object.setPrototypeOf(browser, namesWhatExists('browser', ["open(site, '/index.html')"],
    ' It returns the page. The browser closes by itself after the test.'));
  return browser;
}

