// @ts-check
/**
 * STUB: Knowledge base articles and full-text search.
 *
 * Not implemented yet: `install` does nothing, so that the rest of the site can run. Contract from SPEC.md:
 *
 * SPEC §4
 *   **kb** — `search(query, limit) → [{ id, question, answer, score }]`, `list()`, `create()`, `update()`, `remove()`,
 *   `syncFromConfig()` (FAQ entries from the config become `source = 'config'` articles; admin articles are untouched).
 *
 * Building blocks:
 *   The FTS5 index `kb_fts` (rowid = kb_articles.id) is kept in sync by triggers; see src/schema.js. Quote visitor text
 *   before using it in MATCH: characters such as `"`, `*` and `-` are query syntax.
 */

/** @typedef {import('./app.js').App} App */

/**
 * Will attach `app.services.kb`.
 * @param {App} _app
 */
export function install(_app) {}
