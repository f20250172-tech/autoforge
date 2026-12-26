// @ts-check
/** The pages of the project in public/. Every message says what is wrong and what to do instead. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadFeatures } from '../../lib/features.js';
import { startTestService } from '../../lib/testing.js';
import { checkPages, findMissing, findUnknownCalls } from './page-rules.js';

const ROOT = path.join(import.meta.dirname, '..', '..');
const { problems, references, calls, files, shared } = checkPages(path.join(ROOT, 'public'), path.join(ROOT, 'src'));

/** @param {string[]} found */
const none = (found) => assert.ok(found.length === 0, `${found.length} problem(s) in the pages:\n${found.join('\n')}`);

test('the pages of the project work under the security policy of the site', () => none(problems));

test('every page loads /lib/site.js and has a place for the navigation', () => none(shared));

test('every page and widget that a feature names is there', async (t) => {
  const features = await loadFeatures(); // stops at one that has no file, and says so
  const named = features.flatMap(({ file, pages, widgets }) => (
    [...pages.map((page) => page.address), ...widgets].map((address) => ({ where: file, address, page: '/' }))));
  if (named.length === 0) return;
  const { createApp } = await import(new URL('../../src/app.js', import.meta.url).href);
  const site = await startTestService(createApp, { quiet: true });
  t.after(site.close);
  none(await findMissing(named, (address) => site.request('GET', address)));
});

test('every file and address that a page of the project names exists', async (t) => {
  if (references.every(({ page }) => page.startsWith('/lib/'))) return; // no page of the project yet
  const { createApp } = await import(new URL('../../src/app.js', import.meta.url).href);
  const site = await startTestService(createApp, { quiet: true });
  t.after(site.close);
  none(await findMissing(references, (address) => site.request('GET', address)));
});

test('every address that a script of a page calls is a route of the service', async (t) => {
  if (calls.length === 0) return;
  const { createApp } = await import(new URL('../../src/app.js', import.meta.url).href);
  const site = await startTestService(createApp, { quiet: true });
  t.after(site.close);
  none(findUnknownCalls(calls, site.routes(), files));
});

