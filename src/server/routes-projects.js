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
import { describeProjectFiles, packProject } from '../builder/projects.js';
import { ConflictError, NotFoundError, PolicyError, ValidationError } from '../core/errors.js';
import { isProbablyBinary, removeDir, resolveInside } from '../core/fsx.js';
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { slugify } from '../core/util.js';
import { HANDLED, reportFailuresAs, requireText, strictObject } from './http.js';
import { toRunView } from './routes-runs.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').Project} Project */

const INCORPORATE_SCHEMA = strictObject({ replace: { type: 'boolean' } });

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

  router.add('GET', '/api/projects', () => ({
    projects: projects.list().filter((project) => project.status !== 'archived').map((project) => {
      const { running, port, url } = processes.status(project.id);
      return { ...project, running: running ? { port, url } : null };
    }),
  }));

  router.add('GET', '/api/projects/:id', async ({ params }) => {
    const project = need(params.id);
    return {
      project,
      ...(await projectFiles(project.dir)), // `leftOut`: what a download does not contain
      process: processes.status(project.id),
      runs: engine.listRuns({ projectId: project.id }).map(toRunView),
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

  router.add('DELETE', '/api/projects/:id', async ({ params, query }) => {
    const project = need(params.id);
    // A run that goes on would create the folder again.
    const [live] = engine.listRuns({ projectId: project.id, status: LIVE, limit: 1 });
    if (live) throw new ConflictError(`"${project.name}" is still being worked on. Cancel its run first.`, { runId: live.id });
    await processes.stop(project.id); // Windows cannot delete the files of a running program
    // `message` says what happened to the files and where they are, so that nobody believes passwords to be gone.
    const { filesDeleted, dir, message } = projects.archive(project.id, { deleteFiles: query.get('files') === '1' });
    return { ok: true, filesDeleted, dir, message };
  });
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
