// @ts-check
/**
 * The map: what a project consists of, for the models that plan and write the next step. It is measured on the started
 * service by the describe file of the starter, and read from the modules that exist. Nothing of it is guessed: with a
 * wrong name in it, a model would write code against a table that is not there.
 */
import { exportSurface } from '../../agent/protocol.js';
import { runCommand } from '../../core/proc.js';
import { isPlainObject, safeJsonParse } from '../../core/util.js';
import { trimLog } from '../../llm/text.js';
import { isFoundationFile } from '../foundation.js';
import { readProjectFile } from '../generate.js';
import { listProjectFiles } from '../projects.js';

/**
 * @typedef {import('./index.js').KeptFeature} KeptFeature
 * @typedef {{ path: string, about: string, exports: string[] }} MapModule
 * @typedef {{ method: string, pattern: string, admin: boolean, takes?: string, answer: string }} MapRoute `takes`: missing in
 *   a project whose foundation is from before it was recorded
 * @typedef {{ address: string, title: string, owner: boolean, ids: string[], fields: string[], scripts: string[] }} MapPage
 * @typedef {object} ProjectMap
 * @property {MapModule[]} modules
 * @property {{ name: string, columns: string[] }[]} tables
 * @property {MapRoute[]} routes
 * @property {MapPage[]} pages
 * @property {string[]} others files in public/ that are no page
 * @property {string[]} tests of finished steps
 * @property {string} problem why there is nothing but modules; '' when the project could be described
 */

const DESCRIBE_MS = 20_000;
/** Routes that every project on the web starter has. Only the two that a page may ask are worth a line. */
const FOUNDATION_ROUTE = /^\/(?:healthz|api\/site|api\/admin\/(?:login|login-link|logout|password|me))$/;
const USEFUL_TO_PAGES = ['/api/site', '/api/admin/me'];

/**
 * @param {{ projectDir: string, stack: Pick<import('../stacks.js').Stack, 'describe'>, foundation?: Record<string, string>,
 *   signal?: AbortSignal, log: (level: 'warn', message: string) => void }} env
 * @param {{ kept: KeptFeature[], recordDir?: string | null }} known `recordDir`: what the last run of the tests recorded
 * @returns {Promise<ProjectMap>}
 */
export async function readMap(env, { kept, recordDir }) {
  const files = (await listProjectFiles(env.projectDir)).filter((file) => !isFoundationFile(env, file));
  const modules = files.filter((file) => /^src\/.+\.m?js$/.test(file)).map((file) => ({
    path: file, about: aboutFile(file, kept), exports: exportSurface(readProjectFile(env.projectDir, file) ?? '').map(shortExport),
  }));
  const others = files.filter((file) => /^public\//.test(file) && !/\.html$/.test(file));
  const tests = files.filter((file) => /^test\/.+\.test\.js$/.test(file));
  const found = await describe(env, recordDir);
  if (found.problem) env.log('warn', `The project could not be described, so the models see only its modules: ${found.problem}`);
  return { modules, others, tests, ...found };
}

/** @param {string} file @param {KeptFeature[]} kept @returns {string} */
export function aboutFile(file, kept) {
  const feature = kept.find(({ files }) => files.added.includes(file));
  return feature ? `${feature.title}. ${feature.description}`.replace(/\s+/g, ' ').slice(0, 160) : '';
}

/** `export const feature` → `feature`; the parameters of a function stay. @param {string} signature */
const shortExport = (signature) => signature.replace(/^export\s+(?:(?:const|let|var)\s+)?/, '').replace(/ = <function>$/, '()');

/**
 * @param {Parameters<typeof readMap>[0]} env @param {string | null | undefined} recordDir
 * @returns {Promise<Pick<ProjectMap, 'tables' | 'routes' | 'pages' | 'problem'>>}
 */
async function describe(env, recordDir) {
  const nothing = (/** @type {string} */ problem) => ({ tables: [], routes: [], pages: [], problem });
  if (!env.stack.describe) return nothing('its template has no file that describes a project');
  const res = await runCommand({
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', env.stack.describe, ...(recordDir ? [recordDir] : [])],
    cwd: env.projectDir, timeoutMs: DESCRIBE_MS, signal: env.signal, maxOutputBytes: 2_000_000,
  });
  if (res.timedOut) return nothing('it did not answer in time');
  if (res.code !== 0) return nothing(trimLog(res.stderr || res.output, 500));
  const said = safeJsonParse(res.stdout.trim().split('\n').at(-1) ?? '', /** @type {unknown} */ (null));
  if (!isPlainObject(said) || !Array.isArray(said.routes) || !Array.isArray(said.tables)) return nothing('its answer is not the JSON that was expected');
  return { tables: /** @type {any} */ (said.tables), routes: /** @type {any} */ (said.routes), pages: /** @type {any} */ (said.pages ?? []), problem: '' };
}

/**
 * The map as a model reads it. When it is too long, the ids of the pages go first, then their titles, then the list of
 * tests. Tables, routes with what they take and answer, and exports always stay, however long they are: without them the next step
 * is written against guesses.
 * @param {ProjectMap} map @param {number} maxChars @returns {string} '' when nothing exists yet
 */
export function mapText(map, maxChars) {
  let text = '';
  for (const without of [[], ['ids'], ['ids', 'titles'], ['ids', 'titles', 'tests']]) {
    text = render(map, new Set(without));
    if (text.length <= maxChars) break;
  }
  return text;
}

/** @param {ProjectMap} map @param {Set<string>} without */
function render(map, without) {
  const route = (/** @type {MapRoute} */ { method, pattern, admin, takes, answer }) => `${admin ? 'owner: ' : ''}${method} ${pattern}${takes ? ` takes ${takes}` : ''}${answer ? ` → ${answer}` : ''}`;
  const own = map.routes.filter(({ pattern }) => !FOUNDATION_ROUTE.test(pattern));
  const given = map.routes.filter(({ pattern }) => USEFUL_TO_PAGES.includes(pattern));
  const page = (/** @type {MapPage} */ { address, title, owner, ids, scripts }) => [
    address, without.has('titles') || !title ? '' : JSON.stringify(title), owner ? '(owner)' : '',
    ...scripts.filter((script) => !script.startsWith('/lib/')).map((script) => `script ${script}`),
    without.has('ids') || ids.length === 0 ? '' : `ids: ${ids.join(', ')}`,
  ].filter(Boolean).join(' ');
  const parts = [
    ['MODULES', map.modules.map(({ path, about, exports }) => `${path}:${about ? ` ${about}` : ''} exports: ${exports.join(' ; ') || 'nothing'}`)],
    ['TABLES (SQLite; exactly these columns)', map.tables.map(({ name, columns }) => `${name}(${columns.join(', ')})`)],
    ['ROUTES (with the names of the fields that they take and answer)', [...own.map(route), ...(given.length > 0 ? [`of the foundation: ${given.map(route).join(' ; ')}`] : [])]],
    ['PAGES', map.pages.map(page)],
    ['OTHER FILES OF THE PAGES', map.others.filter((file) => !map.pages.some(({ scripts }) => scripts.includes(file.replace(/^public/, ''))))],
    ['TESTS (finished, never changed)', without.has('tests') || map.tests.length === 0 ? [] : [map.tests.join(', ')]],
  ];
  return parts.filter(([, lines]) => lines.length > 0).map(([title, lines]) => `${title}\n${/** @type {string[]} */ (lines).join('\n')}`).join('\n');
}
