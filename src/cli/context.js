// @ts-check
/**
 * What a command gets to work with: parsed arguments, output, the opened app, prompts and Ctrl+C. Created by
 * `main` for one invocation and closed by it afterwards.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolvePaths } from '../core/paths.js';
import { safeJsonParse } from '../core/util.js';
import { createPrompter } from './prompt.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('./args.js').FlagValues} FlagValues */
/** @typedef {import('./output.js').OutStream} OutStream */
/** @typedef {import('./output.js').Output} Output */

/**
 * @typedef {object} Io
 * @property {OutStream} stdout
 * @property {OutStream} stderr
 * @property {NodeJS.ReadableStream & { isTTY?: boolean }} stdin
 * @property {Record<string, string | undefined>} env
 * @property {string} cwd
 * @property {string} [program] how this program is called, for hints; default `forge`
 */

/**
 * @typedef {object} DashboardServer
 * @property {() => Promise<{ url: string, port: number, token: string, link: string }>} start
 * @property {() => Promise<void>} stop
 */

/**
 * Replaceable parts, for tests.
 * @typedef {object} CliDeps
 * @property {typeof import('../app.js').createApp} [createApp]
 * @property {(app: App, options?: { port?: number }) => DashboardServer} [createServer]
 * @property {() => number} [now]
 * @property {string} [root] install directory
 * @property {number} [pollMs]
 * @property {Pick<NodeJS.EventEmitter, 'on' | 'off'>} [signals] source of SIGINT and SIGTERM
 * @property {(code: number) => void} [exit]
 * @property {(link: string) => Promise<boolean>} [openLink]
 * @property {number} [shutdownMs]
 */

/** @typedef {ReturnType<typeof createContext>} CommandContext */

/**
 * @typedef {object} Command
 * @property {string} name one or two words
 * @property {string} summary
 * @property {string} [details]
 * @property {import('./args.js').PositionalSpec[]} [positionals]
 * @property {import('./args.js').FlagSpecs} [flags]
 * @property {string[]} examples
 * @property {(ctx: CommandContext) => Promise<number>} run returns the exit code
 */

/**
 * SIGHUP is only handled on Windows (closing the console window); elsewhere a handler would defeat `nohup`.
 * @type {NodeJS.Signals[]}
 */
const STOP_SIGNALS = process.platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] : ['SIGINT', 'SIGTERM'];

/** @returns {string} the version of this installation */
export function readVersion() {
  const text = fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
  return String(safeJsonParse(text, /** @type {any} */ ({})).version ?? 'unknown');
}

/**
 * @param {{ io: Io, deps: CliDeps, out: Output, flags: FlagValues, args: Record<string, string | undefined> }} options
 */
export function createContext({ io, deps, out, flags, args }) {
  const program = io.program ?? 'forge';
  const home = flags.home === undefined ? undefined : path.resolve(io.cwd, flags.home);
  const paths = resolvePaths({ root: deps.root, home, env: io.env });
  const interrupt = new AbortController();
  const signals = deps.signals ?? process;
  /** @type {import('./prompt.js').Prompter | null} */
  let prompter = null;
  /** @type {App | null} */
  let app = null;
  let listening = false;

  function onStop() {
    // The second Ctrl+C: whatever is still being tidied up takes too long.
    if (interrupt.signal.aborted) (deps.exit ?? process.exit)(130);
    interrupt.abort();
  }

  return {
    io,
    deps,
    out,
    flags,
    args,
    env: io.env,
    cwd: io.cwd,
    paths,
    pollMs: deps.pollMs ?? 1_000,
    now: deps.now ?? Date.now,
    /** Whether questions can be asked in this terminal. */
    canPrompt: io.stdin.isTTY === true && !out.isJson,

    /** A command to show to the person, spelled the way they call this program. @param {string} text without `forge` */
    cmd: (text) => `${program} ${text}`,

    /** From now on, Ctrl+C aborts the returned signal instead of ending the process. */
    interruptible() {
      if (!listening) for (const name of STOP_SIGNALS) signals.on(name, onStop);
      listening = true;
      return interrupt.signal;
    },

    prompter() {
      // Questions go where they can be seen when only the results are redirected.
      const stdout = out.isJson || (io.stdin.isTTY === true && io.stdout.isTTY === false) ? io.stderr : io.stdout;
      prompter ??= createPrompter({ stdin: io.stdin, stdout, onInterrupt: onStop, signal: interrupt.signal });
      return prompter;
    },

    /**
     * Open the app; it is closed when the command ends.
     * @param {{ capabilities?: boolean, logger?: import('../types.js').Logger }} [options] `capabilities`: also load
     *   the installed tools, which takes a moment
     * @returns {Promise<App>}
     */
    async openApp(options = {}) {
      if (app) return app;
      const create = deps.createApp ?? (await import('../app.js')).createApp;
      app = await create({
        root: deps.root,
        home,
        env: io.env,
        loadCapabilities: options.capabilities === true,
        logToConsole: flags.debug === true,
        ...(options.logger ? { logger: options.logger } : {}),
      });
      return app;
    },

    /** Leave the app as it is: closing it hangs, and the process is about to end. */
    abandonApp() {
      app = null;
    },

    /** Called by `main` when the command has ended. */
    async close() {
      try {
        prompter?.close();
        await app?.close();
      } finally {
        if (listening) for (const name of STOP_SIGNALS) signals.off(name, onStop);
      }
    },
  };
}
