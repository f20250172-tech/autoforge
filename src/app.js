// @ts-check
/**
 * Composition root: builds the Services container that every part of AutoForge works with.
 * Nothing here contains logic of its own; it only wires modules together in dependency order.
 */
import path from 'node:path';
import { createLogger } from './core/log.js';
import { systemClock } from './core/clock.js';
import { openDatabase } from './core/db.js';
import { createEventBus } from './core/events.js';
import { ensureDirs, resolvePaths } from './core/paths.js';
import { createSecretStore } from './core/secrets.js';
import { createSettingsStore } from './core/settings.js';
import { createEngine } from './engine/engine.js';
import { createProviderStore } from './llm/providers.js';
import { createLlmRouter } from './llm/router.js';
import { registerBuiltinTools } from './tools/builtin.js';
import { createToolRegistry } from './tools/registry.js';
import { createLessonService } from './lessons/service.js';
import { createResearchBase } from './research/kb.js';
import { registerResearchKind } from './research/researcher.js';
import { createWebClient } from './research/web.js';
import { createBlueprintLibrary, loadBuiltinBlueprints } from './capabilities/blueprints.js';
import { createCapabilityRegistry } from './capabilities/registry.js';
import { registerBuildKind } from './builder/pipeline.js';
import { createProcessManager } from './builder/processes.js';
import { createProjectStore } from './builder/projects.js';
import { registerWorkflowKind } from './workflows/interpreter.js';
import { createWorkflowStore, importBuiltinWorkflows } from './workflows/store.js';
import { createTriggerManager } from './workflows/triggers.js';
import { createBacklogStore } from './scheduler/backlog.js';
import { createScheduler, getConcurrency } from './scheduler/scheduler.js';

/**
 * @typedef {import('./types.js').Services} Services
 * @typedef {import('./types.js').LlmRouter} LlmRouter
 * @typedef {import('./types.js').Clock} Clock
 * @typedef {import('./types.js').Logger} Logger
 * @typedef {import('./llm/providers.js').ProviderStore} ProviderStore
 */

/**
 * @typedef {object} App
 * @property {Services} services
 * @property {ProviderStore} providers LLM provider registry (keys are stored encrypted)
 * @property {() => Promise<void>} close stop the scheduler, built projects and active runs, then close the database
 */

/**
 * @param {{
 *   root?: string,
 *   home?: string,
 *   env?: Record<string, string | undefined>,
 *   clock?: Clock,
 *   logger?: Logger,
 *   llm?: LlmRouter,
 *   fetchImpl?: typeof fetch,
 *   loadCapabilities?: boolean,
 *   logToConsole?: boolean,
 * }} [options] `llm` replaces the real router (tests); `loadCapabilities: false` skips installing and registering
 *   capabilities (fast start for read-only commands)
 * @returns {Promise<App>}
 */
export async function createApp(options = {}) {
  const env = options.env ?? process.env;
  const clock = options.clock ?? systemClock;
  const paths = resolvePaths({ root: options.root, home: options.home, env });
  ensureDirs(paths);
  const logger =
    options.logger ??
    createLogger({ scope: 'forge', file: path.join(paths.logsDir, 'forge.log'), stream: options.logToConsole === false ? null : undefined, clock });
  const db = openDatabase(paths.dbFile, clock);
  const bus = createEventBus({ onError: (err, topic) => logger.warn('event listener failed', { topic, error: String(err) }) });
  const settings = createSettingsStore(db, clock);
  const secrets = createSecretStore(db, paths.secretKeyFile, clock);

  /** @type {ProviderStore} */
  let providers;
  /** @type {LlmRouter} */
  let llm;
  if (options.llm) {
    llm = options.llm;
    providers = createProviderStore({ db, secrets, clock });
  } else {
    const router = createLlmRouter({ db, settings, secrets, clock, logger: logger.child('llm') });
    llm = router;
    providers = router.providers;
  }

  const tools = createToolRegistry();
  registerBuiltinTools(tools);
  const web = createWebClient({ settings, secrets, providers, fetchImpl: options.fetchImpl, logger: logger.child('web') });
  const research = createResearchBase({ db, clock, web });

  /** Filled below; modules resolve their collaborators through it at call time. @type {Services} */
  const services = /** @type {any} */ ({ paths, clock, logger, db, bus, settings, secrets, llm, tools, research, web });

  const lessons = createLessonService({ db, paths, clock, research, logger: logger.child('lessons') });
  const engine = createEngine({ db, bus, clock, logger: logger.child('engine'), getServices: () => services, getConcurrency: () => getConcurrency(settings) });
  const blueprints = createBlueprintLibrary({ logger: logger.child('blueprints') });
  const projects = createProjectStore({ db, clock, paths });
  const processes = createProcessManager({ projects, logger: logger.child('processes'), clock });
  const workflows = createWorkflowStore({ db, clock, engine, getTools: () => tools });
  const triggers = createTriggerManager({ db, clock, bus, workflows, secrets, logger: logger.child('triggers') });
  const backlog = createBacklogStore({ db, clock });
  const capabilities = createCapabilityRegistry({ db, clock, paths, logger: logger.child('capabilities'), getServices: () => services });
  const scheduler = createScheduler({ engine, triggers, backlog, settings, clock, paths, logger: logger.child('scheduler') });
  Object.assign(services, { engine, blueprints, projects, processes, workflows, triggers, backlog, capabilities, scheduler, lessons });

  registerBuildKind(engine);
  registerResearchKind(engine);
  registerWorkflowKind(engine);

  loadBuiltinBlueprints(blueprints, paths.blueprintsDir);
  try {
    importBuiltinWorkflows(workflows, paths.builtinWorkflowsDir);
  } catch (err) {
    logger.warn('could not import the built-in workflows', { error: err instanceof Error ? err.message : String(err) });
  }
  if (options.loadCapabilities !== false) {
    try {
      await capabilities.loadAll();
    } catch (err) {
      logger.warn('could not load capabilities', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  let closed = false;
  return {
    services,
    providers,
    async close() {
      if (closed) return;
      closed = true;
      // Interrupt active runs first (they return to the queue): scheduler.stop() waits for the engine to go idle,
      // which would otherwise take as long as the current build.
      await engine.shutdown().catch(() => {});
      await scheduler.stop().catch(() => {});
      await processes.stopAll().catch(() => {});
      db.close();
    },
  };
}
