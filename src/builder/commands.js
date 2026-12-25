// @ts-check
/**
 * Taking the commands of a blueprint apart. `npm test`, `npm run <script>` and `node --run <script>` are looked up in
 * package.json and become a list of single commands in their order, with `pre…` and `post…` scripts where npm runs
 * them. That way the test runs among them can be guarded, because an exit code of 0 says nothing about how many tests
 * ran, and a build step still comes before the tests that need it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { which } from '../core/proc.js';
import { isPlainObject, safeJsonParse } from '../core/util.js';

/**
 * One command. `test`: `args` are arguments for node with a plain `--test`.
 * @typedef {{ kind: 'test', args: string[], env: Record<string, string> }
 *   | { kind: 'run', cmd: string, args: string[], env: Record<string, string> }} Step
 */
/** @typedef {{ words: string[], env: Record<string, string>, hasPattern: boolean }} ScriptCommand `hasPattern`: an unquoted `*` that a shell would replace */

const NODE = /^(?:.*[\\/])?node(?:\.exe)?$/i;
const PACKAGE_RUNNER = /^(?:.*[\\/])?(?:npm|pnpm|yarn)(?:\.cmd|\.exe)?$/i;
/** These change the shell itself, or are not a program everywhere. */
const SHELL_WORD = /^(?:cd|export|set|unset|source|\.|exit|eval|exec|if|for|while|case|true|false|test|\[|echo|alias|trap|wait|umask|read|type|command|!)$/;
const MAX_DEPTH = 5;
/** Options of node whose value may be the next argument. */
const TAKES_VALUE = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--env-file',
  '--env-file-if-exists', '--input-type', '--test-name-pattern', '--test-skip-pattern', '--test-reporter',
  '--test-reporter-destination', '--test-concurrency', '--test-timeout', '--test-shard', '--test-coverage-include',
  '--test-coverage-exclude', '--watch-path', '--title', '--max-old-space-size', '--disable-warning', '--stack-trace-limit',
]);

/**
 * @param {string} projectDir
 * @param {{ cmd: string, args: string[], env?: Record<string, string> }} command
 * @returns {Step[] | null} null when it is not certain what a script does without a shell: then the command itself has
 *   to run as it is written
 */
export function resolveCommand(projectDir, command) {
  const pkg = safeJsonParse(readText(path.join(projectDir, 'package.json')), {});
  const scripts = isPlainObject(pkg) && isPlainObject(pkg.scripts) ? /** @type {Record<string, unknown>} */ (pkg.scripts) : {};
  const text = (/** @type {unknown} */ value) => (typeof value === 'string' ? value : '');
  /** What npm tells a script. @type {Record<string, string>} */
  const npmEnv = {
    npm_package_name: isPlainObject(pkg) ? text(pkg.name) : '', npm_package_version: isPlainObject(pkg) ? text(pkg.version) : '', npm_package_json: path.join(path.resolve(projectDir), 'package.json'),
    PATH: [path.join(path.resolve(projectDir), 'node_modules', '.bin'), process.env.PATH ?? ''].join(path.delimiter),
  };

  /**
   * @param {string} name @param {string[]} extra @param {boolean} hooks @param {Record<string, string>} env @param {number} depth
   * @returns {Step[] | null}
   */
  const runScript = (name, extra, hooks, env, depth) => {
    if (typeof scripts[name] !== 'string' || depth >= MAX_DEPTH) return null;
    /** @type {Step[]} */
    const steps = [];
    for (const part of hooks ? [`pre${name}`, name, `post${name}`] : [name]) {
      const script = scripts[part];
      if (typeof script !== 'string') continue;
      const commands = splitScript(script);
      if (commands === null) return null;
      for (const [i, command] of commands.entries()) {
        const args = part === name && i === commands.length - 1 ? [...command.words.slice(1), ...extra] : command.words.slice(1);
        const inner = resolve(command.words[0], args, { ...npmEnv, npm_lifecycle_event: part, ...env, ...command.env }, depth + 1, command.hasPattern);
        if (inner === null) return null;
        steps.push(...inner);
      }
    }
    return steps;
  };

  /**
   * @param {string} cmd @param {string[]} args @param {Record<string, string>} env @param {number} depth 0 for the
   *   command of the blueprint itself @param {boolean} hasPattern
   * @returns {Step[] | null}
   */
  const resolve = (cmd, args, env, depth, hasPattern) => {
    /** @returns {Step[] | null} */
    const asProgram = () => {
      if (depth > 0 && (hasPattern || SHELL_WORD.test(cmd))) return null;
      if (depth > 0 && !NODE.test(cmd) && !which(cmd, { env: { ...process.env, ...env }, cwd: projectDir })) return null;
      return [{ kind: 'run', cmd, args, env }];
    };
    if (NODE.test(cmd)) {
      const own = nodeOptions(args);
      const runAt = own.findIndex((arg) => arg === '--run' || arg.startsWith('--run='));
      if (runAt !== -1) {
        const separate = args[runAt] === '--run';
        const name = separate ? args[runAt + 1] ?? '' : args[runAt].slice('--run='.length);
        const rest = args.slice(runAt + (separate ? 2 : 1));
        return runScript(name, rest[0] === '--' ? rest.slice(1) : [], false, env, depth);
      }
      const testAt = own.findIndex((arg) => /^--test(?:=(?:true|1)?)?$/.test(arg));
      if (testAt === -1) return asProgram();
      return [{ kind: 'test', args: args.map((arg, i) => (i === testAt ? '--test' : arg)), env }]; // node reads patterns itself
    }
    if (PACKAGE_RUNNER.test(cmd)) {
      const words = args.filter((arg, i) => !arg.startsWith('-') || args.slice(0, i).includes('--'));
      const verb = words[0] ?? '';
      const isTest = /^(?:t|tst|test)$/.test(verb);
      const name = isTest ? 'test' : /^(?:run|run-script)$/.test(verb) ? words[1] ?? '' : '';
      // Options such as --prefix or --workspace may lead to another package.json.
      const plain = args.slice(0, args.indexOf('--') === -1 ? args.length : args.indexOf('--'))
        .every((arg) => !arg.startsWith('-') || /^(?:-s|--silent|--quiet|--no-audit|--no-fund|--offline)$/.test(arg));
      if (name === '' || !plain) return depth === 0 ? asProgram() : null;
      const extra = args.includes('--') ? args.slice(args.indexOf('--') + 1) : [];
      return runScript(name, extra, true, env, depth);
    }
    return asProgram();
  };
  return resolve(command.cmd, command.args, command.env ?? {}, 0, false);
}

/**
 * The totals that a test runner has printed last, in the format of node:test.
 * @param {string} output
 * @returns {{ pass: number, fail: number, skipped: number } | null} null when there are none
 */
export function readCount(output) {
  const total = (/** @type {string} */ key) => {
    const found = [...output.matchAll(new RegExp(`^\\s*(?:#|ℹ) ${key} (\\d+)\\s*$`, 'gm'))].at(-1);
    return found ? Number(found[1]) : null;
  };
  const [pass, fail, cancelled, skipped, todo] = ['pass', 'fail', 'cancelled', 'skipped', 'todo'].map(total);
  return pass === null || fail === null ? null : { pass, fail: fail + (cancelled ?? 0), skipped: (skipped ?? 0) + (todo ?? 0) };
}

/** The arguments that belong to node itself, up to the script. @param {string[]} args @returns {string[]} */
function nodeOptions(args) {
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-')) return args.slice(0, i);
    if (TAKES_VALUE.has(args[i])) i++;
  }
  return args;
}

/**
 * Split a script of package.json into its commands. Only what means the same without a shell is understood: words,
 * quotes, `NAME=value` in front, and `&&`.
 * @param {string} script
 * @returns {ScriptCommand[] | null} null when it needs a shell
 */
function splitScript(script) {
  /** @type {string[][]} */
  const commands = [[]];
  /** @type {Set<number>} */
  const withPattern = new Set();
  const token = /\s*(?:(&&)|((?:"[^"$`\\]*"|'[^']*'|[^\s"'&|;<>()$`\\])+))/y;
  let at = 0;
  const text = script.trim();
  while (at < text.length) {
    token.lastIndex = at;
    const match = token.exec(text);
    if (!match) return null;
    at = token.lastIndex;
    if (match[1]) commands.push([]);
    else {
      if (/[*?[\]{}]|^~/.test(match[2].replace(/"[^"]*"|'[^']*'/g, ''))) withPattern.add(commands.length - 1);
      /** @type {string[]} */ (commands.at(-1)).push(match[2].replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
    }
  }
  const out = commands.map((words, i) => {
    /** @type {Record<string, string>} */
    const env = {};
    const rest = words[0] === 'cross-env' ? words.slice(1) : [...words];
    while (/^[A-Za-z_]\w*=/.test(rest[0] ?? '')) {
      const word = /** @type {string} */ (rest.shift());
      env[word.slice(0, word.indexOf('='))] = word.slice(word.indexOf('=') + 1);
    }
    return { words: rest, env, hasPattern: withPattern.has(i) };
  });
  return out.every(({ words }) => words.length > 0) ? out : null;
}

/** @param {string} file @returns {string} '' when it cannot be read */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}
