import test from 'node:test';
import assert from 'node:assert/strict';
import { callRoute, createService } from '../../src/foundation/service.js';

test('foundation: unknown paths are answered with 404', async (t) => {
  const server = createService({ routes: {} }).listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  assert.equal((await fetch(`http://127.0.0.1:${port}/nothing`)).status, 404);
});

test('foundation: a route has to return an object', () => {
  assert.throws(() => callRoute(() => 5, null), TypeError);
});
