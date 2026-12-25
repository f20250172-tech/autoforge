// @ts-check
/** A real dashboard server on a free port, on top of a real app with a scripted model. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../../src/app.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { createServer } from '../../../src/server/server.js';
import { makeTempDir, removeTempDir } from '../../helpers/tmp.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A logger that remembers its lines. */
function createMemoryLogger() {
  /** @type {string[]} */
  const lines = [];
  /** @param {string} level @returns {(message: string) => void} */
  const at = (level) => (message) => void lines.push(`${level}: ${message}`);
  /** @type {import('../../../src/types.js').Logger & { lines: string[] }} */
  const logger = {
    debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => logger, lines,
  };
  return logger;
}

/**
 * @typedef {{ status: number, headers: http.IncomingHttpHeaders, text: string, buffer: Buffer, json: any }} Reply
 */

/**
 * One request exactly as given: unlike fetch, neither the path nor any header is tidied up.
 * @param {number} port
 * @param {{ method?: string, path?: string, headers?: http.OutgoingHttpHeaders, body?: string | Buffer }} options
 * @returns {Promise<Reply>}
 */
export function rawRequest(port, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    // Node frames a body by itself only for some methods.
    const framed = body === undefined || 'Transfer-Encoding' in headers
      ? headers : { 'Content-Length': Buffer.byteLength(body), ...headers };
    const options = { host: '127.0.0.1', port, method, path: target, headers: framed, agent: false };
    const req = http.request(options, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        const isJson = String(res.headers['content-type']).startsWith('application/json');
        const json = isJson && text !== '' ? JSON.parse(text) : undefined;
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, buffer, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * @param {import('node:test').TestContext} t everything is closed and deleted when it ends
 * @param {Parameters<typeof createServer>[1]} [options]
 */
export async function startWorld(t, options = {}) {
  const home = makeTempDir();
  const llm = createMockLlm();
  const logger = createMemoryLogger();
  const app = await createApp({
    home, root: ROOT, llm, logger, loadCapabilities: false, logToConsole: false,
    env: { FORGE_PROJECTS: path.join(home, 'projects') },
  });
  const { services } = app;
  // The real dashboard is somebody else's work in progress; a private one makes the tests independent of it.
  services.paths.uiDir = path.join(home, 'ui');
  fs.mkdirSync(path.join(home, 'ui', 'js'), { recursive: true });
  fs.writeFileSync(path.join(home, 'ui', 'index.html'), '<!DOCTYPE html><title>Test dashboard</title>');
  fs.writeFileSync(path.join(home, 'ui', 'js', 'app.js'), 'export const ok = true;\n');

  const server = createServer(app, { port: 0, ...options });
  t.after(async () => {
    await server.stop();
    await app.close();
    removeTempDir(home);
  });
  const { port, url, token, link } = await server.start();

  /** @param {string} method @param {string} target @param {unknown} [body] sent as JSON unless it is a string */
  const api = (method, target, body) => rawRequest(port, {
    method,
    path: target,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });

  /**
   * A project with files, as a build leaves it behind.
   * @param {Record<string, string | Buffer>} files @param {import('../../../src/types.js').ProjectSummary} [summary]
   */
  function addProject(files, summary) {
    const project = services.projects.create({ name: 'Shop Page', kind: 'app', request: 'a shop page' });
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(project.dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    return services.projects.update(project.id, { status: 'verified', summary: summary ?? {} });
  }

  return { home, app, services, llm, logger, server, port, url, token, link, api, addProject };
}

/**
 * Wait for something that happens outside this process or in another turn of the event loop.
 * @param {() => boolean} condition @param {string} what
 */
export async function until(condition, what) {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
