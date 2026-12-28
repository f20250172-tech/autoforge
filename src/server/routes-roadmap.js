// @ts-check
/**
 * Roadmaps: tools that AutoForge builds for itself, one after the other. Building one item at once is for the command
 * line only: whoever may name a kit decides what is built from it.
 */
import { listRoadmaps, retryItem, roadmapStatus, startRoadmap, stopRoadmap } from '../scheduler/roadmap.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */

/** @param {Router} router @param {RouteDeps} deps */
export function registerRoadmapRoutes(router, { app: { services } }) {
  router.add('GET', '/api/roadmaps', () => ({
    roadmaps: listRoadmaps(services).map(({ name }) => roadmapStatus(services, name)),
  }));
  router.add('GET', '/api/roadmaps/:name', ({ params }) => ({ roadmap: roadmapStatus(services, params.name) }));
  router.add('POST', '/api/roadmaps/:name/start', ({ params }) => ({ roadmap: startRoadmap(services, params.name) }));
  router.add('POST', '/api/roadmaps/:name/stop', ({ params }) => ({ roadmap: stopRoadmap(services, params.name) }));
  router.add('POST', '/api/roadmaps/:name/items/:key/retry', ({ params }) => (
    { roadmap: retryItem(services, params.name, params.key) }
  ));
}
