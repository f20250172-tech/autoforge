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
 * @property {(req: import('node:http').IncomingMessage) => void} [onUnexpected]  called after an error of the project was
 *   logged, so not for an `HttpError` or an answer that a route gives on purpose
 * @property {(answer: { method: string, pattern: string, status: number, body: unknown, page: boolean, sent?: unknown }) => void}
 *   [onAnswer] every answer of a route, also one that refuses; `page`: a browser asked, which always sends Sec-Fetch-Mode;
 *   `sent`: the fields of the request, unless it was refused before they were read
 * @property {import('./outside.js').StandIn} [outside]       answers in place of every other service
 * @property {() => { method: string, pattern: string, admin: boolean }[]} [routes]  set BY the service: its routes
 */

/**
 * Every answer of a service under test carries this header, and public/lib/api.js is strict when it sees it. Only
 * lib/router.js can send it: it takes the header out of what a handler returns.
 */
export const UNDER_TEST_HEADER = 'X-Under-Test';

/** @type {any} */
export const TEST_HOOKS = Symbol('hooks for tests');
