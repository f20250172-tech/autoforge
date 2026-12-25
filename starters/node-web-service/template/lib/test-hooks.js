// @ts-check
/**
 * How lib/testing.js reaches into a service that the project's own `createApp({ dataDir, env })` builds: the hooks
 * travel in `env` under a symbol, which no real environment can contain.
 */

/**
 * @typedef {object} Hooks
 * @property {() => number} [now]
 * @property {(line: string) => unknown} [write]              gets the log
 * @property {import('./auth.js').Cost} [passwordCost]
 * @property {number} [requestMs]                             time to send a request
 * @property {string} [uncountedIp]                           the general limit for visitors leaves this address alone
 * @property {() => { method: string, pattern: string, admin: boolean }[]} [routes]  set BY the service: its routes
 */

/** @type {any} */
export const TEST_HOOKS = Symbol('hooks for tests');
