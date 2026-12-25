// @ts-check
/**
 * Admin JSON API (SPEC §5 "Admin API"). This file only puts the parts together; `login`, `logout`, `me` and
 * `password` belong to src/auth.js.
 */
import * as conversations from './admin-conversations.js';
import * as customers from './admin-customers.js';
import * as data from './admin-data.js';
import * as orders from './admin-orders.js';
import * as overview from './admin-overview.js';
import * as settings from './admin-settings.js';
import * as stream from './admin-stream.js';
import { adminRoutes } from './admin-util.js';
import * as whatsapp from './admin-whatsapp.js';

/** @typedef {import('../app.js').App} App */

const PARTS = [overview, stream, conversations, orders, customers, whatsapp, settings, data];

/**
 * Registers every route below `/admin/api/` except the account routes.
 * @param {App} app
 */
export function install(app) {
  const routes = adminRoutes(app);
  for (const part of PARTS) part.register(app, routes);
}
