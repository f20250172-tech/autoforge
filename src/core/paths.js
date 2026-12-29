// @ts-check
/**
 * Where AutoForge keeps things on disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, errorMessage } from './errors.js';

/** @typedef {import('../types.js').Paths} Paths */

/** Access for the owner only. */
export const PRIVATE_DIR = 0o700;
export const PRIVATE_FILE = 0o600;

/**
 * Compute every path AutoForge uses. Pure: nothing is created (see `ensureDirs`).
 *
 * Precedence for the data directory: `home` option, `FORGE_HOME`, `<root>/data`. For built projects:
 * `FORGE_PROJECTS`; `<home>/projects` when a data directory was chosen, so that everything of that installation is in
 * one place and nothing is written next to AutoForge's code; `<root>/projects`. Relative values are resolved against
 * the current working directory and blank ones count as unset (a blank variable in a service file must not mean "the
 * current directory").
 * @param {{ root?: string, home?: string, env?: Record<string, string | undefined> }} [options]
 * @returns {Paths} all absolute
 */
export function resolvePaths(options = {}) {
  const env = options.env ?? process.env;
  const root = path.resolve(nonBlank(options.root) ?? defaultRoot());
  const chosenHome = nonBlank(options.home) ?? nonBlank(env.FORGE_HOME);
  const home = path.resolve(chosenHome ?? path.join(root, 'data'));
  const projectsDir = path.resolve(nonBlank(env.FORGE_PROJECTS) ?? path.join(chosenHome ? home : root, 'projects'));
  return {
    root,
    home,
    dbFile: path.join(home, 'forge.db'),
    logsDir: path.join(home, 'logs'),
    cacheDir: path.join(home, 'cache'),
    tmpDir: path.join(home, 'tmp'),
    secretKeyFile: path.join(home, 'secret.key'),
    lockFile: path.join(home, 'forge.lock'),
    projectsDir,
    capabilitiesDir: path.join(home, 'capabilities'),
    builtinCapabilitiesDir: path.join(root, 'capabilities'),
    blueprintsDir: path.join(root, 'blueprints'),
    builtinWorkflowsDir: path.join(root, 'workflows'),
    uiDir: path.join(root, 'ui'),
  };
}

/**
 * Create the writable directories (data, logs, cache, tmp, projects, installed capabilities). Safe to repeat. The data
 * directory holds keys and everything that was ever asked and answered, so other accounts get no access to it.
 * @param {Paths} paths
 * @returns {void}
 */
export function ensureDirs(paths) {
  const { home, logsDir, cacheDir, tmpDir, projectsDir, capabilitiesDir } = paths;
  for (const dir of [home, logsDir, cacheDir, tmpDir, projectsDir, capabilitiesDir]) {
    try {
      fs.mkdirSync(dir, { recursive: true, ...(dir === projectsDir ? {} : { mode: PRIVATE_DIR }) });
    } catch (err) {
      const variable = dir === projectsDir ? 'FORGE_PROJECTS' : 'FORGE_HOME';
      throw new ConfigError(
        `Cannot create the directory ${dir}: ${errorMessage(err)}. ` +
          `Make it writable or point ${variable} at another location.`,
        { dir, reason: /** @type {NodeJS.ErrnoException} */ (err).code },
      );
    }
  }
  // Installations of earlier versions could be read by every account of the computer.
  for (const dir of [logsDir, cacheDir, tmpDir, capabilitiesDir]) makePrivate(dir, PRIVATE_DIR);
  if (isOwnFolder(home)) makePrivate(home, PRIVATE_DIR);
}

/**
 * Take away the access of other accounts. Without effect on Windows, whose files have no such modes, and on file
 * systems that do not support them.
 * @param {string} target @param {number} mode PRIVATE_DIR or PRIVATE_FILE
 */
export function makePrivate(target, mode) {
  if (process.platform === 'win32') return;
  try {
    const current = fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0;
    const isSharedByDesign = (current & 0o1000) !== 0; // such as /tmp
    if ((current & 0o077) !== 0 && !isSharedByDesign) fs.chmodSync(target, mode);
  } catch {
    // It belongs to another account, or the file system refuses: AutoForge works as before.
  }
}

/** What AutoForge puts into its data directory. */
const OWN_FILES = /^(?:forge\.db|forge\.lock|secret\.key|dashboard\.token|\.)/;
const OWN_FOLDERS = ['logs', 'cache', 'tmp', 'projects', 'capabilities', 'capability-data', 'work', 'measurements'];

/**
 * Whether the folder is used by AutoForge alone. Somebody may have pointed FORGE_HOME at a folder that other accounts
 * need, such as /opt; that one stays as it is, and only the files and folders of AutoForge in it are protected.
 * @param {string} dir
 */
function isOwnFolder(dir) {
  return fs.readdirSync(dir).every((name) => OWN_FILES.test(name) || OWN_FOLDERS.includes(name));
}

/** @returns {string} the install directory: this file is `<root>/src/core/paths.js` */
function defaultRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** @param {string | undefined} value @returns {string | undefined} */
function nonBlank(value) {
  return value === undefined || value.trim() === '' ? undefined : value;
}
