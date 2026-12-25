// @ts-check
/**
 * Public address for a site that runs on your own computer: `npm run tunnel`.
 *
 * Starts a Cloudflare "quick tunnel" (free, no account) to the running site, prints its https address and keeps it open
 * until Ctrl+C. Needs the program `cloudflared`; without it the way to install it is shown.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from '../src/env.js';
import { errorMessage } from '../src/util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOWNLOADS = 'https://developers.cloudflare.com/tunnel/downloads/';
const MAX_BUFFER = 64 * 1024;
const KILL_AFTER_MS = 10_000;

/**
 * Address of the tunnel in the output of cloudflared. `api.trycloudflare.com` is Cloudflare's own service, which
 * appears in error messages.
 * @param {string} output
 * @returns {string | null}
 */
export function findTunnelUrl(output) {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  const match = /https:\/\/(?!api\.)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com(?![a-z0-9.-])/i.exec(plain);
  return match ? match[0].toLowerCase() : null;
}

/**
 * @param {NodeJS.Platform} platform
 * @returns {string} how to get cloudflared, for people who have never done it
 */
export function installHelp(platform) {
  const steps = platform === 'win32' ? [
    'In a terminal:   winget install --id Cloudflare.cloudflared',
    'or download and open the 64-bit MSI installer:',
    '  https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.msi',
    'Then open a NEW terminal window, so that the program is found.',
  ] : platform === 'darwin' ? [
    'brew install cloudflared',
    '(brew is the Homebrew package manager, https://brew.sh)',
  ] : [
    'Debian, Ubuntu, Raspberry Pi OS:',
    '  sudo mkdir -p --mode=0755 /usr/share/keyrings',
    '  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \\',
    '    | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null',
    "  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \\",
    '    | sudo tee /etc/apt/sources.list.d/cloudflared.list',
    '  sudo apt-get update && sudo apt-get install cloudflared',
    'Other systems: https://pkg.cloudflare.com/',
  ];
  return [
    'The program "cloudflared" is not installed. It is free and made by Cloudflare.', '',
    ...steps.map((line) => `  ${line}`), '', `All downloads: ${DOWNLOADS}`,
    'Afterwards run "npm run tunnel" again.',
  ].join('\n');
}

/** @param {string} url @returns {string} what to do with the address */
export function tunnelHelp(url) {
  return `
  ==============================================================
   Your site is on the internet:

     ${url}

   Admin page: ${url}/admin/
  ==============================================================

  Two things to do now, so that links in messages work:
   1. In the file .env set
        PUBLIC_URL=${url}
        TRUST_PROXY=1
   2. Stop the site (Ctrl+C in ITS window) and start it again. Leave THIS window open.

  Good to know:
   - The address is new every time this command starts, and it works only while this window is open.
   - Quick tunnels are meant for trying things out. They carry no live event streams, so the chat checks for new
     messages every few seconds instead.
   - For an address that stays: a named Cloudflare Tunnel (free account and your own domain) or a hosting service.
     See docs/DEPLOY.md.

  Press Ctrl+C to close the tunnel.
`;
}

/** @param {string} [home] @returns {string | null} a configuration that makes quick tunnels fail */
export function conflictingConfig(home = os.homedir()) {
  const names = ['config.yml', 'config.yaml'].map((name) => path.join(home, '.cloudflared', name));
  return names.find((file) => fs.existsSync(file)) ?? null;
}

/**
 * Run cloudflared until it ends.
 * @param {object} options
 * @param {number} options.port
 * @param {(url: string) => void} options.onUrl        called once
 * @param {string} [options.command]
 * @param {string[]} [options.commandArgs]             placed before the real arguments (tests run a stand-in)
 * @param {(text: string) => void} [options.onOutput]  output of cloudflared
 * @returns {{ done: Promise<{ code: number | null, missing: boolean, output: string }>, stop: () => void }}
 */
export function runTunnel({ port, onUrl, command = 'cloudflared', commandArgs = [], onOutput = () => {} }) {
  const args = [...commandArgs, 'tunnel', '--url', `http://localhost:${port}`];
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  let found = false;
  /** @type {NodeJS.Timeout | undefined} */
  let killer;

  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (/** @type {string} */ chunk) => {
      onOutput(chunk);
      output = (output + chunk).slice(-MAX_BUFFER);
      // Only whole lines: the end of a chunk may cut the address in half.
      const url = found ? null : findTunnelUrl(output.slice(0, output.lastIndexOf('\n') + 1));
      if (url) {
        found = true;
        onUrl(url);
      }
    });
  }

  return {
    done: new Promise((resolve, reject) => {
      child.once('error', (/** @type {NodeJS.ErrnoException} */ err) => {
        clearTimeout(killer);
        if (err.code === 'ENOENT') resolve({ code: null, missing: true, output });
        else reject(err);
      });
      child.once('close', (code) => {
        clearTimeout(killer);
        resolve({ code, missing: false, output });
      });
    }),
    stop() {
      if (killer) return;
      child.kill('SIGTERM');
      killer = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
    },
  };
}

/** @param {number} port @returns {Promise<boolean>} */
async function siteAnswers(port) {
  try {
    const res = await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(3000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const { PORT } = loadEnv({ cwd: ROOT });
  if (!await siteAnswers(PORT)) {
    console.log(`Note: the site does not answer on port ${PORT} yet. Start it in another window: npm start\n`);
  }
  const config = conflictingConfig();
  if (config) {
    console.log(`Note: ${config} exists. Cloudflare does not support quick tunnels while it is there; rename it for\n`
      + 'the time being, or use the named tunnel it belongs to.\n');
  }

  console.log('Opening the tunnel …');
  let stopping = false;
  let shown = false;
  const tunnel = runTunnel({
    port: PORT,
    onUrl(url) {
      shown = true;
      console.log(tunnelHelp(url));
    },
  });
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    process.on(signal, () => {
      stopping = true;
      tunnel.stop();
    });
  }

  const { code, missing, output } = await tunnel.done;
  if (missing) {
    console.error(installHelp(process.platform));
    process.exitCode = 1;
  } else if (stopping) {
    console.log('The tunnel is closed.');
  } else {
    console.error(`${output.trim().split('\n').slice(-12).join('\n')}\n`);
    console.error(shown ? 'The tunnel was closed. Run "npm run tunnel" again; the address will be a new one.'
      : `The tunnel could not be opened (cloudflared ended with code ${code}). Check the internet connection.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(errorMessage(err));
    process.exitCode = 1;
  });
}
