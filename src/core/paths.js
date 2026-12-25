// @ts-check
/**
 * Where AutoForge keeps things on disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, errorMessage } from './errors.js';

/** @typedef {import('../types.js').Paths} Paths */

/**
 * Compute every path AutoForge uses. Pure: nothing is created (see `ensureDirs`).
 *
 * Precedence for the data directory: `home` option, `FORGE_HOME`, `<root>/data`. For built projects:
 * `FORGE_PROJECTS`, `<root>/projects`. Relative values are resolved against the current working directory and
 * blank ones count as unset (a blank variable in a service file must not mean "the current directory").
 * @param {{ root?: string, home?: string, env?: Record<string, string | undefined> }} [options]
 * @returns {Paths} all absolute
 */
export function resolvePaths(options = {}) {
  const env = options.env ?? process.env;
  const root = path.resolve(nonBlank(options.root) ?? defaultRoot());
  const home = path.resolve(nonBlank(options.home) ?? nonBlank(env.FORGE_HOME) ?? path.join(root, 'data'));
  const projectsDir = path.resolve(nonBlank(env.FORGE_PROJECTS) ?? path.join(root, 'projects'));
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
 * Create the writable directories (data, logs, cache, tmp, projects, installed capabilities). Safe to repeat.
 * @param {Paths} paths
 * @returns {void}
 */
export function ensureDirs(paths) {
  const { home, logsDir, cacheDir, tmpDir, projectsDir, capabilitiesDir } = paths;
  for (const dir of [home, logsDir, cacheDir, tmpDir, projectsDir, capabilitiesDir]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      const variable = dir === projectsDir ? 'FORGE_PROJECTS' : 'FORGE_HOME';
      throw new ConfigError(
        `Cannot create the directory ${dir}: ${errorMessage(err)}. ` +
          `Make it writable or point ${variable} at another location.`,
        { dir, reason: /** @type {NodeJS.ErrnoException} */ (err).code },
      );
    }
  }
}

/** @returns {string} the install directory: this file is `<root>/src/core/paths.js` */
function defaultRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** @param {string | undefined} value @returns {string | undefined} */
function nonBlank(value) {
  return value === undefined || value.trim() === '' ? undefined : value;
}
