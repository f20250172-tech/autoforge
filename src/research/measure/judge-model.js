// @ts-check
/** Asks one certain model, although AutoForge otherwise chooses by itself which of its models answers. */
import { ConfigError } from '../../core/errors.js';
import { sha256 } from '../../core/util.js';
import { createLlmRouter } from '../../llm/router.js';

/** @typedef {import('../../types.js').LlmRouter} LlmRouter */

/**
 * @param {string} name "provider/model"; the name of a model may hold more "/"
 * @returns {{ provider: string, model: string }}
 */
export function parseJudge(name) {
  const at = name.indexOf('/');
  const [provider, model] = [name.slice(0, at).trim(), name.slice(at + 1).trim()];
  if (at < 1 || model === '') {
    throw new ConfigError(`"${name.slice(0, 80)}" names no judge. Give the provider and the model, such as `
      + '"gemini/gemini-flash-lite-latest".');
  }
  return { provider, model };
}

/**
 * @param {string} name
 * @returns {string} for a file name. Without the part of a hash, "x:free" and "x-free" would share their marks
 */
export const judgeSlug = (name) => (
  `${name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')}-${sha256(name).slice(0, 6)}`);

/**
 * All judges share one router, so that together they keep to the number of calls per minute of a provider.
 * @param {Pick<Parameters<typeof createLlmRouter>[0], 'db' | 'settings' | 'secrets' | 'clock' | 'logger'>
 *   & Partial<Parameters<typeof createLlmRouter>[0]>} deps of the measuring home
 * @returns {(name: string) => LlmRouter}
 */
export function createJudgeRouters(deps) {
  /** @type {Array<{ provider: string, model: string }>} */
  let route = [];
  const routes = () => ({ plan: route, code: route, review: route, fast: route, chat: route });
  /** @type {any} */
  const settings = {
    ...deps.settings,
    get: (/** @type {string} */ key, /** @type {unknown} */ fallback) => (
      key === 'llm.routes' ? routes() : deps.settings.get(key, fallback)),
  };
  const router = createLlmRouter({ ...deps, settings });
  return (name) => {
    const { provider, model } = parseJudge(name);
    const known = router.providers.list().filter(({ enabled }) => enabled).map(({ id }) => id);
    if (!known.includes(provider)) {
      throw new ConfigError(`There is no provider "${provider.slice(0, 60)}". Providers of this installation: `
        + `${known.join(', ') || 'none'}.`);
    }
    return {
      ...router,
      complete(request) {
        // The router reads the routes before it waits for anything, so no other call can come in between.
        route = [{ provider, model }];
        return router.complete(request);
      },
    };
  };
}
