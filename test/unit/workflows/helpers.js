// @ts-check
/** A small but real AutoForge for workflow tests: real database, engine, bus, settings and tool registry. */
import path from 'node:path';
import { createEngine } from '../../../src/engine/engine.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createEventBus } from '../../../src/core/events.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { createToolRegistry } from '../../../src/tools/registry.js';
import { registerWorkflowKind } from '../../../src/workflows/interpreter.js';
import { createWorkflowStore } from '../../../src/workflows/store.js';
import { createTestDb } from '../../helpers/db.js';
import { makeTempDir, removeTempDir } from '../../helpers/tmp.js';

/** Local time, like cron itself, so the tests pass in every time zone. */
export const START = new Date(2030, 0, 15, 12, 0, 0).getTime();

/** A logger that remembers its lines. */
export function createMemoryLogger() {
  /** @type {string[]} */
  const lines = [];
  /** @param {string} level */
  const at = (level) => (/** @type {string} */ message) => void lines.push(`${level}: ${message}`);
  /** @type {any} */
  const logger = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => logger, lines };
  return logger;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Parameters<typeof registerWorkflowKind>[1]} [deps] fakes for the interpreter
 */
export function createWorld(t, deps = {}) {
  const dir = makeTempDir();
  const clock = createFakeClock(START);
  const db = createTestDb(clock);
  /** @type {unknown[]} */
  const listenerErrors = [];
  const bus = createEventBus({ onError: (err) => listenerErrors.push(err) });
  const logger = createMemoryLogger();
  const llm = createMockLlm();
  const tools = createToolRegistry();
  /** @type {any} */
  const services = {
    clock, db, bus, logger, llm, tools,
    paths: { tmpDir: path.join(dir, 'tmp') },
    settings: createSettingsStore(db, clock),
    projects: { getBySlug: (/** @type {string} */ slug) => (slug === 'demo' ? { id: 'p1', slug, dir } : undefined) },
  };
  const engine = createEngine({
    db, bus, clock, logger, getServices: () => services,
    sleepFn: async (ms) => clock.advance(ms),
  });
  services.engine = engine;
  services.workflows = createWorkflowStore({ db, clock, engine });
  registerWorkflowKind(engine, deps);
  t.after(async () => {
    await engine.shutdown();
    db.close();
    removeTempDir(dir);
  });

  /** @param {string} name @param {(input: any, ctx: any) => unknown} handler */
  function tool(name, handler) {
    tools.register({
      name, description: name, inputSchema: {}, risk: 'safe', source: 'builtin',
      handler: async (input, ctx) => handler(input, ctx),
    });
  }

  /** @param {any[]} steps @param {Record<string, unknown>} [rest] @returns {any} */
  const define = (steps, rest = {}) => ({ id: 'flow', name: 'Flow', steps, ...rest });

  /**
   * Save and start a workflow and run it until it ends or needs something from outside.
   * @param {any[]} steps @param {Record<string, unknown>} [rest] @param {unknown} [input]
   */
  async function run(steps, rest, input) {
    services.workflows.save(define(steps, rest));
    return engine.runToCompletion(services.workflows.start('flow', input).id);
  }

  /** @param {string} runId @param {unknown} answer */
  async function answer(runId, answer) {
    const [task] = engine.listHumanTasks({ runId, status: 'pending' });
    engine.answerHumanTask(task.id, answer, 'test');
    return engine.runToCompletion(runId);
  }

  /** Workflow step events as "id state". @param {string} runId */
  const trace = (runId) =>
    engine
      .listEvents(runId, { limit: 2000 })
      .filter((e) => e.type === 'step' && e.data.state)
      .map((e) => `${e.data.stepId} ${e.data.state}`);

  return { dir, clock, db, bus, logger, llm, tools, tool, services, engine, workflows: services.workflows, define, run, answer, trace, listenerErrors };
}
