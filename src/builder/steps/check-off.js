// @ts-check
/**
 * Switching parts of a project off, in a copy that is thrown away: the routes of a feature module, or the scripts of its
 * pages, or its entries in the navigation. What the tests say then shows what they are worth.
 *
 * It is done from outside, with files that the builder puts into the copy. So it works for every project that has
 * feature modules, whatever version of the foundation it was given, and nothing in the project can ask whether it is on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../../core/fsx.js';
import { runCommand } from '../../core/proc.js';
import { safeJsonParse } from '../../core/util.js';
import { writeProjectFile } from '../generate.js';

const FOLDER = '.switched-on';
const START_MS = 30_000;

/** @param {string} file @returns {boolean} a feature module, which lib/features.js of the foundation loads */
export const isFeatureModule = (file) => /^src\/features\/[^/]+\.m?js$/.test(file);
/** Where a module of the copy names what was switched off. */
const NAMES = "(globalThis[Symbol.for('autoforge.switched-off')] ??= [])";

/**
 * Move a feature module out of the folder that is searched for them, with its neighbours at its side, so that its own
 * imports still work.
 * @param {string} dir the copy @param {string} file `src/features/02-orders.js`
 * @returns {string} how the file that takes its place imports the real one
 */
export function moveFeatureAside(dir, file) {
  const name = path.posix.basename(file);
  const folder = path.posix.dirname(file);
  for (const other of fs.readdirSync(resolveInside(dir, folder)).filter((one) => one !== name && isFeatureModule(`${folder}/${one}`))) {
    // It may be there already: more than one module can be switched off.
    if (!fs.existsSync(resolveInside(dir, `src/${FOLDER}/${other}`))) writeProjectFile(dir, `src/${FOLDER}/${other}`, `export * from ${JSON.stringify(`../features/${other}`)};\n`);
  }
  writeProjectFile(dir, `src/${FOLDER}/${name}`, fs.readFileSync(resolveInside(dir, file), 'utf8'));
  return `../${FOLDER}/${name}`;
}

/**
 * Lines of a module that exports the feature of another one, with every route that it registers answering 500. The
 * service logs it like an answer that a route gives on purpose, so a test only notices when it looks at the answer.
 * @param {string} real import of the real module @param {{ needsRoutes?: boolean }} [options] `needsRoutes`: refuse to
 *   start when the feature registers no route
 * @returns {string[]}
 */
export function featureWithoutRoutes(real, { needsRoutes = false } = {}) {
  return [
    `import { feature as switchedOn } from ${JSON.stringify(real)};`,
    "import { HttpError as SwitchedOff } from '../../lib/service.js';",
    `const REGISTERS = new Set(['get', 'post', 'put', 'patch', 'delete', 'admin']);
const withoutRoutes = async (service, env) => {
  let count = 0;
  const router = new Proxy(service.router, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== 'function' || !REGISTERS.has(name)) return value;
      return (...args) => {
        const at = args.findIndex((one) => typeof one === 'function');
        if (at !== -1) args[at] = () => { throw new SwitchedOff(500, 'This route is switched off for a check.'); };
        count++;
        return Reflect.apply(value, target, args);
      };
    },
  });
  await switchedOn.routes(Object.create(service, { router: { value: router, enumerable: true } }), env);
  if (${needsRoutes} && count === 0) throw new Error('feature.routes: switched off for a check');
};
export const feature = typeof switchedOn?.routes === 'function' ? { ...switchedOn, routes: withoutRoutes } : switchedOn;`,
  ];
}

/**
 * Every route of a feature module answers 200 with an empty object and does nothing else: to anybody, so a route of the
 * owner as well. The service starts, and everything else works. An answer that is no error is what makes a test look: with
 * an error every request would already fail before the test compares anything.
 * @param {string} dir the copy @param {string} file
 */
export function hollowRoutes(dir, file) {
  const real = moveFeatureAside(dir, file);
  writeProjectFile(dir, file, `export * from ${JSON.stringify(real)};
import { feature as switchedOn } from ${JSON.stringify(real)};
const REGISTERS = new Set(['get', 'post', 'put', 'patch', 'delete', 'admin']);
const nothing = () => ({});
const hollow = async (service, env) => {
  const router = new Proxy(service.router, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== 'function' || !REGISTERS.has(name)) return value;
      return (...args) => {
        ${NAMES}.push(name === 'admin' ? \`\${String(args[0]).toUpperCase()} \${args[1]}\` : \`\${name.toUpperCase()} \${args[0]}\`);
        // router.admin asks for the sign-in before it calls the route. As a part of the address that may be anything,
        // the word "admin" opens it; an address that is written out is still found first.
        const own = String(args[1]);
        if (name === 'admin' && own.startsWith('/api/admin/')) {
          return target[String(args[0]).toLowerCase()](own.replace('/api/admin/', '/api/:switchedOff/'), nothing);
        }
        // Without the options of the route: a limit is a part of what it does.
        return Reflect.apply(value, target, [...args.slice(0, name === 'admin' ? 2 : 1), nothing]);
      };
    },
  });
  await switchedOn.routes(Object.create(service, { router: { value: router, enumerable: true } }), env);
};
export const feature = typeof switchedOn?.routes === 'function' ? { ...switchedOn, routes: hollow } : switchedOn;
`);
}

/**
 * A feature module without what it shows on every page: its links in the navigation and its widgets.
 * @param {string} dir the copy @param {string} file
 */
export function withoutPages(dir, file) {
  const real = moveFeatureAside(dir, file);
  writeProjectFile(dir, file, `export * from ${JSON.stringify(real)};
import { feature as switchedOn } from ${JSON.stringify(real)};
const { pages = [], widgets = [], ...others } = switchedOn ?? {};
for (const one of [pages, widgets].flat()) ${NAMES}.push(String(one?.address ?? one));
export const feature = switchedOn && others;
`);
}

const DRIVER = 'lib/browser-testing.js';

/**
 * A page that meets an answer without fields may complain in its console. That is no sign that a test looks at what the
 * statement promises, so in the copy `page.errors` stays empty.
 * @param {string} dir the copy
 */
export function hushPages(dir) {
  const file = resolveInside(dir, DRIVER);
  if (!fs.existsSync(file)) return;
  const aside = '.switched-on-browser-testing.js';
  writeProjectFile(dir, `lib/${aside}`, fs.readFileSync(file, 'utf8'));
  writeProjectFile(dir, DRIVER, `export * from './${aside}';
import { openBrowser as open } from './${aside}';
export async function openBrowser(...args) {
  const browser = await open(...args);
  return { open: async (...where) => Object.create(await browser.open(...where), { errors: { get: () => [] } }) };
}
`);
}

const START = `
import { startTestService } from './lib/testing.js';
import { createApp } from './src/app.js';
const site = await startTestService(createApp);
await site.close();
process.stdout.write('\\n@@SWITCHED-OFF@@' + JSON.stringify(${NAMES}) + '\\n', () => process.exit(0));
`;

/**
 * Start the service in a copy.
 * @param {string} dir @param {AbortSignal} [signal]
 * @returns {Promise<string[] | null>} what is switched off in it, routes as `GET /api/orders/:id`; null when it does not start
 */
export async function switchedOffIn(dir, signal) {
  const res = await runCommand({
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', START], cwd: dir, timeoutMs: START_MS, signal,
  });
  const said = [...res.stdout.matchAll(/^@@SWITCHED-OFF@@(\[.*\])$/gm)].at(-1);
  return res.code === 0 && said ? safeJsonParse(said[1], null) : null;
}
