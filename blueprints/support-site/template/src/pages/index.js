// @ts-check
/**
 * STUB: Public pages (with render.js, home.js, track.js, privacy.js, seo.js) and static files.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §5
 *   `GET /` home (hero, offerings, process, testimonials when present, FAQ, interest form, contact, footer),
 *   `GET /track` order tracking (optional `?code=`), `GET /privacy`, `GET /theme.css` (CSS variables from `brand`;
 *   text colour on brand backgrounds is chosen for ≥ 4.5:1 contrast), `GET /robots.txt`, `GET /sitemap.xml`,
 *   `GET /healthz` → `{ ok, version, uptimeSec, db, whatsapp }`, static files under `/assets/` (from `public/`) and the
 *   admin app under `/admin/`. Pages include title, meta description, Open Graph tags and LocalBusiness JSON-LD from the
 *   config. All dynamic text is HTML-escaped.
 *
 * Building blocks:
 *   Nothing serves static files yet. This module mounts them:
 *     `app.router.get('/assets/*', staticFiles({ root: path.join(app.rootDir, 'public') }))`
 *     `app.router.get('/admin/*', staticFiles({ root: path.join(app.rootDir, 'admin') }))`
 *   `/healthz` exists already (src/app.js). `app.router.setErrorPage(...)` renders 404 and error pages.
 */

/** @typedef {import('../app.js').App} App */

/**
 * Will register the routes above.
 * @param {App} _app
 */
export function install(_app) {}
