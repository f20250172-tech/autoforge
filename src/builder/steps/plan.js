// @ts-check
/**
 * The plan of one step: which files it adds, which it changes, and which routes it brings. A model writes it, code
 * corrects what can only have been meant in one way, and code decides whether it is good enough. In a trial the weakest
 * model left relations between the files incomplete and wanted to register its module in the finished `src/app.js`
 * again and again; asking for such things costs requests and brings nothing that the program does not know already.
 */
import path from 'node:path';
import { exportSurface, relativeImports } from '../../agent/protocol.js';
import { LlmInvalidOutputError } from '../../core/errors.js';
import { isFoundationFile } from '../foundation.js';
import { readProjectFile } from '../generate.js';
import { isProjectFile } from '../projects.js';
import { WRITTEN_BY_FORGE, orderFiles, pathProblem, sameFileKey } from '../scratch.js';
import { scriptsOf } from './check-pages.js';
import { LIMITS } from './limits.js';
import { aboutFile } from './map.js';
import { routesText, stepPlanMessages } from './prompts.js';

/**
 * @typedef {import('../../types.js').PlanFile} PlanFile
 * @typedef {import('./index.js').StepFeature} StepFeature
 * @typedef {import('./index.js').KeptFeature} KeptFeature
 * @typedef {{ method: string, path: string, takes: string[], answers: string, refuses: string[] }} StepRoute
 * @typedef {{ path: string, purpose: string, kind: 'source' | 'test' | 'asset', exports: string[], dependsOn: string[], approxLines: number,
 *   checks: string[] }} StepFile
 * @typedef {{ overview: string, routes: StepRoute[], files: StepFile[], changes: { path: string, what: string }[] }} StepPlan
 *
 * @typedef {object} StepFacts what the plan is measured against
 * @property {string} number two digits, given by AutoForge
 * @property {StepFeature} feature
 * @property {string[]} existing the project's own files
 * @property {Record<string, string>} foundation finished files of the starter
 * @property {Record<string, string>} locks tests of finished steps
 * @property {{ path: string, purpose: string }[]} required files that every project on this stack needs and that are not there yet
 * @property {{ method: string, pattern: string }[]} routes that exist
 *
 * @typedef {PlanFile & { checks?: string[], change?: string }} PlannedStepFile `checks`: ids of the statements that a
 *   test stands for; `change`: what to change in a file that exists
 */

/** @type {import('../../types.js').JsonSchema} */
const TEXTS = { type: 'array', items: { type: 'string' } };
/** Some counts are looser than `LIMITS`: a plan that is too large is told so in words and not as a schema error.
 * @type {import('../../types.js').JsonSchema} */
export const STEP_PLAN_SCHEMA = {
  type: 'object',
  required: ['overview', 'routes', 'files', 'changes'],
  properties: {
    overview: { type: 'string', minLength: 20 },
    routes: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        required: ['method', 'path', 'takes', 'answers', 'refuses'],
        properties: {
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }, path: { type: 'string', minLength: 1 },
          takes: TEXTS, answers: { type: 'string' }, refuses: TEXTS,
        },
      },
    },
    files: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: {
        type: 'object',
        required: ['path', 'purpose', 'kind', 'exports', 'dependsOn', 'approxLines'],
        properties: {
          path: { type: 'string', minLength: 1, maxLength: 120 }, purpose: { type: 'string', minLength: 8 },
          kind: { type: 'string', enum: ['source', 'test', 'asset'] }, exports: TEXTS, dependsOn: TEXTS,
          approxLines: { type: 'integer', minimum: 1, maximum: 400 }, checks: TEXTS,
        },
      },
    },
    changes: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object', required: ['path', 'what'],
        properties: { path: { type: 'string', minLength: 1 }, what: { type: 'string', minLength: 10 } },
      },
    },
  },
};

/** @param {StepFeature} feature @returns {{ id: string, text: string }[]} */
export const statementsOf = ({ id, statements }) => statements.map((text, i) => ({ id: `${id}.${i + 1}`, text }));

/** @param {number} number @returns {string} */
export const twoDigits = (number) => String(number).padStart(2, '0');

const HTML = /^public\/.+\.html$/;
const PAGE_SCRIPT = /^public\/.+\.js$/;
/** The script that belongs to a page by its name. @param {string} page */
const scriptName = (page) => (page === 'public/index.html' ? 'public/main.js' : page.replace(/\.html$/, '.js'));
const isRequestTest = (/** @type {string} */ file, /** @type {string} */ nn) => new RegExp(`^test/${nn}-[a-z0-9-]+\\.test\\.js$`).test(file);
const isPageTest = (/** @type {string} */ file, /** @type {string} */ nn) => new RegExp(`^test/${nn}-[a-z0-9-]+\\.page\\.test\\.js$`).test(file);

/** Whether a file belongs to the foundation or to a folder that is the foundation's alone. @param {StepFacts} facts @param {string} file */
function isFinished({ foundation }, file) {
  if (isFoundationFile({ foundation }, file)) return true;
  const shared = ['.', 'src', 'src/features', 'public', 'test'];
  const folders = Object.keys(foundation).map((name) => path.posix.dirname(name)).filter((folder) => !shared.includes(folder));
  return folders.some((folder) => file.toLowerCase().startsWith(`${folder.toLowerCase()}/`));
}

/** @param {string} file */
const clean = (file) => file.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '');

/**
 * Correct what needs no question.
 * @param {StepPlan} raw @param {StepFacts} facts
 * @returns {{ plan: StepPlan, corrected: string[] }} `corrected`: what was done, for the log
 */
export function normaliseStepPlan(raw, facts) {
  /** @type {Set<string>} */
  const corrected = new Set();
  const { number: nn } = facts;
  const ids = statementsOf(facts.feature).map(({ id }) => id);
  /** @type {StepFile[]} */
  const files = raw.files.map((file) => {
    const name = clean(file.path);
    const kind = name.startsWith('test/') ? 'test' : name.startsWith('public/') ? 'asset' : 'source';
    if (name !== file.path) corrected.add(`the path ${JSON.stringify(file.path)} was cleaned`);
    if (kind !== file.kind) corrected.add(`the kind of ${name} follows from its folder`);
    // Which statements a test stands for is no choice of the plan: each of the two tests stands for all of them.
    const checks = isRequestTest(name, nn) || isPageTest(name, nn) ? ids : [];
    if (checks.length === 0 && (file.checks ?? []).length > 0) corrected.add(`${name} is no test of statements, so it checks none`);
    const known = [...new Set(file.dependsOn.map(clean))];
    // The foundation is always there, and a file that needs itself needs nothing.
    return { ...file, path: name, kind, checks, dependsOn: known.filter((other) => other !== name && !isFinished(facts, other)) };
  });
  const changes = raw.changes.map((change) => ({ ...change, path: clean(change.path) })).filter(({ path: name }) => {
    if (!isFinished(facts, name)) return true;
    corrected.add(`${name} is finished and finds the new files by itself, so it is not changed`);
    return false;
  });
  const routes = raw.routes.map((route) => {
    const address = route.path.trim().replace(/^(?=[^/])/, '/');
    if (address !== route.path) corrected.add(`the address ${JSON.stringify(route.path)} begins with a slash`);
    return { ...route, path: address, answers: route.answers.trim() };
  });

  const module = files.find((file) => file.path.startsWith(`src/features/${nn}-`));
  if (module && !module.exports.some(isFeatureExport)) {
    module.exports = ['feature', ...module.exports];
    corrected.add(`${module.path} exports "feature"`);
  }
  const touched = [...files.map((file) => file.path), ...changes.map((change) => change.path)];
  const pages = touched.filter((name) => HTML.test(name));
  const scripts = touched.filter((name) => PAGE_SCRIPT.test(name));
  for (const file of files) {
    // Both would close a circle: nothing needs a test, a page never needs its script, and the server needs no page.
    const wrongWay = file.dependsOn.filter((other) => (other.startsWith('test/') && file.kind !== 'test')
      || (HTML.test(file.path) && /^public\/.+\.(?:js|css)$/.test(other)) || (file.path.startsWith('src/') && other.startsWith('public/')));
    if (wrongWay.length > 0) corrected.add(`${file.path} does not depend on ${wrongWay.join(', ')}`);
    file.dependsOn = file.dependsOn.filter((other) => !wrongWay.includes(other) && !(file.kind === 'test' && other.startsWith('test/')));
    const wanted = isRequestTest(file.path, nn) ? [module?.path]
      : isPageTest(file.path, nn) ? [module?.path, ...pages, ...scripts]
        : file.kind === 'test' && !file.dependsOn.some((other) => files.some((one) => one.path === other && one.kind === 'source')) ? [module?.path]
        : PAGE_SCRIPT.test(file.path) ? [pages.find((page) => scriptName(page) === file.path), module?.path] : [];
    for (const other of wanted) {
      if (!other || file.dependsOn.includes(other)) continue;
      file.dependsOn.push(other);
      corrected.add(`${file.path} depends on ${other}`);
    }
  }
  return { plan: { ...raw, files, changes, routes }, corrected: [...corrected] };
}

/** @param {string} signature */
const isFeatureExport = (signature) => /^(?:export\s+)?(?:const\s+)?feature\b/.test(signature.trim());

/** `/api/orders/:code` and `/api/orders/:id` are one address. @param {string} method @param {string} address */
const routeKey = (method, address) => `${method} ${address.replace(/:\w+/g, ':')}`;

/** @param {StepRoute[]} routes @param {StepFacts['routes']} existing @returns {string[]} */
function routeProblems(routes, existing) {
  /** @type {string[]} */
  const errors = [];
  const there = new Set(existing.map(({ method, pattern }) => routeKey(method, pattern)));
  /** @type {Set<string>} */
  const seen = new Set();
  for (const { method, path: address, answers } of routes) {
    const shown = `"${method} ${address}"`;
    const key = routeKey(method, address);
    if (!/^\/api\/[\w/:.-]+$/.test(address)) errors.push(`the route ${shown} must begin with /api/ and have no query`);
    if (there.has(key)) errors.push(`${shown} exists already: use it as it is and remove it from "routes"`);
    if (seen.has(key)) errors.push(`${shown} is listed twice in "routes"`);
    seen.add(key);
    if (!/^[23]\d\d\b/.test(answers)) errors.push(`${shown}: "answers" must begin with the status, such as "200 { id }" or "204"`);
    else if (/^200\b/.test(answers) && !/\{[^}]*\w|text|csv|file|download/i.test(answers)) errors.push(`${shown}: "answers" must name the fields, such as "200 { id }"`);
  }
  return errors;
}

/**
 * Whether a plan can be carried out. No look at the disk: `facts` says what exists.
 * @param {StepPlan} plan @param {StepFacts} facts
 * @returns {string[]} sentences that a model can act on; empty = valid
 */
export function validateStepPlan(plan, facts) {
  /** @type {string[]} */
  const errors = [];
  const { number: nn, required } = facts;
  const statements = statementsOf(facts.feature);
  const ids = statements.map(({ id }) => id);
  const existing = new Map(facts.existing.map((name) => [sameFileKey(name), name]));
  const planned = new Map(plan.files.map((file) => [sameFileKey(file.path), file.path]));
  const isThere = (/** @type {string} */ name) => plan.files.some((file) => file.path === name) || facts.existing.includes(name);
  /** @type {Set<string>} */
  const seen = new Set();
  for (const { path: name, kind, exports, dependsOn, approxLines, checks } of plan.files) {
    const key = sameFileKey(name);
    if (seen.has(key)) errors.push(`"${name}" is listed twice in "files"`);
    seen.add(key);
    if (isFinished(facts, name)) errors.push(`"${name}" belongs to the finished foundation: remove it from the plan`);
    else if (existing.has(key)) errors.push(`"${name}" exists already, so it is no new file: remove it from "files". Only if this feature must change it, name it in "changes"`);
    else {
      const wrong = pathProblem(name, new Set(existing.keys()), planned);
      if (wrong) errors.push(wrong);
      else if (!/^(?:src|public|test)\/.*\.\w+$/.test(name) || !isProjectFile(name) || WRITTEN_BY_FORGE.includes(name)) errors.push(`"${name}": new files belong in src/, public/ or test/`);
    }
    if (approxLines > LIMITS.lines) errors.push(`"${name}" is planned with ${approxLines} lines, at most ${LIMITS.lines} are allowed: move a part into another file`);
    if (kind === 'source' && exports.length === 0) errors.push(`"${name}": name in "exports" what it exports`);
    for (const other of dependsOn) if (!isThere(other)) errors.push(`"${name}" depends on "${other}", which neither exists nor is planned`);
    for (const id of checks) if (!ids.includes(id)) errors.push(`"${name}" checks "${id}", but the statements of this step are ${ids.join(', ')}`);
  }

  // One module, one test of the requests, and one test of the pages when there is something to see.
  const modules = plan.files.filter((file) => file.path.startsWith('src/features/'));
  if (modules.length !== 1 || !new RegExp(`^src/features/${nn}-[a-z0-9-]+\\.js$`).test(modules[0].path)) {
    errors.push(`"files" must have exactly one new file in src/features/, with the name src/features/${nn}-<name>.js. It has: ${modules.map((file) => file.path).join(', ') || 'none'}`);
  } else if (!modules[0].exports.some(isFeatureExport)) errors.push(`"${modules[0].path}": "exports" must contain "feature"`);
  const changed = plan.changes.map((change) => change.path);
  const pageWork = [...plan.files.map((file) => file.path), ...changed].filter((name) => HTML.test(name) || PAGE_SCRIPT.test(name));
  const requestTests = plan.files.filter((file) => isRequestTest(file.path, nn));
  const pageTests = plan.files.filter((file) => isPageTest(file.path, nn));
  if (requestTests.length !== 1) errors.push(`"files" must have exactly one test of the requests, test/${nn}-<name>.test.js; it has ${requestTests.length}`);
  if (pageWork.length > 0 && pageTests.length !== 1) errors.push(`the step writes or changes pages (${pageWork.join(', ')}), so "files" must have exactly one test/${nn}-<name>.page.test.js; it has ${pageTests.length}`);
  if (pageWork.length === 0 && pageTests.length > 0) errors.push('there is a page test, but no page or page script is written or changed: remove the page test, or plan the page');
  for (const test of pageTests) {
    const lacking = pageWork.filter((name) => !test.dependsOn.includes(name));
    if (lacking.length > 0) errors.push(`"${test.path}" must name ${lacking.join(', ')} in "dependsOn": it tests what they do together`);
  }
  for (const file of plan.files) {
    if (file.path.startsWith('test/') && !requestTests.includes(file) && !pageTests.includes(file) && !/^test\/[\w.-]+\.functions\.test\.js$/.test(file.path)) {
      errors.push(`"${file.path}": the tests of this step are test/${nn}-<name>.test.js and test/${nn}-<name>.page.test.js`);
    }
  }
  for (const { id, text } of statements) {
    if (![...requestTests, ...pageTests].some((file) => file.checks.includes(id))) errors.push(`no test has ${id} in "checks": every statement needs a test`);
    for (const [, page] of text.matchAll(/(?<![\w.])\/([\w/-]+\.html)\b/g)) {
      if (!isThere(`public/${page}`)) errors.push(`${id} needs the page "public/${page}", which neither exists nor is planned`);
    }
  }
  for (const { path: name } of plan.files) {
    if (HTML.test(name) && name !== 'public/index.html' && !isThere(name.replace(/\.html$/, '.js'))) errors.push(`"${name}" has no script: plan "${name.replace(/\.html$/, '.js')}"`);
  }
  for (const { path: name, purpose } of required) {
    if (!plan.files.some((file) => file.path === name)) errors.push(`"${name}" (${purpose}) does not exist yet and every project needs it: add it to "files"`);
  }

  /** @type {Set<string>} */
  const twice = new Set();
  for (const name of changed) {
    if (twice.has(name)) errors.push(`"${name}" is listed twice in "changes"`);
    twice.add(name);
    if (planned.has(sameFileKey(name))) errors.push(`"${name}" is in "files" and in "changes": it can be only one of them`);
    else if (isFinished(facts, name)) errors.push(`"${name}" belongs to the finished foundation and cannot be changed`);
    else if (name.startsWith('test/') || Object.hasOwn(facts.locks, name)) errors.push(`"${name}" is a finished test of an earlier step and cannot be changed`);
    else if (!facts.existing.includes(name)) errors.push(`"changes" names "${name}", which does not exist`);
    else if (!/^(?:src|public)\//.test(name)) errors.push(`"${name}" is no file of the program: only files in src/ and public/ can be changed`);
  }
  // The step that brings the main page has its files on top of its own; the limit for all files holds for it as well.
  const newFiles = required.length > 0 ? LIMITS.files : LIMITS.newFiles;
  if (plan.files.length > newFiles) errors.push(`${plan.files.length} new files are planned, at most ${newFiles} are allowed`);
  if (changed.length > LIMITS.changedFiles) errors.push(`${changed.length} files are changed, at most ${LIMITS.changedFiles} are allowed`);
  if (plan.files.length + changed.length > LIMITS.files) errors.push(`the step touches ${plan.files.length + changed.length} files, at most ${LIMITS.files} are allowed`);
  errors.push(...routeProblems(plan.routes, facts.routes));
  if (orderFiles(/** @type {any} */ (plan)) === null) errors.push('the "dependsOn" relations form a circle: a page script depends on its HTML, a test on what it tests, never the other way round');
  return [...new Set(errors)].slice(0, 12);
}

/**
 * Have the plan of a step written: at most `LIMITS.planTries` tries, each told why the one before was refused.
 * @param {import('../../types.js').RunContext} ctx
 * @param {StepFacts} facts
 * @param {Omit<Parameters<typeof stepPlanMessages>[0], 'errors' | 'facts'>} shown `failed`: why the first attempt at the step was not kept
 * @returns {Promise<StepPlan>}
 */
export async function writeStepPlan(ctx, facts, shown) {
  /** @type {string[]} */
  let errors = [];
  for (let attempt = 1; attempt <= LIMITS.planTries; attempt++) {
    const { value } = await ctx.services.llm.completeJson({
      role: 'plan', messages: stepPlanMessages({ ...shown, facts, errors }), schema: STEP_PLAN_SCHEMA, schemaName: 'step plan',
      purpose: 'build.step-plan', runId: ctx.runId, signal: ctx.signal, cacheSalt: `step-plan#${attempt}`,
    });
    const { plan, corrected } = normaliseStepPlan(/** @type {StepPlan} */ (value), facts);
    if (corrected.length > 0) ctx.log('info', `corrected in the plan of ${facts.feature.id}: ${corrected.slice(0, 8).join('; ')}`, { corrected });
    errors = validateStepPlan(plan, facts);
    if (errors.length === 0) return plan;
    ctx.log('warn', `plan ${attempt} of ${facts.feature.id} was refused: ${errors.length} problem(s)`, { errors: errors.slice(0, 6) });
  }
  throw new LlmInvalidOutputError(`No valid plan after ${LIMITS.planTries} tries. Last problems: ${errors.slice(0, 5).join('; ')}`, { details: { errors } });
}

/** The order in which files without relations are written. @param {PlannedStepFile} file */
function rank({ path: name, change }) {
  if (change !== undefined) return 6;
  if (name.startsWith('src/')) return 1;
  if (name.endsWith('.css')) return 2;
  if (HTML.test(name)) return 3;
  return PAGE_SCRIPT.test(name) ? 5 : 4;
}

/**
 * The files of the step as the builder works with them, in the order in which they are written.
 * @param {StepPlan} plan @param {StepFacts} facts @param {string} projectDir where the files that are changed can be read
 * @returns {PlannedStepFile[]}
 */
export function plannedFiles(plan, { number: nn, feature, existing }, projectDir) {
  const module = plan.files.find((file) => file.path.startsWith('src/features/'))?.path ?? '';
  const touched = [...plan.files, ...plan.changes].map((file) => file.path);
  /** @type {PlannedStepFile[]} */
  const added = plan.files.map((file) => ({
    ...file, covers: [feature.id],
    // The test and the module are written by requests that see nothing but the plan.
    purpose: file.path === module && plan.routes.length > 0 ? `${file.purpose}\nIts routes:\n${routesText(plan.routes)}` : file.purpose,
  }));
  const changed = plan.changes.map(({ path: name, what }) => {
    const text = readProjectFile(projectDir, name) ?? '';
    const pages = PAGE_SCRIPT.test(name) ? [...new Set([...touched, ...existing])].filter((page) => HTML.test(page)
      && (scriptName(page) === name || scriptsOf(readProjectFile(projectDir, page) ?? '').includes(name))) : [];
    /** @type {PlannedStepFile} */
    const file = {
      path: name, kind: name.startsWith('public/') ? 'asset' : 'source', purpose: `Exists already. To change: ${what}`, change: what,
      exports: /\.m?js$/.test(name) ? exportSurface(text) : [], approxLines: text.split('\n').length, covers: [feature.id],
      dependsOn: PAGE_SCRIPT.test(name) ? [...pages, module]
        : HTML.test(name) ? [] : ownImports(name, text, existing),
    };
    return file;
  });
  const files = [...added, ...changed].sort((a, b) => rank(a) - rank(b));
  return files.map((file) => ({ ...file, ...(isRequestTest(file.path, nn) || isPageTest(file.path, nn) ? {} : { checks: undefined }) }));
}

/** @param {string} file @param {string} text @param {string[]} existing */
const ownImports = (file, text, existing) => relativeImports(text)
  .map((name) => path.posix.normalize(path.posix.join(path.posix.dirname(file), name))).filter((name) => existing.includes(name));

/**
 * The files that are there already, as entries of a plan: the checks and the repair loop find in them which test
 * belongs to which file.
 * @param {string[]} files own files of the project @param {KeptFeature[]} kept @param {string} projectDir
 * @returns {PlanFile[]}
 */
export function finishedFiles(files, kept, projectDir) {
  return files.filter((name) => /^(?:src|public|test)\//.test(name)).map((name) => {
    const text = /\.m?js$/.test(name) ? readProjectFile(projectDir, name) ?? '' : '';
    const feature = kept.find((one) => one.files.added.includes(name));
    const isTest = name.startsWith('test/');
    return {
      path: name, purpose: aboutFile(name, kept) || 'Part of a finished step.', kind: isTest ? 'test' : name.startsWith('public/') ? 'asset' : 'source',
      exports: isTest ? [] : exportSurface(text), approxLines: text.split('\n').length, covers: feature ? [feature.id] : [],
      dependsOn: isTest && feature ? feature.files.added.filter((other) => !other.startsWith('test/')) : isTest ? [] : ownImports(name, text, files),
    };
  });
}
