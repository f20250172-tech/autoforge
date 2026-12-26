// @ts-check
/**
 * The pages of the project in a real browser: every HTML page in public/ is opened as a visitor opens it. A page
 * belongs to the owner when it asks one of the owner's routes (/api/admin/…) and is refused with 401, or shows a
 * password field and loads a script that names the sign-in. Such a page is used after signing in as well: through its
 * own form when it shows a password field, otherwise with a session that was opened elsewhere.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { requestsOf } from '../../lib/browser-page.js';
import { openBrowser } from '../../lib/browser-testing.js';
import { startTestService } from '../../lib/testing.js';

const PUBLIC_DIR = path.join(import.meta.dirname, '..', '..', 'public');

const pages = fs.readdirSync(PUBLIC_DIR, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.html$/i.test(entry.name))
  .map((entry) => path.relative(PUBLIC_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();

/** @param {string} address of a script @returns {boolean} */
const namesSignIn = (address) => {
  const file = path.join(PUBLIC_DIR, decodeURIComponent(address));
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('/api/admin/login');
};

test('every page of the project works in a browser without an error', async (t) => {
  if (pages.every((name) => name.startsWith('lib/'))) return; // no page of the project yet
  const { createApp } = await import(new URL('../../src/app.js', import.meta.url).href);
  const site = await startTestService(createApp, { quiet: true });
  t.after(site.close);
  site.outside('https://', null);
  const browser = await openBrowser(t);
  /** @type {string[]} */
  const problems = [];
  for (const name of pages) {
    const address = `/${name.split('/').map(encodeURIComponent).join('/')}`;
    const found = (/** @type {string} */ when, /** @type {string[]} */ errors) => (
      problems.push(...errors.map((error) => `public/${name}${when}: ${error}`)));
    try {
      const page = await browser.open(site, address);
      const before = page.errors;
      found('', before);
      const asked = requestsOf(page);
      const hasField = await page.isVisible('input[type="password"]');
      const refused = asked.some((one) => one.path.startsWith('/api/admin/') && one.status === 401);
      if (!refused && !(hasField && asked.some((one) => one.type === 'Script' && namesSignIn(one.path)))) continue;
      site.clock.advance(60_000); // so that many pages do not use up the attempts of one minute
      await page.signInAsOwner({ form: hasField });
      found(', after the sign-in of the owner', page.errors.filter((error) => !before.includes(error)));
    } catch (err) {
      found('', [/** @type {Error} */ (err).message]);
    }
  }
  assert.ok(problems.length === 0, `${problems.length} problem(s) of the pages in a browser:\n${problems.join('\n')}`);
});
