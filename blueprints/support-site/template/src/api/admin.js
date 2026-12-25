// @ts-check
/**
 * STUB: Admin JSON API.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §5
 *   `POST login`, `POST logout`, `GET me`, `GET overview`, `GET stream` (SSE),
 *   `GET conversations`, `GET conversations/:id`, `POST conversations/:id/messages`, `POST conversations/:id/mode`,
 *   `POST conversations/:id/status`, `POST conversations/:id/read`,
 *   `GET interests`, `GET interests/:id`, `PATCH interests/:id`, `POST interests/:id/convert`,
 *   `GET orders`, `POST orders`, `GET orders/:id`, `PATCH orders/:id`, `POST orders/:id/status`,
 *   `GET customers`, `GET customers/:id`, `PATCH customers/:id`, `GET customers/:id/export`, `DELETE customers/:id`,
 *   `GET whatsapp/status`, `GET whatsapp/messages`, `POST whatsapp/test`, `POST whatsapp/simulate-inbound`,
 *   `POST whatsapp/retry/:id`, `POST whatsapp/pair`, `POST whatsapp/logout`,
 *   `GET kb`, `POST kb`, `PATCH kb/:id`, `DELETE kb/:id`,
 *   `GET settings`, `PUT settings`, `POST password`,
 *   `GET export/:entity.csv` (`customers` \| `interests` \| `orders`), `POST backup`.
 *
 *   List endpoints accept `limit` (≤ 100), `offset`, and their filters, and return `{ items, total }`.
 *
 * Building blocks:
 *   Protect every route with `...app.services.auth.guard`. `POST login`, `POST logout`, `GET me` and `POST password` exist
 *   already (src/auth.js); registering a route twice is an error. Record changes with
 *   `app.services.auth.audit(action, target, detail, ctx.admin.id)`.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will register the routes above.
 * @param {App} _app
 */
export function install(_app) {}
