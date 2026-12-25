// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveItem, sortQueue } from '../../../ui/backlog-order.js';
import { href, matchRoute, parseHash } from '../../../ui/router.js';

const ROUTES = [{ pattern: '/', value: 'home' }, { pattern: '/runs/:id', value: 'run' }, { pattern: '/runs', value: 'runs' }];

test('matches routes and reads parameters', () => {
  assert.deepEqual(matchRoute(ROUTES, parseHash('')), { value: 'home', params: {} });
  assert.deepEqual(matchRoute(ROUTES, parseHash('#/runs/')), { value: 'runs', params: {} });
  assert.deepEqual(matchRoute(ROUTES, parseHash('#/runs/a%2Fb?x=1')), { value: 'run', params: { id: 'a/b' } });
  assert.equal(matchRoute(ROUTES, parseHash('#/nope')), null);
  assert.deepEqual(parseHash('#/runs?status=a&q=x%3Fy').query, { status: 'a', q: 'x?y' });
});

test('links survive hostile ids and broken escapes', () => {
  const link = href(['runs', '../x?y#z'], { a: '1&2', b: undefined });
  assert.deepEqual(matchRoute(ROUTES, parseHash(link)), { value: 'run', params: { id: '../x?y#z' } });
  assert.equal(parseHash(link).query.a, '1&2');
  assert.deepEqual(parseHash('#/runs/%E0%A4%A').segments, ['runs', '%E0%A4%A']);
});

/** @param {number[]} priorities */
const queue = (priorities) => priorities.map((priority, i) => ({ id: String.fromCharCode(97 + i), priority, createdAt: i }));
/** @param {ReturnType<typeof queue>} items @param {string} id @param {-1 | 1} direction */
const after = (items, id, direction) => {
  const changes = new Map(moveItem(items, id, direction).map((c) => [c.id, c.priority]));
  return sortQueue(items.map((i) => ({ ...i, priority: changes.get(i.id) ?? i.priority }))).map((i) => i.id).join('');
};

test('moving an item swaps exactly one place, whatever the priorities are', () => {
  for (const priorities of [[0, 0, 0, 0], [3, 2, 1, 0], [5, 5, 1, 1], [0, 9, 0, 9]]) {
    const items = queue(priorities);
    const order = sortQueue(items).map((i) => i.id);
    order.forEach((id, i) => {
      for (const direction of /** @type {const} */ ([-1, 1])) {
        const expected = [...order];
        const to = i + direction;
        if (to >= 0 && to < order.length) [expected[i], expected[to]] = [expected[to], expected[i]];
        assert.equal(after(items, id, direction), expected.join(''), `${priorities} ${id} ${direction}`);
      }
    });
  }
  assert.deepEqual(moveItem(queue([0]), 'zz', 1), []);
});
