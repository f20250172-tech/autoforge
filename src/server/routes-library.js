// @ts-check
/**
 * What AutoForge can use: capabilities, tools, blueprints and the research base.
 */
import { NotFoundError, ValidationError } from '../core/errors.js';
import { progressOf } from '../research/deep/progress.js';
import { sourceStates, wakeSource } from '../research/deep/source-states.js';
import { intParam, reportFailuresAs, requireText, strictObject } from './http.js';
import { RESEARCH_SCHEMA, requireQuestion, toRunView } from './routes-runs.js';
import { titleFrom } from './title.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../research/researcher.js').ResearchInput} ResearchInput */

const SOURCE_SCHEMA = strictObject({
  url: { type: 'string', maxLength: 2_000 },
  title: { type: 'string', maxLength: 300 },
  text: { type: 'string' },
  collection: { type: 'string', maxLength: 200 },
});

/** @param {Router} router @param {RouteDeps} deps */
export function registerCapabilityRoutes(router, { app }) {
  const { capabilities, tools, blueprints } = app.services;

  const registry = /** @type {import('../capabilities/registry.js').FullRegistry} */ (capabilities);

  /** A version as listed; the one in use says where a rollback leads, because only the registry knows. */
  function listVersions() {
    const all = capabilities.list();
    /** @param {string} name */
    const inUse = (name) => capabilities.get(name)?.version;
    return all.map((c) => ({ ...c, rollbackTo: c.version === inUse(c.name) ? registry.rollbackVersion(c.name) : null }));
  }

  router.add('GET', '/api/capabilities', () => ({
    capabilities: listVersions(),
    tools: tools.list().map(({ name, description, risk, source }) => ({ name, description, risk, source })),
    blueprints: blueprints.list().map(({ manifest: { name, version, title, description }, source }) => (
      { name, version, title, description, source })),
  }));

  /** @type {Record<string, (name: string) => unknown>} */
  const actions = {
    enable: (name) => capabilities.enable(name),
    disable: (name) => capabilities.disable(name),
    rollback: (name) => capabilities.rollback(name),
  };
  for (const [action, act] of Object.entries(actions)) {
    router.add('POST', `/api/capabilities/:name/${action}`, async ({ params }) => {
      await act(params.name);
      const capability = capabilities.get(params.name);
      if (!capability) throw new NotFoundError(`capability ${params.name}`);
      return { capability };
    });
  }

  router.add('DELETE', '/api/capabilities/:name', ({ params }) => {
    capabilities.remove(params.name);
    return { ok: true };
  });
}

/** @param {Router} router @param {RouteDeps} deps */
export function registerResearchRoutes(router, { app }) {
  const { research, engine } = app.services;

  router.add('GET', '/api/research/search', ({ query }) => ({
    hits: research.search(query.get('q') ?? '', {
      collection: query.get('collection') || undefined,
      limit: intParam(query, 'limit', { min: 1, max: 50 }),
    }),
  }));

  router.add('GET', '/api/research/sources', ({ query }) => ({
    sources: research.listSources({
      limit: intParam(query, 'limit', { min: 1, max: 500 }),
      offset: intParam(query, 'offset'),
    }),
    stats: research.stats(),
  }));

  router.add('POST', '/api/research/sources', async ({ json }) => {
    const { url, title, text, collection } = await json(SOURCE_SCHEMA, 'research source');
    if ((url === undefined) === (text === undefined)) {
      throw new ValidationError('Give either the address of a web page ("url") or a "title" and a "text".');
    }
    if (text !== undefined) {
      const name = requireText(title, 'title', 'Give the text a title.');
      return { source: research.addText({ title: name, text, collection }) };
    }
    const address = requireText(url, 'url', 'Enter the address of a web page.');
    // The page, not AutoForge, is the problem: 502, as for a model that does not answer.
    return { source: await reportFailuresAs(502, () => research.addUrl(address, { collection })) };
  });

  router.add('DELETE', '/api/research/sources/:id', ({ params }) => {
    if (!research.removeSource(params.id)) throw new NotFoundError(`research source ${params.id}`);
    return { ok: true };
  });

  router.add('GET', '/api/research/notes', () => ({ notes: research.listNotes() }));

  router.add('POST', '/api/research/ask', async ({ json }) => {
    const input = await json(RESEARCH_SCHEMA, 'research request');
    const title = titleFrom(requireQuestion(input));
    return { run: toRunView(engine.createRun({ kind: 'research', title, input })) };
  });

  router.add('GET', '/api/research/runs/:id', ({ params }) => {
    const run = engine.getRun(params.id);
    if (run.kind !== 'research') throw new NotFoundError(`research ${params.id}`);
    const { depth, size } = /** @type {ResearchInput} */ (run.input);
    // Only a deep research counts its pages and points.
    return { run: toRunView(run), progress: depth === 'deep' ? progressOf(engine.listSteps(run.id), size) : null };
  });

  // Where the deep research searches: not "sources", which are the texts of the research base here.
  router.add('GET', '/api/research/tools', () => sourceStates(app.services));

  router.add('POST', '/api/research/tools/:id/wake', ({ params }) => ({ source: wakeSource(app.services, params.id) }));
}
