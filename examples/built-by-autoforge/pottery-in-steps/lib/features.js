// @ts-check
/**
 * For src/app.js: finds the feature modules src/features/NN-name.js, checks what they export and builds the service
 * from them. Each mistake stops the start with a sentence that names the file and says what to write.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { errorMessage } from './errors.js';
import { createService } from './service.js';
import { TEST_HOOKS } from './test-hooks.js';

/** @typedef {{ address: string, title: string, owner: boolean }} FeaturePage */
/** @typedef {(service: import('./service.js').Service, env: Record<string, string | undefined>) => unknown} AddRoutes */
/**
 * @typedef {object} Feature
 * @property {string} number            the two digits of the file name
 * @property {string} file              for messages, such as `src/features/02-orders.js`
 * @property {string[]} migrations
 * @property {AddRoutes} [routes]
 * @property {FeaturePage[]} pages
 * @property {string[]} widgets         addresses of scripts that run on every page
 */
/** @typedef {{ folder?: string, publicDir?: string }} Places where the modules and the pages are; tests name others */

const ROOT = path.join(import.meta.dirname, '..');
const FEATURES = path.join(ROOT, 'src', 'features');
const PUBLIC = path.join(ROOT, 'public');
const SHAPE = 'export const feature = { migrations: [SQL], routes({ router, db }, env) { … }, '
  + "pages: [{ address: '/orders.html', title: 'Order' }], widgets: [] };";
const MEMBERS = ['migrations', 'routes', 'pages', 'widgets'];
const PAGE_MEMBERS = ['address', 'title', 'owner'];

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? String(value);

/** @param {string} folder @returns {{ number: string, file: string, full: string }[]} in order of their numbers */
function findModules(folder) {
  if (!fs.existsSync(folder)) return [];
  const names = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.[cm]?[jt]s$/.test(entry.name))
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
  /** @type {Map<string, string>} */
  const taken = new Map();
  return names.map((name) => {
    const file = `src/features/${name}`;
    const number = /^(\d\d)-[\w-]+\.js$/.exec(name)?.[1];
    // Left out without a word, it would be a feature that is written and never there.
    if (number === undefined) {
      throw new Error(`${file} needs another name: two digits, "-" and a name, such as src/features/02-orders.js. `
        + 'Code that is no feature belongs into src/.');
    }
    const other = taken.get(number);
    if (other) {
      throw new Error(`${other} and ${file} have the same number ${number}. Give the newer one the next free number.`);
    }
    taken.set(number, file);
    return { number, file, full: path.join(folder, name) };
  });
}

/**
 * @param {string} file @param {string} member @param {unknown} value @param {string} publicDir @param {RegExp} form
 * @returns {string} an address whose file is there
 */
function checkAddress(file, member, value, publicDir, form) {
  const example = member === 'pages' ? '/orders.html' : '/chat-widget.js';
  if (typeof value !== 'string' || !form.test(value)) {
    throw new Error(`${file}: ${shown(value)} in feature.${member} is no address of a file in public/. `
      + `Write one such as '${example}' for public${example}.`);
  }
  const target = value.endsWith('/') ? `${value}index.html` : value;
  if (!fs.existsSync(path.join(publicDir, ...target.split('/')))) {
    throw new Error(`${file}: feature.${member} names '${value}', but there is no file public${target}. `
      + `Write that file, or take the address out of feature.${member}.`);
  }
  return value;
}

/** @param {string} file @param {string} member @param {unknown} value @returns {unknown[]} */
function checkList(file, member, value) {
  if (Array.isArray(value)) return value;
  const inside = member === 'migrations' ? 'SQL' : member === 'pages' ? "{ address: '/orders.html', title: 'Order' }"
    : "'/chat-widget.js'";
  throw new Error(`${file}: feature.${member} must be a list. Write ${member}: [${inside}].`);
}

/** @param {string} file @param {string} where @param {Record<string, unknown>} value @param {string[]} known */
function checkMembers(file, where, value, known) {
  const unknown = Object.keys(value).find((key) => !known.includes(key));
  if (unknown === undefined) return;
  throw new Error(`${file}: ${where} has the member "${unknown}", which nothing uses. It can have: ${known.join(', ')}. `
    + 'Rename it or take it out.');
}

/** @param {{ number: string, file: string }} module @param {unknown} feature @param {string} publicDir @returns {Feature} */
function checkFeature({ number, file }, feature, publicDir) {
  if (!isObject(feature)) {
    throw new Error(`${file} must export "feature" as an object. Write: ${SHAPE}`);
  }
  checkMembers(file, 'feature', feature, MEMBERS);
  const { routes } = feature;
  if (routes !== undefined && typeof routes !== 'function') {
    throw new Error(`${file}: feature.routes must be a function. Write routes({ router, db }, env) `
      + "{ router.get('/api/orders', …); }.");
  }
  const migrations = checkList(file, 'migrations', feature.migrations ?? []).map((sql) => {
    if (typeof sql === 'string' && sql.trim() !== '') return sql;
    throw new Error(`${file}: feature.migrations holds ${shown(sql)}. Write SQL texts: migrations: `
      + '[`CREATE TABLE orders (…) STRICT;`].');
  });
  const pages = checkList(file, 'pages', feature.pages ?? []).map((page) => {
    if (!isObject(page)) {
      throw new Error(`${file}: feature.pages holds ${shown(page)}. Write { address: '/orders.html', title: 'Order' }.`);
    }
    checkMembers(file, 'an entry of feature.pages', page, PAGE_MEMBERS);
    const address = checkAddress(file, 'pages', page.address, publicDir, /^\/(?:[\w-][\w.-]*\/)*(?:[\w-][\w.-]*\.html)?$/);
    const { title, owner = false } = page;
    if (typeof title !== 'string' || title.trim() === '') {
      throw new Error(`${file}: the page '${address}' needs a title, the text of its link: title: 'Order'.`);
    }
    if (typeof owner !== 'boolean') {
      throw new Error(`${file}: "owner" of the page '${address}' must be true or false. true: only the signed-in owner `
        + 'sees its link.');
    }
    return { address, title: title.trim(), owner };
  });
  const widgets = checkList(file, 'widgets', feature.widgets ?? [])
    .map((one) => checkAddress(file, 'widgets', one, publicDir, /^\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.m?js$/));
  return { number, file, migrations, routes: /** @type {AddRoutes | undefined} */ (routes), pages, widgets };
}

/**
 * The features of the project, checked, in order of their numbers.
 * @param {Places} [places] @returns {Promise<Feature[]>}
 */
export async function loadFeatures({ folder = FEATURES, publicDir = PUBLIC } = {}) {
  /** @type {Feature[]} */
  const features = [];
  /** @type {Map<string, string>} */
  const listed = new Map();
  for (const module of findModules(folder)) {
    /** @type {Record<string, unknown>} */
    let exported;
    try {
      exported = await import(pathToFileURL(module.full).href);
    } catch (err) {
      throw new Error(`${module.file} cannot be loaded: ${errorMessage(err)}`, { cause: err });
    }
    if (!('feature' in exported)) {
      const others = Object.keys(exported).join(', ') || 'nothing';
      throw new Error(`${module.file} does not export "feature" (it exports: ${others}). Write: ${SHAPE}`);
    }
    const feature = checkFeature(module, exported.feature, publicDir);
    for (const { address } of feature.pages) {
      const same = address.replace(/\/index\.html$/, '/');
      const other = listed.get(same);
      if (other) {
        throw new Error(`${feature.file}: the page '${address}' is in feature.pages of ${other} already, so its link `
          + 'would be there twice. Take it out here.');
      }
      listed.set(same, feature.file);
    }
    features.push(feature);
  }
  return features;
}

/**
 * The service with everything that the features bring.
 * @param {{ dataDir: string, env: Record<string, string | undefined> } & Places} options
 * @returns {Promise<import('node:http').Server>}
 */
export async function serveFeatures({ dataDir, env, folder, publicDir }) {
  const features = await loadFeatures({ folder, publicDir });
  const service = createService({
    dataDir, env, admin: true, publicDir,
    modules: features.map(({ number, file, migrations }) => ({ number, file, migrations })),
  });
  // What lib/testing.js reaches in with is no setting, and code that is tested must not see that it is.
  const { [TEST_HOOKS]: _, ...settings } = /** @type {any} */ (env);
  const pages = features.flatMap((feature) => feature.pages);
  const widgets = [...new Set(features.flatMap((feature) => feature.widgets))];
  try {
    // Asked by public/lib/site.js on every page.
    service.router.get('/api/site', ({ admin }) => (
      { signedIn: admin !== null, pages: pages.filter((page) => admin !== null || !page.owner), widgets }));
    for (const { file, routes } of features) {
      try {
        await routes?.(service, settings);
      } catch (err) {
        throw new Error(`${file}: ${errorMessage(err)}`, { cause: err });
      }
    }
  } catch (err) {
    await service.close();
    throw err;
  }
  return service.server;
}
