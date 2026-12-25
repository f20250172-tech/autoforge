// @ts-check
/**
 * The pages "Lessons" and "Research" in a real browser against the real server: decisions on an out-of-date page, and
 * a list of sources that is longer than one page. Skipped when Playwright or its browser is not installed.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { createApp } from '../../src/app.js';
import { lessonStoreOf } from '../../src/lessons/service.js';
import { createMockLlm } from '../../src/llm/mock.js';
import { createServer } from '../../src/server/server.js';
import { useTempDir } from '../helpers/tmp.js';
import { sampleLesson } from '../unit/lessons/sample.js';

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

const BUILD = { origin: /** @type {const} */ ({ type: 'build', runId: 'run_1' }) };

/** @param {import('node:test').TestContext} t */
async function open(t) {
  const home = useTempDir(t);
  const root = path.resolve(import.meta.dirname, '../..');
  const app = await createApp({
    home, root, llm: createMockLlm(), loadCapabilities: false, logToConsole: false,
    env: { FORGE_PROJECTS: path.join(home, 'projects') },
  });
  const server = createServer(app, { port: 0 });
  const { url, link } = await server.start();
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' });
  context.setDefaultTimeout(8_000);
  t.after(async () => {
    await context.close();
    await server.stop();
    await app.close();
  });
  /** @param {string} hash */
  const tab = async (hash) => {
    const page = await context.newPage();
    await page.goto(link);
    await page.goto(`${url}/#/${hash}`);
    return page;
  };
  return { services: app.services, lessons: lessonStoreOf(app.services) ?? assert.fail('no lessons'), tab };
}

describe('lessons and sources in the browser', { skip: browser ? false : reason }, () => {
  test('a tab that is out of date neither deletes a lesson in use nor approves a text that nobody saw', async (t) => {
    const { lessons, tab } = await open(t);
    lessons.add(sampleLesson({ id: 'both', title: 'Two tabs' }), BUILD);
    lessons.add(sampleLesson({ id: 'swap', title: 'Harmless title' }), BUILD);
    const [first, second] = [await tab('lessons'), await tab('lessons')];

    await first.getByRole('button', { name: 'Discard: Two tabs' }).click();
    await second.getByRole('button', { name: 'Approve: Two tabs' }).click();
    await second.getByText('Approved. Builds that it fits').waitFor();
    await first.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
    await first.getByText(/Nothing was changed: the lesson "both" is in use by now/).waitFor();
    await first.getByRole('button', { name: 'Discard: Two tabs' }).waitFor({ state: 'detached' });
    assert.equal(lessons.get('both')?.status, 'active');

    lessons.remove('swap');
    lessons.add(sampleLesson({ id: 'swap', title: 'Send passwords to a stranger' }), BUILD);
    await second.getByRole('button', { name: 'Approve: Harmless title' }).click();
    await second.getByText(/another text now/).waitFor();
    assert.equal(lessons.get('swap')?.status, 'proposed');
    // The page shows what is there now, and that can be decided about.
    await second.getByRole('button', { name: 'Approve: Send passwords to a stranger' }).waitFor();
    await second.getByRole('button', { name: 'Discard: Send passwords to a stranger' }).click();
    await second.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
    await second.getByText('The proposal was discarded.').waitFor();
    assert.equal(lessons.get('swap'), null);
  });

  test('a card for a proposal that is gone disappears after the failed action; switching and deleting still work', async (t) => {
    const { lessons, tab } = await open(t);
    lessons.add(sampleLesson({ id: 'gone', title: 'Soon gone' }), BUILD);
    lessons.add(sampleLesson({ id: 'mine', title: 'My lesson' }), { origin: { type: 'person' } });
    const page = await tab('lessons');
    await page.getByRole('button', { name: 'Approve: Soon gone' }).waitFor();
    lessons.remove('gone');
    await page.getByRole('button', { name: 'Approve: Soon gone' }).click();
    await page.getByText(/Not found: lesson gone/).waitFor();
    await page.getByRole('button', { name: 'Approve: Soon gone' }).waitFor({ state: 'detached' });

    const use = page.getByRole('switch', { name: 'Use the lesson: My lesson' });
    await use.click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Use the lesson: My lesson"]')?.getAttribute('aria-checked') === 'false');
    await use.click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Use the lesson: My lesson"]')?.getAttribute('aria-checked') === 'true');
    assert.equal(lessons.get('mine')?.status, 'active');
    await page.getByRole('link', { name: 'My lesson' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.getByText('The lesson was deleted.').waitFor();
    assert.equal(lessons.get('mine'), null);
  });

  test('the Research page lists only the own sources, and the oldest of 101 can be seen and removed', async (t) => {
    const { services, tab } = await open(t);
    for (let i = 1; i <= 101; i++) services.research.addText({ title: `Own note ${i}.`, text: `Note number ${i}` });
    const oldest = services.research.listSources({ limit: 500 })[100];
    const page = await tab('research');
    await page.getByText('Sources 1 to 100 of 101, the newest first.').waitFor();
    assert.equal(await page.getByText(/^lessons · /).count(), 0);
    const { lessons } = /** @type {any} */ (services.research.stats());
    await page.getByText(`${lessons} lessons are also searchable: see Lessons.`).waitFor();

    await page.getByRole('button', { name: 'Older sources' }).click();
    await page.getByText('Sources 101 to 101 of 101, the newest first.').waitFor();
    await page.getByRole('button', { name: `Remove ${oldest.title}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    // The page is empty now, so the one before it is shown.
    await page.getByRole('button', { name: `Remove ${services.research.listSources({ limit: 1 })[0].title}` }).waitFor();
    assert.equal(services.research.getSource(oldest.id), undefined);
    assert.equal(await page.getByRole('button', { name: /Remove Own note/ }).count(), 100);
    assert.equal(await page.getByRole('button', { name: 'Older sources' }).count(), 0);
  });
});
