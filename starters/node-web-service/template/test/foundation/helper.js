// @ts-check
/** The tests in this folder check the foundation in lib/ alone; they know nothing about the project. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createService } from '../../lib/service.js';
import { startTestService } from '../../lib/testing.js';

/** @param {import('node:test').TestContext} t @returns {string} an empty folder that is removed after the test */
export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/**
 * A running service with sign-in and only the routes that `setup` adds.
 * @param {import('node:test').TestContext} t
 * @param {(service: import('../../lib/service.js').Service) => void} [setup]
 * @param {Partial<Parameters<typeof createService>[0]> & Parameters<typeof startTestService>[1]} [options]
 */
export async function start(t, setup = () => {}, options = {}) {
  const { migrations, admin = true, publicDir = path.join(os.tmpdir(), 'no-such-folder'), ...rest } = options;
  const site = await startTestService(({ dataDir, env }) => {
    const service = createService({ dataDir, env, migrations, admin, publicDir });
    setup(service);
    return service.server;
  }, { quiet: true, ...rest });
  t.after(site.close);
  return site;
}

/** Sign in with a chosen address and browser. @param {Awaited<ReturnType<typeof start>>} site */
export const signIn = async (site, password = site.adminPassword, options = {}) => (
  site.request('POST', '/api/admin/login', { body: { password }, ...options }));
