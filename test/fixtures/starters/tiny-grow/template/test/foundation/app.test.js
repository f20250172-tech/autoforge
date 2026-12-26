import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestService } from '../../lib/testing.js';
import { createApp } from '../../src/app.js';

test('foundation: the service answers, and an unknown address is refused', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  assert.deepEqual((await site.request('GET', '/healthz')).json, { ok: true });
  assert.equal((await site.request('GET', '/nothing')).status, 404);
});
