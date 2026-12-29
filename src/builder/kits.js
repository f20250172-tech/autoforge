// @ts-check
/**
 * Kits: small programs whose specification, plan and tests are fixed, so that a model writes only the part in which
 * they differ. A kit belongs to a roadmap and becomes a stack of its own for one build (`kit:<roadmap>/<item>`):
 *
 *   roadmaps/<roadmap>/base/          files that every program of the roadmap shares: helpers, entry, tests
 *   roadmaps/<roadmap>/rules/         what a model has to know: common.md, and one file for each form (search.md)
 *   roadmaps/<roadmap>/<item>/
 *     item.json                       manifest, specification, plan, form, and the facts about the source
 *     recorded.json                   answers of the source; they go into the project, as its contract
 *     held-back.json                  other answers; they never go into the project, nor into a message
 *
 * docs/ROADMAPS.md tells how one is made. Reading is strict: a mistake in a kit costs every build that uses it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCases } from '../capabilities/contract.js';
import { validateCapabilityManifest } from '../capabilities/manifest.js';
import { NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { assertValid } from '../core/schema-validate.js';
import { PROJECT_GITIGNORE } from './projects.js';

/** @typedef {import('./stacks.js').Stack} Stack */
/** @typedef {import('../types.js').CapabilityToolSpec} CapabilityToolSpec */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').KitItem} KitItem */
/** @typedef {import('../types.js').ReplayCase} ReplayCase */
/** @typedef {{ entry: string, spec: CapabilityToolSpec, cases: () => ReplayCase[] }} HeldBack `cases` is a function, so
 *   that the answers cannot get into a file or a request together with the stack */

export const KIT_PREFIX = 'kit:';
/** Longer facts are a sign that they hold the solution, and a weak model loses the thread. */
export const MAX_FACTS_CHARS = 2_500;
/** Where the recorded answers are in the project, and in the installed tool. */
const CONTRACT_FILE = 'recorded/cases.json';
/** The stand-in for the internet. The project gets a copy, so both sets of answers are measured in the same way. */
const REPLAY_FILE = fileURLToPath(new URL('../capabilities/replay.js', import.meta.url));

const SLUG = '^[a-z0-9]+(-[a-z0-9]+)*$';
/** @type {JsonSchema} */
const TEXT = { type: 'string', pattern: '\\S' };
/** What a list of kits needs to know about each. A build from a kit checks the rest. @type {JsonSchema} */
const NAMED_SCHEMA = {
  type: 'object',
  required: ['manifest'],
  properties: {
    manifest: {
      type: 'object',
      required: ['name', 'description'],
      properties: { name: { type: 'string', pattern: SLUG }, title: { type: 'string' }, description: TEXT },
    },
  },
};
/** @type {JsonSchema} */
const ITEM_SCHEMA = {
  type: 'object',
  required: ['form', 'manifest', 'spec', 'plan', 'facts'],
  additionalProperties: false,
  properties: {
    form: { type: 'string', pattern: SLUG },
    manifest: { type: 'object' },
    spec: { type: 'object', required: ['title', 'summary', 'features'], properties: { title: TEXT, summary: TEXT } },
    plan: {
      type: 'object',
      required: ['overview', 'files'],
      properties: {
        overview: TEXT,
        files: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['path', 'purpose', 'kind', 'exports', 'dependsOn'],
            properties: {
              path: { type: 'string', pattern: '^src/[a-z0-9/-]+\\.js$' }, purpose: TEXT, kind: { enum: ['source'] },
            },
          },
        },
      },
    },
    facts: { type: 'string', pattern: '\\S', maxLength: MAX_FACTS_CHARS },
  },
};

/** @param {string} root @param {string} roadmap */
const folderOf = (root, roadmap) => path.join(root, 'roadmaps', roadmap);

/** The kits of a roadmap: every folder with an item.json.
 * @param {string} root @param {string} roadmap @returns {string[]} */
function keysOf(root, roadmap) {
  const dir = folderOf(root, roadmap);
  if (!new RegExp(SLUG).test(roadmap) || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((key) => fs.existsSync(path.join(dir, key, 'item.json'))).sort();
}

/**
 * The item.json of a kit, with what a list of kits shows of it checked.
 * @param {string} root the folder that holds `roadmaps/` @param {string} roadmap @param {string} key
 * @returns {{ file: string, item: Pick<KitItem, 'manifest'> }}
 */
export function readKit(root, roadmap, key) {
  // Compared with what is there and never made part of a path before that: the names may come from a request.
  if (!keysOf(root, roadmap).includes(key)) {
    const name = `${roadmap}/${key}`.slice(0, 120);
    throw new NotFoundError(
      `kit "${name}". A build can only use a kit that has a folder with an item.json in "roadmaps"`);
  }
  const file = path.join(folderOf(root, roadmap), key, 'item.json');
  let item;
  try {
    item = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ValidationError(`${file} cannot be read: ${errorMessage(err)}`);
  }
  assertValid(NAMED_SCHEMA, item, file);
  return { file, item };
}

/** @param {string} root @param {string} roadmap @returns {{ key: string, title: string, capability: string }[]} */
export function listKits(root, roadmap) {
  return keysOf(root, roadmap).map((key) => {
    const { name, title } = readKit(root, roadmap, key).item.manifest;
    return { key, title: title || name, capability: name };
  });
}

/** Files below a folder, POSIX path → text. @param {string} dir @returns {Record<string, string>} */
function filesOf(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).sort();
  const nameOf = (/** @type {string} */ file) => path.relative(dir, file).split(path.sep).join('/');
  return Object.fromEntries(files.map((file) => [nameOf(file), fs.readFileSync(file, 'utf8')]));
}

/** The one tool of a kit. Everything that is the same in every kit is fixed here, because the base relies on it.
 * @param {KitItem} item @param {string} file @returns {CapabilityToolSpec} */
function toolOf({ manifest, plan }, file) {
  const checked = validateCapabilityManifest(manifest);
  if (!checked.ok) throw new ValidationError(`The manifest in ${file} is wrong: ${checked.errors.join('; ')}`);
  const [tool, ...others] = manifest.tools ?? [];
  if (!tool || others.length > 0) throw new ValidationError(`${file} must have exactly one tool in its manifest.`);
  if (manifest.entry !== 'index.js') {
    throw new ValidationError(`${file} must have the entry "index.js": the shared base brings that file.`);
  }
  if (tool.offers?.contract !== CONTRACT_FILE) {
    throw new ValidationError(`${file} must say what its tool offers, with the contract "${CONTRACT_FILE}".`);
  }
  if (!plan.files.some((planned) => planned.path === `src/${tool.name}.js`)) {
    throw new ValidationError(
      `The plan in ${file} must have the file src/${tool.name}.js, because index.js takes the tool from there.`);
  }
  return tool;
}

/**
 * @param {string} root the folder that holds `roadmaps/` @param {string} id "kit:deep-research/wikipedia-search"
 * @returns {Stack}
 */
export function loadKit(root, id) {
  const [roadmap, key, ...more] = id.slice(KIT_PREFIX.length).split('/');
  const { file, item: read } = readKit(root, roadmap, [key, ...more].join('/'));
  assertValid(ITEM_SCHEMA, read, file);
  const item = /** @type {KitItem} */ (read);
  const { manifest, form, facts, plan, spec } = item;
  const dir = path.dirname(file);
  const shared = folderOf(root, roadmap);
  const tool = toolOf(item, file);
  readCases(dir, 'recorded.json', tool);
  const heldBack = () => readCases(dir, 'held-back.json', tool);
  heldBack();

  const rules = ['common', form].map((name) => path.join(shared, 'rules', `${name}.md`));
  const missing = rules.find((rule) => !fs.existsSync(rule));
  if (missing) throw new ValidationError(`${file} has the form "${form}", but there is no ${missing}.`);
  const files = {
    ...filesOf(path.join(shared, 'base')),
    'lib/replay.js': fs.readFileSync(REPLAY_FILE, 'utf8'),
    'capability.json': `${JSON.stringify(manifest, null, 2)}\n`,
    [CONTRACT_FILE]: fs.readFileSync(path.join(dir, 'recorded.json'), 'utf8'),
    '.gitignore': PROJECT_GITIGNORE,
  };
  return {
    id,
    title: manifest.title ?? manifest.name,
    whenToUse: '',
    conventions: [
      ...rules.map((rule) => fs.readFileSync(rule, 'utf8').trim()), `FACTS ABOUT THE SOURCE\n${facts.trim()}`,
    ].join('\n\n'),
    zeroDependency: true,
    entryFiles: [],
    requiredFiles: plan.files.map(({ path: planned, purpose }) => ({ path: planned, purpose })),
    scaffolded: Object.keys(files),
    scaffold: () => files,
    run: null,
    probes: [],
    cliSmoke: null,
    needsTests: false,
    foundation: true,
    fixed: { spec: { ...spec, stack: id }, plan },
    heldBack: { entry: manifest.entry ?? '', spec: tool, cases: heldBack },
  };
}
