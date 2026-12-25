// @ts-check
/**
 * Blueprint library: the verified project templates the builder can instantiate, and the keyword matcher that
 * decides whether a request is worth building from one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConflictError, ValidationError, errorMessage } from '../core/errors.js';
import { resolveInside } from '../core/fsx.js';
import { BLUEPRINT_FILE, validateBlueprintManifest } from './manifest.js';

/** @typedef {import('../types.js').BlueprintLibrary} BlueprintLibrary */
/** @typedef {import('../types.js').BlueprintManifest} BlueprintManifest */
/** @typedef {import('../types.js').BlueprintRecord} BlueprintRecord */
/** @typedef {import('../types.js').Logger} Logger */

const MIN_MATCHES = 2;
const MIN_SCORE = 0.15;
/** A phrase is stronger evidence than a word, but a long one must not decide alone. */
const MAX_KEYWORD_WEIGHT = 3;
/**
 * Matched weight that counts as certain. Without this ceiling, a blueprint would match worse the more synonyms it
 * lists. Two single words (2/14) stay below MIN_SCORE when the list is long; a word plus a phrase (3/14) pass.
 */
const FULL_SCORE_WEIGHT = 14;
/** Whether a lesson with this id exists here is not checked: a blueprint may come from another installation. */
const LESSON_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Lets `loadBuiltinBlueprints` report through the library's logger. @type {WeakMap<BlueprintLibrary, Logger>} */
const loggers = new WeakMap();

/**
 * @param {{ logger: Logger }} options
 * @returns {BlueprintLibrary}
 */
export function createBlueprintLibrary({ logger }) {
  /** @type {Map<string, BlueprintRecord>} */
  const records = new Map();

  /** @type {BlueprintLibrary} */
  const library = {
    /**
     * Registering a name again from the same source replaces it; a different source is refused with ConflictError,
     * so that a capability cannot silently take the place of a built-in blueprint.
     */
    register(dir, source) {
      const root = path.resolve(dir);
      const manifest = readBlueprint(root);
      const existing = records.get(manifest.name);
      if (existing && existing.source !== source) {
        throw new ConflictError(
          `A blueprint named "${manifest.name}" is already registered by ${existing.source}. Rename one of them.`,
          { name: manifest.name, source, existingSource: existing.source },
        );
      }
      const record = { manifest, dir: root, source };
      records.set(manifest.name, record);
      logger.debug(`Blueprint ${manifest.name} ${manifest.version} registered`, { source });
      return record;
    },
    unregister(name) {
      records.delete(name);
    },
    list() {
      return [...records.values()].sort((a, b) => (a.manifest.name < b.manifest.name ? -1 : 1));
    },
    get(name) {
      return records.get(name);
    },
    match(request) {
      const text = ` ${normalize(request)} `;
      /** @type {ReturnType<BlueprintLibrary['match']>} */
      let best = null;
      for (const blueprint of library.list()) {
        const { score, matched } = scoreKeywords(text, blueprint.manifest.keywords);
        if (matched.length < MIN_MATCHES || score < MIN_SCORE) continue;
        const isBetter = !best || score > best.score || (score === best.score && matched.length > best.matched.length);
        if (isBetter) best = { blueprint, score, matched };
      }
      return best;
    },
  };
  loggers.set(library, logger);
  return library;
}

/**
 * Register every `<blueprintsDir>/<name>/blueprint.json`. Never throws: invalid blueprints are logged and left out,
 * folders without a blueprint.json are ignored.
 * @param {BlueprintLibrary} library
 * @param {string} blueprintsDir
 * @returns {BlueprintRecord[]} the registered ones
 */
export function loadBuiltinBlueprints(library, blueprintsDir) {
  const logger = loggers.get(library);
  /** @type {fs.Dirent[]} */
  let entries;
  try {
    entries = fs.readdirSync(blueprintsDir, { withFileTypes: true });
  } catch (err) {
    logger?.warn(`Built-in blueprints are not available: ${errorMessage(err)}`, { dir: blueprintsDir });
    return [];
  }
  /** @type {BlueprintRecord[]} */
  const loaded = [];
  for (const entry of entries) {
    const dir = path.join(blueprintsDir, entry.name);
    if (!fs.existsSync(path.join(dir, BLUEPRINT_FILE))) continue;
    try {
      loaded.push(library.register(dir, 'builtin'));
    } catch (err) {
      logger?.error(`Blueprint ${entry.name} is not usable: ${errorMessage(err)}`, { dir });
    }
  }
  return loaded;
}

/** @param {string} root absolute directory @returns {BlueprintManifest} */
function readBlueprint(root) {
  const file = path.join(root, BLUEPRINT_FILE);
  /** @type {unknown} */
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    const problem = err.code === 'ENOENT' ? 'the file does not exist' : errorMessage(err);
    const issues = [{ path: '', message: problem }];
    throw new ValidationError(`Cannot read the blueprint ${file}: ${problem}`, issues, { file });
  }
  const { ok, errors } = validateBlueprintManifest(manifest);
  if (!ok) {
    const problems = errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join('; ');
    throw new ValidationError(`Invalid blueprint ${file}: ${problems}`, errors, { file });
  }
  const valid = /** @type {BlueprintManifest} */ (manifest);
  const lessons = valid.implementsLessons;
  if (lessons !== undefined && !(Array.isArray(lessons) && lessons.every((id) => typeof id === 'string' && LESSON_ID.test(id)))) {
    const message = 'must be a list of lesson ids such as "contact-details-are-claims"';
    throw new ValidationError(`Invalid blueprint ${file}: implementsLessons ${message}`, [{ path: 'implementsLessons', message }], { file });
  }
  const problem = templateProblem(root, valid.templateDir);
  if (problem) {
    const message = `the template folder "${valid.templateDir}" ${problem}`;
    throw new ValidationError(`Invalid blueprint ${file}: ${message}`, [{ path: 'templateDir', message }], { file });
  }
  return valid;
}

/** @param {string} root @param {string} templateDir @returns {string | null} */
function templateProblem(root, templateDir) {
  try {
    return fs.statSync(resolveInside(root, templateDir)).isDirectory() ? null : 'is not a folder';
  } catch (err) {
    return err.code === 'ENOENT' ? 'does not exist' : `cannot be used: ${errorMessage(err)}`;
  }
}

/** Words separated by single spaces, so that whole-word search is a substring search. @param {string} text */
function normalize(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

/** @param {string} text normalised, with a space at both ends @param {string[]} keywords */
function scoreKeywords(text, keywords) {
  let total = 0;
  let hit = 0;
  /** @type {string[]} */
  const matched = [];
  for (const keyword of new Set(keywords.map(normalize))) {
    if (keyword === '') continue;
    const weight = Math.min(MAX_KEYWORD_WEIGHT, keyword.split(' ').length);
    total += weight;
    if (!text.includes(` ${keyword} `)) continue;
    hit += weight;
    matched.push(keyword);
  }
  return { score: total === 0 ? 0 : Math.min(1, hit / Math.min(total, FULL_SCORE_WEIGHT)), matched };
}
