// @ts-check
/**
 * Reordering a queue that is sorted by priority (highest first), then by age (oldest first).
 * @typedef {{ id: string, priority: number, createdAt: number }} Item
 */

/** @template {Item} T @param {T[]} items @returns {T[]} the order in which the scheduler takes them */
export function sortQueue(items) {
  // The sort is stable, and the API returns equal items in feed order.
  return [...items].sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
}

/**
 * The smallest set of priority changes that moves one item by one place.
 * @param {Item[]} items pending items @param {string} id @param {-1 | 1} direction -1 = earlier, 1 = later
 * @returns {Array<{ id: string, priority: number }>} changes to send; empty when it cannot move
 */
export function moveItem(items, id, direction) {
  const order = sortQueue(items);
  const from = order.findIndex((i) => i.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= order.length) return [];
  [order[from], order[to]] = [order[to], order[from]];
  /** @type {Array<{ id: string, priority: number }>} */
  const changes = [];
  let below = order[order.length - 1];
  for (let i = order.length - 2; i >= 0; i--) {
    const item = order[i];
    const staysAbove = item.priority > below.priority || (item.priority === below.priority && item.createdAt < below.createdAt);
    if (staysAbove) below = item;
    else {
      const priority = below.priority + 1;
      changes.push({ id: item.id, priority });
      below = { ...item, priority };
    }
  }
  return changes;
}
