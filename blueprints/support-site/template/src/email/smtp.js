// @ts-check
/**
 * STUB: Optional e-mail channel over SMTP.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §2.2
 *   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `OWNER_EMAIL` ★ | | optional e-mail channel |
 *
 * SPEC §7
 *   E-mail (when SMTP is configured) mirrors owner alerts to `OWNER_EMAIL` and customer
 *   confirmations/updates to customers with an e-mail address.
 *
 * Building blocks:
 *   Read the connection from `app.settings.effective('email')`; an empty `host` means that e-mail is off.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will attach `app.services.email`.
 * @param {App} _app
 */
export function install(_app) {}
