// @ts-check
/**
 * Switching parts of a project off, in a copy that is thrown away: the routes of one feature module, or the whole
 * service. What the tests say then shows what they are worth.
 *
 * It is done from outside, with files that the builder puts into the copy. So it works for every project that has
 * feature modules, whatever version of the foundation it was given, and nothing in the project can ask whether it is on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../../core/fsx.js';
import { runCommand } from '../../core/proc.js';
import { writeProjectFile } from '../generate.js';

const FOLDER = '.switched-on';
const START_MS = 30_000;

/** @param {string} file @returns {boolean} a feature module, which lib/features.js of the foundation loads */
export const isFeatureModule = (file) => /^src\/features\/[^/]+\.m?js$/.test(file);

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
    writeProjectFile(dir, `src/${FOLDER}/${other}`, `export * from ${JSON.stringify(`../features/${other}`)};\n`);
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

/** Every route of a feature module answers 500; everything else works. @param {string} dir the copy @param {string} file */
export function switchOffRoutes(dir, file) {
  const real = moveFeatureAside(dir, file);
  writeProjectFile(dir, file, [`export * from ${JSON.stringify(real)};`, ...featureWithoutRoutes(real), ''].join('\n'));
}

/** The whole service answers 500, whatever it is asked, pages included. @param {string} dir the copy */
export function switchOffService(dir) {
  writeProjectFile(dir, 'src/app.js', `import http from 'node:http';
export async function createApp() {
  return http.createServer((req, res) => {
    req.resume();
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"error":"The service is switched off for a check."}');
  });
}
`);
}

const START = `
import { startTestService } from './lib/testing.js';
import { createApp } from './src/app.js';
const site = await startTestService(createApp);
await site.close();
process.exit(0);
`;

/** Whether the service in a copy starts. @param {string} dir @param {AbortSignal} [signal] @returns {Promise<boolean>} */
export async function serviceStarts(dir, signal) {
  const res = await runCommand({
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', START], cwd: dir, timeoutMs: START_MS, signal,
  });
  return res.code === 0;
}
