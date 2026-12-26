// @ts-check
/**
 * Which browser the tests of a project open its pages in. The builder looks for it itself, once, with the project's own
 * delivered code, before a model has written anything. A test that says "there is no browser" is not believed: any test
 * could say that.
 */
import fs from 'node:fs';
import { ForgeError } from '../core/errors.js';
import { resolveInside } from '../core/fsx.js';
import { runCommand } from '../core/proc.js';
import { safeJsonParse } from '../core/util.js';
import { trimLog } from '../llm/text.js';

/** What the driver of the web starter says when it skips a test (`NO_BROWSER_REASON` in its lib/browser-testing.js). */
export const NO_BROWSER_REASON = 'no Chrome, Edge or Chromium is installed';

/** Name of the check that stands for the pages when they could not be opened. It is never passed. */
export const PAGES_CHECK = 'pages in a browser';

/** Why it is skipped. A program that is there but does not start is no browser either. */
export const PAGES_NOT_TRIED = 'no Chrome, Edge or Chromium that starts was found on this computer';

const DRIVER = 'lib/browser-testing.js';
/** The driver gives up on the first program after 12 seconds and then tries no other. */
const LOOK_MS = 40_000;

// Started like the driver does it, because what is installed under such a name may be no more than a hint how to
// install the browser.
const LOOK = `
import { START_MS, findBrowsers, startBrowser } from './lib/browser-program.js';
let found = null;
const started = Date.now();
for (const program of findBrowsers()) {
  if (Date.now() - started > START_MS / 2) break;
  try {
    const { end } = await startBrowser(program);
    await end();
    found = program;
    break;
  } catch {}
}
console.log('@@BROWSER@@' + JSON.stringify({ found }));
`;

/**
 * Ask the project which browser its page tests would use.
 * @param {string} projectDir @param {AbortSignal} [signal]
 * @returns {Promise<string | null | undefined>} the program; null when there is none that starts; undefined when the
 *   project has no tests that open pages
 * @throws {ForgeError} when the project's own code cannot answer
 */
export async function findProjectBrowser(projectDir, signal) {
  if (!fs.existsSync(resolveInside(projectDir, DRIVER))) return undefined;
  const res = await runCommand({
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', LOOK],
    cwd: projectDir, timeoutMs: LOOK_MS, signal,
  });
  const answer = /** @type {{ found?: unknown }} */ (safeJsonParse(/@@BROWSER@@(.*)/.exec(res.stdout)?.[1] ?? '', {}));
  const { found } = answer;
  if (res.code !== 0 || (found !== null && typeof found !== 'string')) {
    const why = res.timedOut ? 'it did not answer in time' : trimLog(res.stderr || res.output, 500);
    throw new ForgeError(`The project could not say which browser its page tests use: ${why}`, { code: 'E_BROWSER' });
  }
  return found;
}

/**
 * Variables with which the tests come to the same answer as the builder.
 * @param {string | null | undefined} browser see `findProjectBrowser`
 * @returns {Record<string, string>}
 */
export function browserEnv(browser) {
  if (browser === undefined) return {};
  if (browser !== null) return { AUTOFORGE_BROWSER: browser, AUTOFORGE_BROWSER_SEARCH: 'off' };
  // Otherwise each test would try again to start what does not start, and skip with another reason.
  return { AUTOFORGE_BROWSER: '', CHROME_PATH: '', AUTOFORGE_BROWSER_SEARCH: 'off' };
}
