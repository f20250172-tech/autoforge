// @ts-check
/**
 * The routes of the project. A project's own tests may check its functions and never call a route; then a route that
 * fails on every call goes unnoticed until the owner uses it. So each route is asked once here, with nothing or with
 * an empty body, as a visitor and, where it is the owner's, as the owner. Whatever it answers is right, except an
 * error of its own: that is a defect in the project's code, and the failure names what the service logged.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../../lib/testing.js';

/** Routes that the foundation brings; its own tests ask them, and two of them would end the session used here. */
const OF_THE_FOUNDATION = /^\/(?:healthz|api\/site|api\/admin\/(?:login|login-link|logout|password|me))$/;

test('every route of the project answers without an error of its own', async (t) => {
  const { createApp } = await import(new URL('../../src/app.js', import.meta.url).href);
  const site = await startTestService(createApp);
  t.after(site.close);
  site.outside('https://', null); // other services are not there, which a route has to survive
  // The cause is in the failure below; the same lines on the screen would only repeat it.
  t.mock.method(process.stderr, 'write', () => true);
  const routes = site.routes().filter((route) => !OF_THE_FOUNDATION.test(route.pattern));
  const owner = routes.some((route) => route.admin) ? await site.signInAsAdmin() : {};
  /** @type {string[]} */
  const problems = [];
  let visitor = 0;
  // Reading first: a route that removes something must not empty what another one is asked to show.
  const order = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
  routes.sort((a, b) => order.indexOf(a.method) - order.indexOf(b.method));
  for (const { method, pattern, admin } of routes) {
    const address = pattern.replace(/:[^/]+/g, '1');
    const body = method === 'GET' || method === 'HEAD' ? undefined : {};
    try {
      await site.request(method, address, { ...(admin ? owner : {}), body, ip: `198.51.100.${++visitor % 250}` });
    } catch (err) {
      const { message } = /** @type {Error} */ (err);
      problems.push(message.startsWith(`${method} ${address}`) ? message : `${method} ${pattern}: ${message}`);
    }
  }
  assert.ok(problems.length === 0, `${problems.length} route(s) of the project fail when they are called:\n${problems.join('\n\n')}`);
});
