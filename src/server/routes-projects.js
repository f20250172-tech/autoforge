// @ts-check
/**
 * Built projects: listing, looking at files, running, downloading, incorporating and removing them.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { BUILT_IN_ONE_PIECE } from '../builder/growth.js';
import { describeProjectFiles, packProject } from '../builder/projects.js';
import { MAX_WISH_CHARS, withoutSecrets } from '../builder/wish.js';
import { ConflictError, NotFoundError, PolicyError, ValidationError } from '../core/errors.js';
import { isProbablyBinary, removeDir, resolveInside } from '../core/fsx.js';
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { slugify } from '../core/util.js';
import { HANDLED, reportFailuresAs, requireText, strictObject } from './http.js';
import { toRunView } from './routes-runs.js';
import { titleFrom } from './title.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').Project} Project */

const INCORPORATE_SCHEMA = strictObject({ replace: { type: 'boolean' } });
/** A wish of the request that was not built: its place in `growth.unmet`, and what the person saw there. */
const UNMET = /** @type {const} */ ({ unmet: { type: 'integer', minimum: 0 }, quote: { type: 'string' } });
const STEP_SCHEMA = strictObject({ wish: { type: 'string' }, missing: { type: 'boolean' }, ...UNMET });
const STRIKE_SCHEMA = strictObject(UNMET, ['unmet']);
const CHECK_SCHEMA = strictObject({});

const LIVE = RUN_STATUSES.filter((s) => !(/** @type {readonly string[]} */ (TERMINAL_RUN_STATUSES).includes(s)));
const MAX_FILES = 2_000;
const MAX_FILE_BYTES = 400_000;

/** @param {Router} router @param {RouteDeps} deps */
export function registerProjectRoutes(router, { app }) {
  const { projects, processes, engine, capabilities, paths } = app.services;

  /** @param {string} id @returns {Project} */
  function need(id) {
    const project = projects.get(id);
    if (!project) throw new NotFoundError(`project ${id}`);
    return project;
  }

  /** @param {Project} project */
  const liveRuns = (project) => engine.listRuns({ projectId: project.id, status: LIVE, limit: 1 });

  /**
   * Steps and their checks work on projects that were built in steps, one run at a time. Nothing may be awaited between
   * this and the creation of the run.
   * @param {Project} project @returns {import('../types.js').ProjectGrowth}
   */
  function needGrowth(project) {
    if (project.status === 'archived') throw new ConflictError(`"${project.name}" was deleted from the list of projects.`);
    if (!fs.existsSync(project.dir)) throw filesAreGone(project);
    const [live] = liveRuns(project);
    if (live) {
      throw new ConflictError(
        `"${project.name}" is still being worked on. Wait until its run is finished, or cancel it first.`, { runId: live.id },
      );
    }
    if (!project.summary.growth) throw new ConflictError(BUILT_IN_ONE_PIECE);
    return project.summary.growth;
  }

  router.add('GET', '/api/projects', () => ({
    projects: projects.list().filter((project) => project.status !== 'archived').map((project) => {
      const { running, port, url } = processes.status(project.id);
      return { ...project, running: running ? { port, url } : null };
    }),
  }));

  router.add('GET', '/api/projects/:id', async ({ params }) => {
    const project = need(params.id);
    const [live] = liveRuns(project);
    return {
      project,
      ...(await projectFiles(project.dir)), // `leftOut`: what a download does not contain
      process: processes.status(project.id),
      runs: engine.listRuns({ projectId: project.id }).map(toRunView),
      // Of the run that works on it now: whoever says that a question will come must know which were asked already.
      questions: live ? engine.listHumanTasks({ runId: live.id }).map(({ id, title, status }) => ({ id, title, status })) : [],
    };
  });

  router.add('GET', '/api/projects/:id/file', async ({ params, query }) => {
    const project = need(params.id);
    const wanted = requireText(query.get('path'), 'path', 'Say which file to show (parameter "path").');
    const file = resolveProjectFile(project.dir, wanted);
    const shown = path.relative(path.resolve(project.dir), file).replaceAll(path.sep, '/');
    return { path: shown, ...(await readText(file)) };
  });

  router.add('POST', '/api/projects/:id/start', async ({ params }) => {
    const { port, url, pid } = await reportFailuresAs(409, () => processes.start(params.id));
    return { port, url, pid };
  });

  router.add('POST', '/api/projects/:id/stop', async ({ params }) => {
    await processes.stop(need(params.id).id);
    return { ok: true };
  });

  router.add('GET', '/api/projects/:id/download', async ({ req, res, params }) => {
    const project = need(params.id);
    if (!fs.existsSync(project.dir)) throw filesAreGone(project);
    const work = path.join(paths.tmpDir, `download-${randomBytes(8).toString('hex')}`);
    try {
      const zip = path.join(work, 'project.zip');
      const { bytes } = await packProject(project.dir, zip);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': bytes,
        'Content-Disposition': `attachment; filename="${slugify(project.slug, { fallback: 'project' })}.zip"`,
      });
      if (req.method === 'HEAD') res.end();
      else await pipeline(fs.createReadStream(zip), res);
    } finally {
      await removeDir(work);
    }
    return HANDLED;
  });

  router.add('POST', '/api/projects/:id/incorporate', async ({ params, stopSignal, json }) => {
    // `replace`: the person confirmed that a capability of the same name from somewhere else may be replaced.
    const { replace } = await json(INCORPORATE_SCHEMA, 'request');
    const project = need(params.id);
    if (!fs.existsSync(project.dir)) throw filesAreGone(project);
    if (!fs.existsSync(path.join(project.dir, 'capability.json'))) {
      throw new ValidationError(
        `"${project.name}" cannot be added to AutoForge: it was not built as a capability (it has no capability.json). `
          + 'Ask for a new build of the kind "capability".',
      );
    }
    const origin = { projectId: project.id };
    return {
      capability: await capabilities.installFromDir(project.dir, { origin, signal: stopSignal, replace: replace === true }),
    };
  });

  router.add('POST', '/api/projects/:id/steps', async ({ params, json }) => {
    const { wish, missing, unmet, quote } = checkStep(await json(STEP_SCHEMA, 'step'));
    const project = need(params.id);
    const growth = needGrowth(project);
    const wanted = unmet === undefined ? '' : needUnmet(project, growth, unmet, quote);
    if (missing && growth.features.every(({ state }) => state === 'kept')) {
      throw new ConflictError(`Nothing is missing in "${project.name}": every feature that was asked for is in it.`);
    }
    // The words go with the place, so that the builder notices as well when the list is another one.
    const step = missing ? { missing } : unmet !== undefined ? { unmet, wish: withoutSecrets(wanted) } : { wish };
    const run = engine.createRun({
      kind: 'build',
      title: `${project.name}: ${missing ? 'build what is missing' : titleFrom(withoutSecrets(wanted) || wish)}`,
      input: { step: { project: project.id, ...step } },
      projectId: project.id,
    });
    return { run: toRunView(run) };
  });

  router.add('POST', '/api/projects/:id/steps/strike', async ({ params, json }) => {
    const { unmet, quote } = await json(STRIKE_SCHEMA, 'wish to strike');
    const project = need(params.id);
    const struck = needUnmet(project, needGrowth(project), unmet, quote);
    // The words go with the place here as well: a run that is retried later must not strike another wish.
    const words = withoutSecrets(struck);
    const run = engine.createRun({
      kind: 'build', title: `${project.name}: not needed: ${titleFrom(words)}`, input: { strike: { project: project.id, unmet, quote: words } }, projectId: project.id,
    });
    return { run: toRunView(run) };
  });

  router.add('POST', '/api/projects/:id/check', async ({ params, json }) => {
    await json(CHECK_SCHEMA, 'check');
    const project = need(params.id);
    needGrowth(project);
    const run = engine.createRun({
      kind: 'build', title: `${project.name}: check again`, input: { check: { project: project.id } }, projectId: project.id,
    });
    return { run: toRunView(run) };
  });

  router.add('DELETE', '/api/projects/:id', async ({ params, query }) => {
    const project = need(params.id);
    // A run that goes on would create the folder again.
    const [live] = liveRuns(project);
    if (live) throw new ConflictError(`"${project.name}" is still being worked on. Cancel its run first.`, { runId: live.id });
    await processes.stop(project.id); // Windows cannot delete the files of a running program
    // `message` says what happened to the files and where they are, so that nobody believes passwords to be gone.
    const { filesDeleted, dir, message } = projects.archive(project.id, { deleteFiles: query.get('files') === '1' });
    return { ok: true, filesDeleted, dir, message };
  });
}

/**
 * A step is one wish, everything that is missing, or one wish of the request that was not built.
 * @param {{ wish?: string, missing?: boolean, unmet?: number, quote?: string }} body
 * @returns {{ wish: string, missing: boolean, unmet?: number, quote?: string }}
 */
function checkStep({ wish, missing = false, unmet, quote }) {
  const extra = missing && wish !== undefined ? 'missing' : unmet !== undefined && (missing || wish !== undefined) ? 'unmet' : '';
  if (extra) {
    throw new ValidationError('Send exactly one of "wish", "missing" and "unmet".', [{ path: extra, message: 'must not be sent together with another one' }]);
  }
  if (quote !== undefined && unmet === undefined) {
    throw new ValidationError('"quote" says which wish "unmet" means, so it needs "unmet".', [{ path: 'quote', message: 'needs "unmet"' }]);
  }
  if (missing || unmet !== undefined) return { wish: '', missing, unmet, quote };
  const text = requireText(wish, 'wish', 'Say what should be added.');
  if (text.length > MAX_WISH_CHARS) {
    throw new ValidationError(`The wish is too long: ${text.length} characters. Describe one step in at most ${MAX_WISH_CHARS}.`, [
      { path: 'wish', message: `must have at most ${MAX_WISH_CHARS} characters` },
    ]);
  }
  return { wish: withoutSecrets(text), missing }; // a run keeps its input and its title for good
}

/**
 * @param {Project} project @param {import('../types.js').ProjectGrowth} growth
 * @param {number} unmet a place in the list @param {string} [quote] what the person saw at that place
 * @returns {string} the wish, in the words of the request
 */
function needUnmet(project, growth, unmet, quote) {
  const entry = (growth.unmet ?? [])[unmet]; // projects from before that list have none
  if (entry && (quote === undefined || quote === entry.quote)) return entry.quote;
  throw new ConflictError(`The wishes of "${project.name}" that were not built have changed since. Look at the list again.`);
}

/** @param {Project} project */
function filesAreGone(project) {
  return new NotFoundError(`the files of "${project.name}". They were deleted or moved`, { projectId: project.id });
}

/** @param {string} dir @returns {Promise<{ files: string[], leftOut: string[] }>} empty when the directory is gone */
async function projectFiles(dir) {
  try {
    return await describeProjectFiles(dir, { maxFiles: MAX_FILES });
  } catch (err) {
    if (err instanceof NotFoundError) return { files: [], leftOut: [] };
    throw err;
  }
}

/** @param {string} dir @param {string} rel @returns {string} */
function resolveProjectFile(dir, rel) {
  try {
    return resolveInside(dir, rel);
  } catch (err) {
    if (!(err instanceof PolicyError)) throw err;
    throw new ValidationError(err.message, [{ path: 'path', message: 'must stay inside the project' }]);
  }
}

/**
 * @param {string} file
 * @returns {Promise<{ content: string, truncated: boolean }>}
 */
async function readText(file) {
  const stat = await fsp.stat(file).catch((err) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw new NotFoundError(`file ${path.basename(file)}`);
    throw err;
  });
  // Checked before opening: opening a named pipe would wait for ever.
  if (!stat.isFile()) throw new ValidationError(`${path.basename(file)} is not a file.`);
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of fs.createReadStream(file, { end: MAX_FILE_BYTES })) chunks.push(chunk); // one byte more
  const data = Buffer.concat(chunks);
  if (isProbablyBinary(data)) {
    throw new ValidationError(`${path.basename(file)} is not a text file. Download the project to open it.`);
  }
  const truncated = data.length > MAX_FILE_BYTES;
  // The decoder holds back a character that the cut has split.
  return { content: new StringDecoder('utf8').write(data.subarray(0, MAX_FILE_BYTES)), truncated };
}
