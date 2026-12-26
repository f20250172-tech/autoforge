// @ts-check
/**
 * Finds, starts and ends a browser that is installed on this computer, for lib/browser-testing.js. Nothing is ever
 * downloaded. The browser runs without a window, in a profile folder of its own that is removed afterwards.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ address: string, exited: Promise<void>, end: (asked?: boolean) => Promise<void> }} RunningBrowser */

/** Name the program in one of these; the first that exists is used. */
const NAMED_IN = ['AUTOFORGE_BROWSER', 'CHROME_PATH'];
/** With the value `off` only the two variables above are used, and the usual places are not searched. */
const SEARCH = 'AUTOFORGE_BROWSER_SEARCH';
/** A cold start on a busy computer takes some seconds. */
export const START_MS = 12_000;
const END_MS = 2000;

const ON_WINDOWS = [
  ['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ['Chromium', 'Application', 'chrome.exe'], ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
];
const ON_MACOS = ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Brave Browser'];
const ON_LINUX = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge',
  'microsoft-edge-stable', 'brave-browser'];

/** @param {string} file */
const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;

/** @param {string} dir @returns {string[]} the Chromium programs that Playwright has downloaded, the newest first */
function downloadedByPlaywright(dir) {
  const number = (/** @type {string} */ name) => Number(name.replace(/^\D+/, ''));
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // there is no such folder
  }
  return names.filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => number(b) - number(a))
    .flatMap((name) => ['chrome-linux64', 'chrome-linux'].map((folder) => path.join(dir, name, folder, 'chrome')));
}

/**
 * Every browser that is installed, the preferred one first.
 * @param {{ env?: Env, platform?: string, exists?: (file: string) => boolean }} [options] replaced in tests
 * @returns {string[]}
 */
export function findBrowsers({ env = process.env, platform = process.platform, exists = isFile } = {}) {
  const named = NAMED_IN.map((name) => env[name] ?? '').filter((file) => file !== '');
  /** @type {string[]} */
  const usual = [];
  if (platform === 'win32') {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]) {
      if (base) usual.push(...ON_WINDOWS.map((parts) => path.win32.join(base, ...parts)));
    }
  } else if (platform === 'darwin') {
    usual.push(...ON_MACOS.map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`));
  } else {
    const folders = [...(env.PATH ?? '').split(':').filter((folder) => folder.startsWith('/')), '/snap/bin'];
    usual.push(...ON_LINUX.flatMap((name) => folders.map((folder) => path.posix.join(folder, name))));
    if (env.PLAYWRIGHT_BROWSERS_PATH) usual.push(...downloadedByPlaywright(env.PLAYWRIGHT_BROWSERS_PATH));
    usual.push(...downloadedByPlaywright(path.join(env.HOME || os.homedir(), '.cache', 'ms-playwright')));
  }
  const searched = String(env[SEARCH] ?? '').toLowerCase() === 'off' ? named : [...named, ...usual];
  return [...new Set(searched)].filter(exists);
}

/** @param {string} profile */
const argumentsFor = (profile) => [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-default-apps',
  '--disable-background-networking', '--disable-component-update', '--metrics-recording-only', '--mute-audio',
  '--password-store=basic', '--use-mock-keychain', '--lang=en-US', '--window-size=1280,900',
  // Only the service under test is reached: no proxy, and no name of the internet leads anywhere.
  '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  ...(process.platform === 'linux' ? ['--disable-dev-shm-usage'] : []), // it is too small in many containers
  // Chromium refuses to start its sandbox for root. For everybody else the sandbox stays on.
  ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
  'about:blank',
];

/** What has to be ended when this process is interrupted. @type {Set<() => void>} */
const running = new Set();
const endAll = () => {
  for (const end of running) end();
  running.clear();
};
/** @type {NodeJS.Signals[]} */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const onSignal = (/** @type {NodeJS.Signals} */ signal) => {
  endAll();
  watch(false);
  process.kill(process.pid, signal); // now it does what it does without this module
};
/** @param {boolean} on */
function watch(on) {
  const change = on ? 'on' : 'off';
  process[change]('exit', endAll);
  for (const signal of SIGNALS) process[change](signal, onSignal);
}

/**
 * @param {string} program
 * @returns {Promise<RunningBrowser>} `address`: of the DevTools protocol; `end` never rejects;
 *   `asked`: the browser was told to end over that protocol
 * @throws {Error} when the program does not start, with what it printed
 */
export async function startBrowser(program) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-test-'));
  // Windows keeps files locked for a moment, and the helpers of a killed browser write for a moment.
  const removeProfile = (maxRetries = 10) => {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries, retryDelay: 50 });
    } catch { /* a folder left among the temporary files must not fail a test */ }
  };
  // Not detached: whoever ends the whole group of this process, as Ctrl+C does, ends the browser too.
  const child = spawn(program, argumentsFor(profile), {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
    // On Linux it makes a second folder for a socket, which would stay behind when it is killed. The address of a
    // socket cannot be long.
    env: process.platform === 'linux' && profile.length < 50 ? { ...process.env, TMPDIR: profile } : process.env,
  });
  let printed = '';
  let gone = false;
  child.stderr.setEncoding('utf8').on('data', (text) => { printed = (printed + text).slice(-20_000); });
  /** @type {Promise<void>} */
  const exited = new Promise((resolve) => {
    const done = () => { gone = true; resolve(); };
    child.once('exit', done).once('error', (err) => { printed += err.message; done(); });
  });
  const kill = () => {
    if (gone || child.pid === undefined) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else child.kill('SIGKILL');
  };
  /** While this process is ending, nothing can be awaited. */
  const endNow = () => {
    kill();
    const cell = new Int32Array(new SharedArrayBuffer(4));
    // The helpers of the browser end a moment after it, and write the folder again until then.
    for (let quiet = 0, tries = 0; quiet < 3 && tries < 40; tries++) {
      quiet = fs.existsSync(profile) ? 0 : quiet + 1;
      removeProfile(0);
      Atomics.wait(cell, 0, 0, 25);
    }
  };
  if (running.size === 0) watch(true);
  running.add(endNow);

  const end = async (asked = false) => {
    if (asked) await atMost(END_MS, exited);
    kill(); // it was not asked, or it hangs
    await atMost(END_MS, exited);
    child.stderr.destroy();
    child.unref();
    // As in endNow: the helpers end a moment later.
    removeProfile();
    for (let quiet = 0, tries = 0; quiet < 3 && tries < 40; tries++) {
      await pause(25);
      quiet = fs.existsSync(profile) ? 0 : quiet + 1;
      removeProfile(0);
    }
    if (running.delete(endNow) && running.size === 0) watch(false);
  };

  const address = () => {
    const said = /DevTools listening on (ws:\/\/\S+)/.exec(printed)?.[1];
    if (said) return said;
    try {
      const [port, target] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
      return port && target ? `ws://127.0.0.1:${port}${target}` : '';
    } catch {
      return ''; // not written yet
    }
  };
  const deadline = Date.now() + START_MS;
  while (!gone && Date.now() < deadline) {
    const found = address();
    if (found) return { address: found, exited, end };
    await pause(10);
  }
  const why = gone ? 'it ended at once' : `it was not ready after ${START_MS / 1000} seconds`;
  kill();
  await end();
  throw new Error(`${program}: ${why}. ${printed.trim().split('\n').slice(-3).join(' ').slice(0, 400)}`.trim());
}

/** Wait for `what`, but not longer. @param {number} ms @param {Promise<void>} what @returns {Promise<void>} */
const atMost = (ms, what) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  void what.then(() => { clearTimeout(timer); resolve(); });
});

/** @param {number} ms @returns {Promise<void>} */
export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
