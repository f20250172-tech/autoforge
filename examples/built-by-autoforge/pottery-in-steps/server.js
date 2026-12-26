// @ts-check
/** Starts the service: `node server.js`. The settings are explained in .env.example. */
import http from 'node:http';
import path from 'node:path';
import { closeServer } from './lib/service.js';
import { readEnvironment, readSettings } from './lib/settings.js';
import { createApp } from './src/app.js';

const ROOT = import.meta.dirname;

/** @type {{ port: number, host: string } | undefined} */
let settings;

/** @param {any} err @returns {string} what happened and what to do */
function explain(err) {
  const { code, syscall } = err ?? {};
  if (code === 'EADDRINUSE') return `Port ${settings?.port} is in use. Stop the other program or set another PORT.`;
  if (code === 'EACCES' && syscall === 'listen') return `Port ${settings?.port} is not allowed. Set a PORT above 1024.`;
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND') return `HOST=${settings?.host} is no address of this computer.`;
  return err instanceof Error ? err.message : String(err);
}

/** @type {import('node:http').Server | undefined} */
let server;
let stopping = false;

/** @param {string} reason @param {number} exitCode */
async function stop(reason, exitCode) {
  if (stopping) process.exit(exitCode || 1); // asked twice: do not wait
  stopping = true;
  console.log(`Stopping (${reason})`);
  if (server) await closeServer(server);
  process.exit(exitCode);
}

for (const signal of ['SIGINT', 'SIGTERM', ...(process.platform === 'win32' ? ['SIGHUP', 'SIGBREAK'] : [])]) {
  process.on(signal, () => void stop(signal, 0));
}
process.on('unhandledRejection', (err) => console.error('A background task failed:', err));
process.on('uncaughtException', (err) => {
  console.error('Unexpected error:', err);
  void stop('unexpected error', 1); // nobody knows what is broken now; a service manager starts it afresh
});

try {
  const env = readEnvironment(ROOT);
  const { port, host, dataDir } = readSettings(env);
  settings = { port, host };
  const app = await createApp({ dataDir: path.resolve(ROOT, dataDir), env });
  if (!(app instanceof http.Server)) throw new Error('createApp in src/app.js must return service.server.');
  server = app;
  await new Promise((resolve, reject) => {
    app.once('error', reject).listen({ port, host }, () => resolve(undefined));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (app.address());
  const shown = ['0.0.0.0', '::'].includes(host) ? 'localhost' : host.includes(':') ? `[${host}]` : host;
  console.log(`Running at http://${shown}:${address.port}`);
} catch (err) {
  console.error(`Could not start: ${explain(err)}`);
  if (server) await closeServer(server);
  process.exitCode = 1;
}
