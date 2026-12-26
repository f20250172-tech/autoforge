// @ts-check
/** The end of an attempt: what is said when the tests do not pass a second time. Real child processes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NO_BROWSER_REASON } from '../../../../src/builder/browser.js';
import { NO_BROWSER_START, accept } from '../../../../src/builder/steps/accept.js';
import { digestTree } from '../../../../src/builder/steps/workcopy.js';
import { useTempDir } from '../../../helpers/tmp.js';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('F1.1 passes', () => assert.ok(1));\n";

/** @param {import('node:test').TestContext} t @param {string} more in the page test */
async function second(t, more) {
  const dir = useTempDir(t);
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'test', '01-a.page.test.js'), HEAD + more);
  const step = { projectDir: dir, locks: {}, kept: [], number: 1, recordDir: null, feature: { id: 'F1', title: 'x', description: '', statements: ['x'] } };
  const env = /** @type {any} */ ({ projectDir: dir, own: new Set(['test/01-a.page.test.js']), foundation: {}, browser: '/opt/chrome', signal: new AbortController().signal, log() {}, step });
  return accept(env, await digestTree(dir), true);
}

test('tests that pass again are accepted; a test that fails now is the reason', async (t) => {
  const fine = await second(t, '');
  assert.deepEqual([fine.intro, fine.failures, fine.noBrowserStart, Object.keys(fine.accepted).length], ['', [], false, 2]);
  const failing = await second(t, "test('F1.2 fails', () => assert.equal(1, 2));");
  assert.deepEqual([failing.noBrowserStart, failing.failures.map(({ title }) => title)], [false, ['F1.2 fails']]);
  assert.match(failing.intro, /^The tests passed once and failed the second time/);
});

test('a browser that does not start the second time is said first, before what failed beside it', async (t) => {
  const skip = `test('F1.2 page', (t) => t.skip('${NO_BROWSER_REASON} that starts. /opt/chrome: it ended at once.'));\n`;
  for (const [more, titles] of /** @type {const} */ ([[skip, 1], [`${skip}test('F1.3 fails', () => assert.equal(1, 2));`, 2]])) {
    const { intro, failures, noBrowserStart } = await second(t, more);
    assert.deepEqual([intro, noBrowserStart, failures.length], [NO_BROWSER_START, true, titles]);
    assert.equal(failures[0].title, 'the browser could not be started: /opt/chrome: it ended at once.');
  }
});
