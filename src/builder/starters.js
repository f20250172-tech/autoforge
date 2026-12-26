// @ts-check
/**
 * Starters: project templates with a tested foundation, one folder each in `<root>/starters`. The loader turns every
 * usable one into a build stack.
 *
 * A starter is code that later builds trust without looking at it again, so reading is strict: whatever is not
 * understood completely (a link, a binary file, a contradiction in the manifest) makes that one starter unusable. It is
 * then left out with a warning that names it; AutoForge starts and builds without it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError, errorMessage } from '../core/errors.js';
import { isProbablyBinary, resolveInside } from '../core/fsx.js';
import { validate } from '../core/schema-validate.js';
import { isPlainObject, safeJsonParse } from '../core/util.js';
import { PROJECT_GITIGNORE, isProjectFile } from './projects.js';

/**
 * @typedef {import('../types.js').JsonSchema} JsonSchema
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('./stacks.js').Stack} Stack
 */

/**
 * `starter.json`
 * @typedef {object} StarterManifest
 * @property {string} id
 * @property {string} title
 * @property {string} whenToUse
 * @property {'web' | 'cli'} kind
 * @property {string} conventions
 * @property {string} template
 * @property {string[]} entryFiles
 * @property {Stack['requiredFiles']} requiredFiles
 * @property {Stack['run']} [run]
 * @property {Stack['probes']} [probes]
 * @property {Stack['cliSmoke']} [cliSmoke]
 * @property {boolean} [needsTests]
 * @property {string[]} [implementsLessons]
 * @property {boolean} [staged] projects on this starter are built in steps, one feature at a time
 * @property {string} [describe] a file of the template that prints what a project has (routes, tables, pages) as JSON
 * @property {string} [specRules] what a specification on this starter may and may not ask for
 */

export const STARTER_FILE = 'starter.json';
const MAX_FILE_BYTES = 200_000;
const MAX_FILES = 150;
/** The conventions go into every prompt of a build. A starter that grows by features needs its two worked examples. */
const MAX_CONVENTIONS_CHARS = 13_000;
/** Shown to the model that writes the specification, beside every other stack. */
export const MAX_SPEC_RULES_CHARS = 1500;
const MAX_SUMMARY_CHARS = 200;
/** Written by the builder itself for every project, so a template cannot bring its own. */
const WRITTEN_BY_BUILDER = ['README.md', 'FORGE_REPORT.md', 'forge.spec.json'];
const LEFT_BY_FILE_MANAGERS = ['.ds_store', 'desktop.ini'];

/** @type {JsonSchema} */
const TEXT = { type: 'string', minLength: 1, pattern: '\\S' };
/** @type {JsonSchema} */
const TEXTS = { type: 'array', items: TEXT };
/** @type {JsonSchema} */
const STARTER_SCHEMA = {
  type: 'object',
  required: ['id', 'title', 'whenToUse', 'kind', 'conventions', 'template', 'entryFiles', 'requiredFiles'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 60, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' },
    title: TEXT,
    whenToUse: TEXT,
    kind: { enum: ['web', 'cli'] },
    conventions: TEXT,
    template: TEXT,
    staged: { type: 'boolean' },
    describe: TEXT,
    specRules: { type: 'string', minLength: 1, maxLength: MAX_SPEC_RULES_CHARS, pattern: '\\S' },
    entryFiles: TEXTS,
    requiredFiles: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'purpose'],
        additionalProperties: false,
        properties: { path: TEXT, purpose: TEXT },
      },
    },
    run: {
      type: ['object', 'null'],
      required: ['cmd', 'args', 'portEnv', 'defaultPort', 'healthPath'],
      additionalProperties: false,
      properties: {
        cmd: { enum: ['node'] },
        args: TEXTS,
        portEnv: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' },
        defaultPort: { type: 'integer', minimum: 1, maximum: 65_535 },
        healthPath: TEXT,
      },
    },
    probes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path'],
        additionalProperties: false,
        properties: {
          path: TEXT,
          expectStatus: { type: 'integer', minimum: 100, maximum: 599 },
          expectText: { type: 'string' },
        },
      },
    },
    cliSmoke: {
      type: ['object', 'null'],
      required: ['args', 'expectText'],
      additionalProperties: false,
      properties: { args: { type: 'array', minItems: 1, items: TEXT }, expectText: { type: 'string' } },
    },
    needsTests: { type: 'boolean' },
    implementsLessons: TEXTS,
  },
};

/**
 * Read every starter below `dir`. Never throws. A folder that does not exist holds no starters.
 * @param {string} dir
 * @param {{ logger?: Pick<Logger, 'warn'>, taken?: readonly string[] }} [options] `taken`: ids that are in use already
 * @returns {Stack[]} sorted by id
 */
export function loadStarters(dir, { logger, taken = [] } = {}) {
  /** @type {fs.Dirent[]} */
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT') logger?.warn(`The project starters cannot be read: ${errorMessage(err)}`, { dir });
    return [];
  }
  /** @type {Stack[]} */
  const stacks = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith('.') || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
    try {
      if (entry.isSymbolicLink()) throw problem('its folder is a symbolic link');
      if (taken.includes(entry.name)) {
        throw problem('another kind of project already has this id; rename the folder and the id');
      }
      stacks.push(readStarter(path.join(dir, entry.name), entry.name));
    } catch (err) {
      const what = `The project starter "${entry.name}" is left out: ${errorMessage(err)}.`;
      logger?.warn(`${what} New projects are built without it.`, { dir: path.join(dir, entry.name) });
    }
  }
  return stacks;
}

/** @param {string} message @returns {ValidationError} */
function problem(message) {
  return new ValidationError(message);
}

/** @param {string} root @param {string} folder its name @returns {Stack} */
function readStarter(root, folder) {
  const manifest = readManifest(root);
  if (manifest.id !== folder) {
    throw problem(`the id in ${STARTER_FILE} is "${manifest.id}", but the folder is called "${folder}"`);
  }
  const conventions = readText(resolveInside(root, manifest.conventions), manifest.conventions)
    .replace(/\r\n?/g, '\n').trim();
  if (conventions === '') throw problem(`${manifest.conventions} is empty`);
  if (conventions.length > MAX_CONVENTIONS_CHARS) {
    throw problem(`${manifest.conventions} has ${conventions.length} characters; at most ${MAX_CONVENTIONS_CHARS} are `
      + 'allowed, because it is part of every request to a model');
  }

  const files = readTemplate(root, manifest.template);
  const packageJson = files['package.json'];
  if (packageJson === undefined) throw problem(`${manifest.template}/package.json is missing`);
  /** @type {unknown} */
  const pkg = safeJsonParse(fillPackageJson(packageJson, 'a-project', 'A "sample" text.'), /** @type {unknown} */ (null));
  if (!isPlainObject(pkg)) throw problem(`${manifest.template}/package.json is not valid JSON`);
  if (!isPlainObject(pkg.scripts) || typeof pkg.scripts.test !== 'string') {
    throw problem(`${manifest.template}/package.json has no "test" script`);
  }
  if (manifest.run && typeof pkg.scripts.start !== 'string') {
    throw problem(`${manifest.template}/package.json has no "start" script, which the README of every project names`);
  }
  if (manifest.describe !== undefined && !Object.hasOwn(files, manifest.describe)) {
    throw problem(`"describe" names ${manifest.describe}, which is not a file of the template`);
  }
  const twice = manifest.requiredFiles.find((file) => Object.hasOwn(files, file.path));
  if (twice) throw problem(`${twice.path} is in the template and also a file that every plan must contain`);
  // Without it, the runtime data of the project would end up in its history.
  files['.gitignore'] ??= PROJECT_GITIGNORE;
  const smoke = manifest.cliSmoke;

  return {
    id: manifest.id,
    title: manifest.title,
    whenToUse: manifest.whenToUse,
    kind: manifest.kind,
    conventions,
    zeroDependency: true,
    entryFiles: manifest.entryFiles,
    requiredFiles: manifest.requiredFiles,
    scaffolded: Object.keys(files),
    scaffold: ({ slug, spec }) => ({ ...files, 'package.json': fillPackageJson(packageJson, slug, spec.summary) }),
    run: manifest.run ?? null,
    probes: manifest.probes ?? [],
    // The text is looked for in lower-case output.
    cliSmoke: smoke ? { ...smoke, expectText: smoke.expectText.toLowerCase() } : null,
    needsTests: manifest.needsTests ?? true,
    foundation: true,
    implementsLessons: manifest.implementsLessons ?? [],
    staged: manifest.staged === true,
    describe: manifest.describe ?? null,
    specRules: manifest.specRules ?? '',
  };
}

/** @param {string} root @returns {StarterManifest} */
function readManifest(root) {
  const text = readText(path.join(root, STARTER_FILE), STARTER_FILE).replace(/^\uFEFF/, '');
  /** @type {unknown} */
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (err) {
    throw problem(`${STARTER_FILE} is not valid JSON: ${errorMessage(err)}`);
  }
  const { ok, errors } = validate(STARTER_SCHEMA, manifest);
  if (!ok) {
    const reasons = errors.slice(0, 5).map((e) => `${e.path || 'it'} ${e.message}`).join('; ');
    throw problem(`${STARTER_FILE} is not valid: ${reasons}`);
  }
  return /** @type {StarterManifest} */ (manifest);
}

/**
 * The files of a template: everything that would be delivered with a project, which leaves out what running the
 * template in its own folder produces (`data/`, databases, `.env`).
 * @param {string} root @param {string} template folder name
 * @returns {Record<string, string>} POSIX path → content
 */
function readTemplate(root, template) {
  const base = resolveInside(root, template);
  const stat = fs.lstatSync(base, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) {
    throw problem(`the template folder "${template}" ${stat ? 'is not a folder' : 'does not exist'}`);
  }
  /** @type {Record<string, string>} */
  const files = {};
  let count = 0;
  /** @param {string} prefix '' or a path that ends with "/" */
  const walk = (prefix) => {
    const entries = fs.readdirSync(path.join(base, prefix), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = prefix + entry.name;
      if (!isProjectFile(rel) || WRITTEN_BY_BUILDER.includes(rel)) continue;
      if (LEFT_BY_FILE_MANAGERS.includes(entry.name.toLowerCase())) continue;
      if (entry.isDirectory()) {
        walk(`${rel}/`);
        continue;
      }
      if (++count > MAX_FILES) throw problem(`its template has more than ${MAX_FILES} files`);
      files[rel] = readText(path.join(base, rel), `${template}/${rel}`);
    }
  };
  walk('');
  return files;
}

/** @param {string} file absolute @param {string} name how it is called in messages @returns {string} */
function readText(file, name) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) throw problem(`${name} is missing`);
  if (stat.isSymbolicLink()) throw problem(`${name} is a symbolic link`);
  if (!stat.isFile()) throw problem(`${name} is not a file`);
  if (stat.size > MAX_FILE_BYTES) throw problem(`${name} is larger than ${MAX_FILE_BYTES / 1000} kB`);
  const data = fs.readFileSync(file);
  const text = data.toString('utf8');
  // Projects get the text, so a file that is not exactly its text would arrive damaged.
  if (isProbablyBinary(data) || !Buffer.from(text, 'utf8').equals(data)) {
    throw problem(`${name} is not a text file (UTF-8)`);
  }
  return text;
}

/** @param {string} template @param {string} slug @param {string} summary @returns {string} */
function fillPackageJson(template, slug, summary) {
  const inJson = (/** @type {string} */ text) => JSON.stringify(text).slice(1, -1);
  const short = [...summary.trim()].slice(0, MAX_SUMMARY_CHARS).join('');
  // Functions, because "$&" in a summary is text and no reference.
  return template
    .replaceAll('__PROJECT_SLUG__', () => inJson(slug))
    .replaceAll('__PROJECT_SUMMARY__', () => inJson(short));
}
