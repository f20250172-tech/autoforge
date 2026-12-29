// @ts-check
/**
 * The sources of the bot as a person sees them: what each one does, who made it, whether it can be asked now and what
 * it has brought so far. And how a person ends a rest that sources.js has given.
 */
import { ConflictError, NotFoundError } from '../../core/errors.js';
import { getSetting } from '../../core/settings.js';
import { dayOf, listSources } from './sources.js';

/**
 * @typedef {import('../../types.js').ResearchRole} ResearchRole
 * @typedef {import('../../types.js').Services} Services
 *
 * @typedef {object} SourceState
 * @property {string} id "builtin.web" or "cap.<capability>.<tool>"
 * @property {string} title
 * @property {ResearchRole} role
 * @property {string} does its role in plain words
 * @property {string[]} hosts the only ones it can ask; empty: any
 * @property {'built' | 'added' | 'own'} from `built`: AutoForge wrote it; `added`: a person installed it; `own`: a
 *   part of AutoForge
 * @property {'ready' | 'resting'} state
 * @property {number | null} restUntil
 * @property {string} why it rests; '' when it does not
 * @property {boolean} canWake whether a person can end the rest: a limit per day stays a limit
 * @property {number} callsToday
 * @property {number | null} perDay the most requests on one day (UTC); null: no limit
 * @property {number} calls all of them
 * @property {number} results
 * @property {number} claims checked statements in reports that rest on it
 * @property {number | null} lastOkAt
 * @property {string} lastError '' when the last request went well
 *
 * @typedef {{ day: string | null, calls_today: number, rest_until: number | null, failures: number,
 *   last_error: string | null, last_ok_at: number | null, calls: number, results: number, claims: number }} Row
 */

/** @type {Record<ResearchRole, string>} */
const DOES = {
  'research.search': 'searches for pages', 'research.read': 'reads pages',
  'research.check': 'checks papers and addresses', 'research.date': 'finds the date of a page',
};
const DAY_MS = 86_400_000;
/** @type {Row} */
const NEVER_ASKED = {
  day: null, calls_today: 0, rest_until: null, failures: 0, last_error: null, last_ok_at: null, calls: 0, results: 0,
  claims: 0,
};

/**
 * @param {Services} services
 * @returns {{ webEnabled: boolean, sources: SourceState[] }} without the web only the research base is asked
 */
export function sourceStates(services) {
  const now = services.clock.now();
  const rows = new Map(services.db.all('SELECT * FROM research_sources').map((row) => [row.tool, row]));
  return {
    webEnabled: Boolean(getSetting(services.settings, 'research').webEnabled),
    sources: listSources(services).map(({ id, title, role, hosts, limits, built }) => {
      const row = /** @type {Row} */ (rows.get(id) ?? NEVER_ASKED);
      const callsToday = row.day === dayOf(now) ? row.calls_today : 0;
      return {
        id, title, role, does: DOES[role], hosts, from: built ? 'built' : id.startsWith('cap.') ? 'added' : 'own',
        ...restOf(row, { callsToday, perDay: limits.perDay, now }), callsToday, perDay: limits.perDay,
        calls: row.calls, results: row.results, claims: row.claims, lastOkAt: row.last_ok_at,
        lastError: row.last_error ?? '',
      };
    }),
  };
}

/**
 * @param {Row} row
 * @param {{ callsToday: number, perDay: number | null, now: number }} day
 * @returns {Pick<SourceState, 'state' | 'restUntil' | 'why' | 'canWake'>}
 */
function restOf({ rest_until: rest, failures }, { callsToday, perDay, now }) {
  const isUsedUp = perDay !== null && callsToday >= perDay;
  const midnight = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
  if (isUsedUp && midnight > (rest ?? 0)) {
    const why = `It may be asked only ${perDay} times a day.`;
    return { state: 'resting', restUntil: midnight, why, canWake: false };
  }
  if (rest === null || rest <= now) return { state: 'ready', restUntil: null, why: '', canWake: false };
  const why = failures > 0 ? `It failed ${failures} times in a row.` : 'It got too many requests.';
  return { state: 'resting', restUntil: rest, why, canWake: !isUsedUp };
}

/**
 * Ends the rest of a source, for a person who knows that it works again.
 * @param {Services} services
 * @param {string} id
 * @returns {SourceState} as it is now; one that does not rest stays as it is
 */
export function wakeSource(services, id) {
  const find = () => sourceStates(services).sources.find((source) => source.id === id);
  const source = find();
  if (!source) throw new NotFoundError(`source "${id.slice(0, 80)}"`);
  if (source.state === 'ready') return source;
  if (!source.canWake) {
    throw new ConflictError(`${source.title} may be asked only ${source.perDay} times a day, and today's requests are `
      + 'used up. It goes on by itself on the next day (UTC).', { restUntil: source.restUntil });
  }
  // The count of failures starts again as well: otherwise the next one alone would send it back to rest.
  services.db.run('UPDATE research_sources SET rest_until = NULL, failures = 0 WHERE tool = ?', [id]);
  return /** @type {SourceState} */ (find());
}
