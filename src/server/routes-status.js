// @ts-check
/**
 * Status, the event stream and LLM usage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { RUN_STATUSES } from '../core/schema.js';
import { safeJsonParse } from '../core/util.js';
import { getUsage } from '../llm/freellmapi.js';
import { HANDLED, intParam } from './http.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').SqlValue} SqlValue */

const DEFAULT_DAYS = 7;
const MAX_DAYS = 366;

/** @param {Router} router @param {RouteDeps} deps */
export function registerStatusRoutes(router, { app, stream }) {
  const { services, providers } = app;
  const { db, clock, paths, logger } = services;
  const version = readVersion(paths.root);

  router.add('GET', '/api/status', () => ({
    version,
    node: process.version,
    home: paths.home,
    scheduler: services.scheduler.status(),
    llm: services.llm.status(),
    counts: {
      runs: countRuns(),
      projects: count("SELECT COUNT(*) AS n FROM projects WHERE status != 'archived'"),
      humanPending: count("SELECT COUNT(*) AS n FROM human_tasks WHERE status = 'pending'"),
      backlogPending: count("SELECT COUNT(*) AS n FROM backlog WHERE status = 'pending'"),
    },
  }));

  router.add('GET', '/api/stream', ({ res }) => {
    stream.connect(res);
    return HANDLED;
  });

  router.add('GET', '/api/usage', async ({ query }) => {
    const days = intParam(query, 'days', { min: 1, max: MAX_DAYS }) ?? DEFAULT_DAYS;
    const midnights = localMidnights(clock.now(), days);
    const byDay = midnights.slice(0, -1).map((start, i) => {
      const { calls, okCalls, promptTokens, completionTokens } = usageBetween(start, midnights[i + 1]);
      return { day: localDay(start), calls, okCalls, tokens: promptTokens + completionTokens };
    });
    const byModel = db.all(
      `SELECT COALESCE(routed_via, provider_id || '/' || model) AS model, COUNT(*) AS calls,
              COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens
       FROM llm_calls WHERE ts >= ? AND cached = 0 GROUP BY 1 ORDER BY calls DESC, 1`,
      [midnights[0]],
    );
    const today = usageBetween(midnights[days - 1], midnights[days]);
    return { today, byDay, byModel, freellmapi: await proxyUsage() };
  });

  /** @param {string} sql @returns {number} */
  function count(sql) {
    return Number(db.get(sql)?.n ?? 0);
  }

  function countRuns() {
    /** @type {Record<string, number>} */
    const counts = Object.fromEntries(RUN_STATUSES.map((status) => [status, 0]));
    for (const row of db.all('SELECT status, COUNT(*) AS n FROM runs GROUP BY status')) {
      counts[String(row.status)] = Number(row.n);
    }
    return counts;
  }

  /** Answers from the cache cost nothing and are left out, as in the router's own numbers. @param {SqlValue[]} span */
  function usageBetween(...span) {
    const row = db.get(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(status = 'ok'), 0) AS okCalls,
              COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens
       FROM llm_calls WHERE ts >= ? AND ts < ? AND cached = 0`,
      span,
    );
    return /** @type {{ calls: number, okCalls: number, promptTokens: number, completionTokens: number }} */ (row);
  }

  /** What the proxy itself counted this month; null when there is no proxy or it does not answer. */
  async function proxyUsage() {
    const provider = providers.list().find((p) => p.kind === 'freellmapi' && p.enabled);
    if (!provider) return null;
    try {
      const usage = await getUsage(provider, providers.secretOf(provider));
      if (!usage) return null;
      const { month, requests, tokens, resetsAt } = usage;
      return { month, requests, tokens, resetsAt };
    } catch (err) {
      logger.warn('could not read the FreeLLMAPI usage', { error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }
}

/** @param {string} root @returns {string} */
function readVersion(root) {
  try {
    /** @type {{ version?: unknown }} */
    const manifest = safeJsonParse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), {});
    return String(manifest.version ?? 'unknown');
  } catch {
    return 'unknown';
  }
}

/**
 * Starts of the last `days` local days, oldest first, followed by the start of tomorrow. Calendar arithmetic, because
 * a day has 23 or 25 hours when the clocks change.
 * @param {number} now @param {number} days
 * @returns {number[]} days + 1 instants
 */
export function localMidnights(now, days) {
  const today = new Date(now);
  return Array.from({ length: days + 1 }, (_, i) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1 + i).getTime());
}

/** @param {number} ms @returns {string} local date as YYYY-MM-DD */
function localDay(ms) {
  const date = new Date(ms);
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
