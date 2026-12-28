// @ts-check
/**
 * Entry point: `node server.js`. Loads `.env` and site.config.json, starts the site and shuts it down cleanly.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';
import { loadEnv } from './src/env.js';
import { createLogger } from './src/log.js';
import { ConfigError, errorMessage } from './src/util.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * @param {unknown} err
 * @param {{ PORT: number, HOST: string } | null} env
 * @returns {string} what happened and what to do
 */
function explain(err, env) {
  const { code, syscall } = /** @type {NodeJS.ErrnoException} */ (err) ?? {};
  if (err instanceof ConfigError) return err.message;
  if (code === 'EADDRINUSE') {
    return `Port ${env?.PORT} is already in use. Stop the other program, or set another PORT in the .env file.`;
  }
  if (code === 'EACCES' && syscall === 'listen') {
    return `This account may not use port ${env?.PORT}. Set PORT to a number above 1024 in the .env file.`;
  }
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND') {
    return `The address HOST=${env?.HOST} does not belong to this computer.`;
  }
  return errorMessage(err);
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 23 || (major === 22 && minor < 16)) {
    throw new ConfigError(`Node.js 22.16 or newer is needed; this is ${process.versions.node}. See https://nodejs.org`);
  }

  const log = createLogger();
  /** @type {Readonly<import('./src/env.js').Env> | null} */
  let env = null;
  /** @type {import('./src/app.js').App | null} */
  let app = null;
  let stopping = false;

  /** @param {string} reason @param {number} exitCode */
  const shutDown = async (reason, exitCode) => {
    if (stopping) process.exit(exitCode || 1); // asked twice: do not wait any longer
    stopping = true;
    log.info(`Stopping (${reason})`);
    try {
      await app?.stop();
    } catch (err) {
      log.error('Could not stop cleanly', { err });
      process.exit(1);
    }
    process.exit(exitCode);
  };

  // Installed before anything is started, so a service manager that changes its mind early also gets a clean stop.
  /** @type {NodeJS.Signals[]} */
  const signals = ['SIGINT', 'SIGTERM'];
  // Windows sends these when the console window is closed. Elsewhere SIGHUP must keep its default, so `nohup` works.
  if (process.platform === 'win32') signals.push('SIGHUP', 'SIGBREAK');
  for (const signal of signals) process.on(signal, () => void shutDown(signal, 0));
  // Process managers that cannot send signals (pm2 on Windows) ask this way.
  process.on('message', (message) => {
    if (message === 'shutdown') void shutDown('shutdown message', 0);
  });
  process.on('unhandledRejection', (err) => log.error('Unhandled promise rejection', { err }));
  process.on('uncaughtException', (err) => {
    // The state is unknown now: stop, and let the service manager start a fresh process.
    log.error('Unexpected error', { err });
    void shutDown('unexpected error', 1);
  });

  try {
    env = loadEnv({ cwd: ROOT });
    app = await createApp({ env, logger: log });

    const account = app.takeGeneratedAdmin();
    if (account) {
      // Printed before listening: when the port is taken the account exists already and would not be shown again.
      console.log(`
  Admin account created. This password is shown only once:
    user name: ${account.username}
    password:  ${account.password}
  Lost it? Run: npm run set-password
`);
    }
    const { url } = await app.start();
    console.log(`Site:  ${url}\nAdmin: ${url}/admin/\nPress Ctrl+C to stop.`);
  } catch (err) {
    if (stopping) return; // interrupted by a signal; shutDown() ends the process
    console.error(`Could not start: ${explain(err, env)}`);
    process.exitCode = 1;
    await app?.stop();
  }
}

main().catch((err) => {
  console.error(`Could not start: ${errorMessage(err)}`);
  process.exitCode = 1;
});
