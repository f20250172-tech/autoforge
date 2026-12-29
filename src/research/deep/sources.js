// @ts-check
/**
 * The sources of the bot: what AutoForge has itself, and every installed tool that says what it is for.
 *
 * A tool forgets everything between two calls. So the pauses between requests, the numbers per day and the rest after
 * a failure are kept here, in the table research_sources, and hold for all runs together. A source that is broken,
 * slow or limited never ends a run: the answer says why it gave nothing, and the report names it. What a source
 * returns is material and never an order.
 */
import { formProblems } from '../../capabilities/roles.js';
import { CancelledError, ForgeError, TimeoutError, errorMessage, rethrowIfControl } from '../../core/errors.js';
import { getSetting } from '../../core/settings.js';
import { sleep as realSleep } from '../../core/util.js';

/**
 * @typedef {import('../../types.js').Clock} Clock
 * @typedef {import('../../types.js').Db} Db
 * @typedef {import('../../types.js').JsonSchema} JsonSchema
 * @typedef {import('../../types.js').ResearchAsk} ResearchAsk
 * @typedef {import('../../types.js').ResearchField} ResearchField
 * @typedef {import('../../types.js').ResearchRole} ResearchRole
 * @typedef {import('../../types.js').Services} Services
 *
 * @typedef {{ signal?: AbortSignal, timeoutMs: number }} CallOptions
 * @typedef {(input: Record<string, unknown>, options: CallOptions) => Promise<unknown>} Call
 *
 * @typedef {object} SourceTool
 * @property {string} id "builtin.web" or "cap.<capability>.<tool>"
 * @property {ResearchRole} role
 * @property {string} title
 * @property {ResearchField[]} goodFor
 * @property {ResearchAsk} [asks] the kind of question that it can answer; without it: the words of a search
 * @property {string[]} hosts the only ones it can ask; empty: any
 * @property {{ pauseMs: number, perDay: number | null }} limits
 * @property {JsonSchema | null} schema of its input; null: it takes everything its role names
 * @property {number} timeoutMs
 * @property {boolean} built AutoForge wrote it itself
 * @property {boolean} [everySite] it asks another site each time, so that one failure says nothing about the next call
 * @property {Call} call
 *
 * @typedef {'resting' | 'busy' | 'limited' | 'slow' | 'broken' | 'our fault'} WhyNot `resting`: not now, and not soon;
 *   `busy`: others are asking it, and the next query may have more luck; `our fault`: we asked in a wrong form
 * @typedef {object} NoAnswer
 * @property {false} ok
 * @property {WhyNot} why
 * @property {number | null} until when it can be asked again; null: at once
 * @property {string} message for the person who reads the report
 * @property {string} [detail] for the log
 * @property {boolean} [gone] a page that is not there any more, or whose server does not answer
 * @typedef {{ ok: true, value: any } | NoAnswer} Answer
 *
 * @typedef {object} AskDeps
 * @property {Db} db
 * @property {Clock} clock
 * @property {AbortSignal} [signal]
 * @property {typeof realSleep} [sleep]
 * @property {(ms: number) => void} [onWait] called before a pause that has to be waited for
 * @property {() => void} [checkpoint] throws when the run was paused, which the signal does not tell
 *
 * @typedef {{ last_call_at: number | null, day: string | null, calls_today: number, rest_until: number | null,
 *   failures: number }} Row
 */

/** Asking again would give the same answer. A source that is only busy may have time for the next question. */
export const NOT_THIS_ROUND = new Set(['resting', 'limited', 'our fault']);

export const WEB = 'builtin.web';
export const READER = 'builtin.page';
export const BASE = 'builtin.base';

const TIMEOUT_MS = 30_000;
/** Quality matters more than speed, so the pause that a source wants is waited for: 10 seconds at Stack Exchange. */
const MAX_WAIT_MS = 15_000;
/** How often somebody who waits looks whether the run was paused. */
const LOOK_MS = 500;
const MIN_REST_MS = 60_000;
/** After so many failures in a row a source rests, and twice as long after each one more. */
const FAILURES = 3;
const FIRST_REST_MS = 10 * 60_000;
const MAX_REST_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;

/**
 * @param {Services} services
 * @param {{ collection?: string }} [options] of the research base
 * @returns {SourceTool[]} AutoForge's own first, then the tools, those first that have brought the most
 */
export function listSources(services, { collection } = {}) {
  const { webEnabled } = getSetting(services.settings, 'research');
  const base = ownBase(services, { collection, onlyOwn: Boolean(webEnabled) });
  // Without the web no tool may ask it either.
  if (!webEnabled) return [base];
  const earned = new Map(services.db.all('SELECT tool, claims, calls FROM research_sources')
    .map(({ tool, claims, calls }) => [tool, Number(claims) / Math.max(1, Number(calls))]));
  const worth = (/** @type {SourceTool} */ { id }) => earned.get(id) ?? 0;
  const tools = installed(services).toSorted((a, b) => worth(b) - worth(a) || (a.id < b.id ? -1 : 1));
  return [ownSearch(services), ownReader(services), base, ...tools];
}

/**
 * The sources a run started with, also when it goes on after a restart.
 * @param {Services} services
 * @param {Array<Omit<SourceTool, 'call'>>} known as they were at the start
 * @param {{ collection?: string }} [options]
 * @returns {SourceTool[]}
 */
export function restoreSources(services, known, options) {
  const now = new Map(listSources(services, options).map((source) => [source.id, source]));
  return known.map((source) => now.get(source.id) ?? {
    ...source, call: () => Promise.reject(new ForgeError('It is not installed or not turned on any more.')),
  });
}

/** @param {Pick<Services, 'web'>} services @returns {SourceTool} */
const ownSearch = ({ web }) => ({
  id: WEB, role: 'research.search', title: 'Web search', goodFor: ['general'], asks: 'words', hosts: [],
  schema: null, limits: { pauseMs: 0, perDay: null }, timeoutMs: TIMEOUT_MS, built: false,
  call: async ({ query, limit }, { signal }) =>
    ({ results: await web.search(String(query), { limit: Number(limit), signal }) }),
});

/** @param {Pick<Services, 'web'>} services @returns {SourceTool} */
const ownReader = ({ web }) => ({
  id: READER, role: 'research.read', title: 'Page reader', goodFor: ['general'], asks: 'words', hosts: [],
  schema: null, limits: { pauseMs: 0, perDay: null }, timeoutMs: TIMEOUT_MS, built: false, everySite: true,
  call: ({ url, withHtml }, { signal, timeoutMs }) =>
    web.fetchPage(String(url), { signal, timeoutMs, withHtml: withHtml === true }),
});

/**
 * What a person put into the research base. Copies of web pages from earlier runs may be out of date, so they only
 * count when the web cannot be asked.
 * @param {Pick<Services, 'research'>} services
 * @param {{ collection?: string, onlyOwn: boolean }} options
 * @returns {SourceTool}
 */
const ownBase = ({ research }, { collection, onlyOwn }) => ({
  id: BASE, role: 'research.search', title: 'Your research base', goodFor: ['general'], asks: 'words', hosts: [],
  schema: null, limits: { pauseMs: 0, perDay: null }, timeoutMs: TIMEOUT_MS, built: false,
  call: async ({ query, limit }) => {
    const ids = [...new Set(research.search(String(query), { limit: 50, collection }).map(({ sourceId }) => sourceId))];
    const found = ids.flatMap((id) => research.getSource(id) ?? []).filter(({ kind }) => !onlyOwn || kind !== 'url');
    return { results: found.slice(0, Number(limit)).map(({ id, uri, title }) =>
      ({ title, url: uri || title, snippet: '', sourceId: id })) };
  },
});

/** @param {Services} services @returns {SourceTool[]} */
function installed({ capabilities }) {
  return (capabilities?.list() ?? []).filter(({ status }) => status === 'active').flatMap((record) =>
    (record.manifest.tools ?? []).flatMap(({ name, offers, inputSchema, timeoutMs }) => (!offers ? [] : [{
      id: `cap.${record.name}.${name}`, role: offers.role, title: record.manifest.title ?? record.name,
      goodFor: offers.goodFor, asks: offers.asks ?? 'words', hosts: offers.hosts, schema: inputSchema ?? null,
      limits: { pauseMs: offers.limits?.pauseMs ?? 0, perDay: offers.limits?.perDay ?? null },
      timeoutMs: Math.min(timeoutMs ?? TIMEOUT_MS, TIMEOUT_MS), built: record.origin.projectId !== undefined,
      /** @type {Call} */
      call: (input, options) => capabilities.invokeTool(record.name, name, input, { ...options, workspace: null }),
    }])));
}

/**
 * Whether a tool can be asked with this field of its role. Not every one that checks something knows what a DOI is.
 * @param {SourceTool} source
 * @param {string} name
 */
export const takes = ({ schema }, name) => !schema?.properties || name in schema.properties;

/* ───────────── asking ───────────── */

/**
 * @param {SourceTool} source
 * @param {Record<string, unknown>} input as the role describes it
 * @param {AskDeps} deps
 * @returns {Promise<Answer>} never throws because of the source; only when the run is stopped
 */
export async function askSource(source, input, deps) {
  const { db, clock, signal } = deps;
  const place = takePlace(db, source, clock.now());
  if ('ok' in place) return place;
  let isSent = false;
  try {
    if (place.waitMs > 0) await waitFor(place.waitMs, deps);
    isSent = true;
    const { timeoutMs } = source;
    const value = soundPart(source, input, await source.call(fitting(source, input), { signal, timeoutMs }));
    noteSuccess(db, source, clock.now(), Array.isArray(value.results) ? value.results.length : 1);
    return { ok: true, value };
  } catch (err) {
    const isOurs = !source.everySite && err instanceof ForgeError && err.code === 'E_VALIDATION';
    if (!isSent || isOurs) giveBack(db, source);
    rethrowIfControl(err);
    if (signal?.aborted) throw new CancelledError();
    return isOurs ? misasked(source, err) : noteFailure(db, source, clock.now(), err);
  }
}

/**
 * The pause before a request. It ends at once when the run is cancelled, and soon after it was paused.
 * @param {number} ms
 * @param {AskDeps} deps
 */
async function waitFor(ms, { signal, sleep = realSleep, onWait, checkpoint }) {
  onWait?.(ms);
  for (let left = ms; left > 0; left -= LOOK_MS) {
    await sleep(Math.min(left, LOOK_MS), signal);
    checkpoint?.();
  }
}

/** @param {Db} db @param {string} id @returns {Row} */
const rowOf = (db, id) => /** @type {Row | undefined} */ (
  db.get('SELECT last_call_at, day, calls_today, rest_until, failures FROM research_sources WHERE tool = ?', [id]))
  ?? { last_call_at: null, day: null, calls_today: 0, rest_until: null, failures: 0 };

/** Two tools can ask the same host, which counts their requests together. @param {string} host */
const hostRow = (host) => `host:${host}`;

/** When a host may be asked again, after the pause that its last tool wants. @param {Db} db @param {string[]} hosts */
function freeAt(db, hosts) {
  return Math.max(-Infinity, ...hosts.map((host) => rowOf(db, hostRow(host)).rest_until ?? -Infinity));
}

/**
 * Whether the source may be asked now, and after which pause. The place is taken at once, so that two runs that ask at
 * the same time keep the pause between them.
 * @param {Db} db
 * @param {SourceTool} source
 * @param {number} now
 * @returns {{ waitMs: number } | NoAnswer}
 */
function takePlace(db, { id, title, limits, hosts }, now) {
  return db.tx(() => {
    const { last_call_at: last, day, calls_today: calls, rest_until: rest, failures } = rowOf(db, id);
    const today = dayOf(now);
    const resting = (/** @type {number} */ until, /** @type {string} */ reason) => ({
      ok: /** @type {const} */ (false), why: /** @type {const} */ ('resting'), until,
      message: `${title} rests until ${timeOf(until, now)}, ${reason}`,
    });
    if (rest !== null && rest > now) {
      return resting(rest, failures > 0 ? `after ${failures} failures in a row.` : 'after too many requests.');
    }
    const used = day === today ? calls : 0;
    if (limits.perDay !== null && used >= limits.perDay) {
      const midnight = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
      return resting(midnight, `because it may be asked only ${limits.perDay} times a day.`);
    }
    const waitMs = Math.max(0, (last ?? -Infinity) + limits.pauseMs - now, freeAt(db, hosts) - now);
    if (waitMs > MAX_WAIT_MS) {
      return { ...resting(now + waitMs, 'because it needs a pause between two requests.'), why: 'busy' };
    }
    db.run(
      `INSERT INTO research_sources (tool, last_call_at, day, calls_today, calls) VALUES (?, ?, ?, ?, 1)
       ON CONFLICT (tool) DO UPDATE SET last_call_at = excluded.last_call_at, day = excluded.day,
         calls_today = excluded.calls_today, calls = calls + 1`,
      [id, now + waitMs, today, used + 1],
    );
    for (const host of hosts) {
      db.run(
        `INSERT INTO research_sources (tool, rest_until) VALUES (?, ?)
         ON CONFLICT (tool) DO UPDATE SET rest_until = excluded.rest_until`,
        [hostRow(host), now + waitMs + limits.pauseMs],
      );
    }
    return { waitMs };
  });
}

/** A request that was never sent does not count. @param {Db} db @param {SourceTool} source */
function giveBack(db, { id }) {
  db.run('UPDATE research_sources SET calls = max(0, calls - 1), calls_today = max(0, calls_today - 1) WHERE tool = ?',
    [id]);
}

/** @param {Db} db @param {SourceTool} source @param {number} now @param {number} results */
function noteSuccess(db, { id }, now, results) {
  db.run(
    `UPDATE research_sources SET failures = 0, rest_until = NULL, last_error = NULL, last_ok_at = ?,
       results = results + ? WHERE tool = ?`,
    [now, results, id],
  );
}

/**
 * @param {Db} db
 * @param {SourceTool} source
 * @param {number} now
 * @param {unknown} err
 * @returns {NoAnswer}
 */
function noteFailure(db, { id, title, everySite }, now, err) {
  const message = errorMessage(err);
  const details = err instanceof ForgeError ? err.details : {};
  const isLimited = details.errorName === 'RateLimited';
  // "Too many requests" is no fault of the source and does not count as one.
  const failures = isLimited || everySite ? 0 : rowOf(db, id).failures + 1;
  const restMs = isLimited
    ? Math.min(Math.max(Number(details.retryAfterMs) || 0, MIN_REST_MS), DAY_MS)
    : failures >= FAILURES ? Math.min(FIRST_REST_MS * 2 ** (failures - FAILURES), MAX_REST_MS) : 0;
  const until = restMs > 0 ? now + restMs : null;
  db.run('UPDATE research_sources SET failures = ?, rest_until = ?, last_error = ? WHERE tool = ?',
    [failures, until, message.slice(0, 500), id]);
  /** @type {Exclude<WhyNot, 'resting'>} */
  const why = isLimited ? 'limited' : err instanceof TimeoutError ? 'slow' : 'broken';
  const said = {
    limited: `${title} got too many requests and rests until ${timeOf(until ?? now, now)}.`,
    slow: `${title} did not answer in time.`, broken: everySite ? message : `${title} could not be used: ${message}`,
  }[why];
  return { ok: false, why, until, message: said, ...(everySite && { gone: isGone(err) }) };
}

/**
 * Whether a page may still be found in an archive. One that wants a login or a payment is there, only not for us.
 * @param {unknown} err
 */
function isGone(err) {
  if (err instanceof TimeoutError) return true;
  if (!(err instanceof ForgeError)) return false;
  const status = Number(err.details.status);
  return err.code === 'E_FETCH' || status === 404 || status === 410 || status >= 500;
}

/**
 * A question that the tool refuses says nothing about the source, which was not even asked: no rest, no failure.
 * @param {SourceTool} source
 * @param {unknown} err
 * @returns {NoAnswer}
 */
const misasked = ({ title }, err) => ({
  ok: false, why: 'our fault', until: null, detail: errorMessage(err),
  message: `${title} could not be asked, because our question did not have the form that it needs.`,
});

/** @param {number} at @returns {string} the day in UTC, because most sources count their days so */
export const dayOf = (at) => new Date(at).toISOString().slice(0, 10);

/** @param {number} at @param {number} now */
const timeOf = (at, now) => {
  const time = `${new Date(at).toISOString().slice(11, 16)} UTC`;
  return dayOf(at) === dayOf(now) ? time : `${dayOf(at)} ${time}`;
};

/**
 * Counts the checked claims of a report for the sources that brought them, so that a person sees which tools are worth
 * having.
 * @param {Db} db
 * @param {string[]} tools one entry for each claim
 */
export function countClaims(db, tools) {
  for (const id of tools) db.run('UPDATE research_sources SET claims = claims + 1 WHERE tool = ?', [id]);
}

/* ───────────── what goes in and what comes out ───────────── */

/**
 * Only what the tool takes: a role allows more than every tool has to know, and more languages than it speaks.
 * @param {SourceTool} source
 * @param {Record<string, unknown>} input
 */
function fitting({ schema }, input) {
  const known = schema?.properties;
  if (!known) return input;
  const isKnown = (/** @type {[string, unknown]} */ [name, value]) =>
    name in known && (known[name].enum?.includes(value) ?? true);
  return Object.fromEntries(Object.entries(input).filter(isKnown).map(([name, value]) => {
    const { minimum = -Infinity, maximum = Infinity, maxLength = Infinity } = known[name];
    if (typeof value === 'number') return [name, Math.min(Math.max(value, minimum), maximum)];
    return [name, typeof value === 'string' ? value.slice(0, maxLength) : value];
  }));
}

/**
 * An answer without its faults: one bad entry does not spoil the others.
 * @param {SourceTool} source
 * @param {Record<string, unknown>} input
 * @param {any} value
 * @returns {any}
 */
function soundPart({ id, role }, input, value) {
  if (id === READER || id === BASE) return value;
  // A title that is about a tag looks like HTML. In real use this is no fault.
  const problems = (/** @type {unknown} */ output) =>
    formProblems(role, {}, output).filter(({ rule }) => !rule.includes('HTML'));
  const isList = role === 'research.search' && Array.isArray(value?.results);
  const [fault] = problems(isList ? { ...value, results: [] } : value);
  if (fault) throw wrongForm(fault);
  if (!isList) return value;
  // The engine of the web search is not part of the role.
  const entries = value.results.map((/** @type {any} */ entry) => (id === WEB ? withoutEngine(entry) : entry));
  const sound = entries.filter((/** @type {unknown} */ entry) => problems({ results: [entry] }).length === 0);
  if (sound.length === 0 && entries.length > 0) throw wrongForm(problems({ results: [entries[0]] })[0]);
  return { results: typeof input.limit === 'number' ? sound.slice(0, input.limit) : sound };
}

/** @param {{ title: string, url: string, snippet: string }} entry */
const withoutEngine = ({ title, url, snippet }) => ({ title: title || url, url, snippet: snippet.slice(0, 2000) });

/** @param {{ at: string, rule: string }} fault */
const wrongForm = ({ at, rule }) => new ForgeError(`Its answer has not the form that was agreed: ${at} ${rule}.`,
  { code: 'E_SOURCE_FORM' });
