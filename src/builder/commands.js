// @ts-check
/**
 * Finding the test runs behind the commands of a blueprint. `npm test`, `npm run <script>` and `node --run <script>`
 * are looked up in package.json, because an exit code of 0 says nothing about how many tests ran.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject, safeJsonParse } from '../core/util.js';

/** @typedef {{ args: string[], env: Record<string, string> }} TestCommand arguments for node, with a plain `--test` */
/**
 * @typedef {object} Resolved
 * @property {TestCommand[]} tests every `node --test` command found, in order
 * @property {boolean} complete whether running `tests` does everything that the command does; otherwise the command
 *   itself has to run as well
 */

const NODE = /^(?:.*[\\/])?node(?:\.exe)?$/i;
const PACKAGE_RUNNER = /^(?:.*[\\/])?(?:npm|pnpm|yarn)(?:\.cmd|\.exe)?$/i;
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
 * @returns {Resolved}
 */
export function resolveTestCommands(projectDir, command) {
  const pkg = safeJsonParse(readText(path.join(projectDir, 'package.json')), {});
  const scripts = isPlainObject(pkg) && isPlainObject(pkg.scripts) ? /** @type {Record<string, unknown>} */ (pkg.scripts) : {};

  /** @param {string} name @param {string[]} extra @param {boolean} hooks @param {number} depth @returns {Resolved} */
  const runScript = (name, extra, hooks, depth) => {
    /** @type {Resolved} */
    const out = { tests: [], complete: typeof scripts[name] === 'string' };
    for (const part of hooks ? [`pre${name}`, name, `post${name}`] : [name]) {
      const script = scripts[part];
      if (typeof script !== 'string') continue;
      const commands = splitScript(script);
      if (commands === null || depth >= MAX_DEPTH) {
        out.complete = false;
        continue;
      }
      commands.forEach(({ words, env }, i) => {
        const args = part === name && i === commands.length - 1 ? [...words.slice(1), ...extra] : words.slice(1);
        const inner = resolve(words[0], args, env, depth + 1);
        out.tests.push(...inner.tests);
        out.complete &&= inner.complete;
      });
    }
    return out;
  };

  /** @param {string} cmd @param {string[]} args @param {Record<string, string>} env @param {number} depth @returns {Resolved} */
  const resolve = (cmd, args, env, depth) => {
    if (NODE.test(cmd)) {
      const own = nodeOptions(args);
      const runAt = own.findIndex((arg) => arg === '--run' || arg.startsWith('--run='));
      if (runAt !== -1) {
        const separate = args[runAt] === '--run';
        const name = separate ? args[runAt + 1] ?? '' : args[runAt].slice('--run='.length);
        const rest = args.slice(runAt + (separate ? 2 : 1));
        const inner = runScript(name, rest[0] === '--' ? rest.slice(1) : [], false, depth);
        return withEnv(inner, env);
      }
      const testAt = own.findIndex((arg) => /^--test(?:=(?:true|1)?)?$/.test(arg));
      if (testAt === -1) return { tests: [], complete: false };
      return { tests: [{ args: args.map((arg, i) => (i === testAt ? '--test' : arg)), env }], complete: true };
    }
    if (PACKAGE_RUNNER.test(cmd)) {
      const words = args.filter((arg, i) => !arg.startsWith('-') || args.slice(0, i).includes('--'));
      const verb = words[0] ?? '';
      const isTest = /^(?:t|tst|test)$/.test(verb);
      const name = isTest ? 'test' : /^(?:run|run-script)$/.test(verb) ? words[1] ?? '' : '';
      // Options such as --prefix or --workspace may lead to another package.json.
      const plain = args.slice(0, args.indexOf('--') === -1 ? args.length : args.indexOf('--'))
        .every((arg) => !arg.startsWith('-') || /^(?:-s|--silent|--quiet|--no-audit|--no-fund|--offline)$/.test(arg));
      if (name === '' || !plain) return { tests: [], complete: false };
      const extra = args.includes('--') ? args.slice(args.indexOf('--') + 1) : [];
      return withEnv(runScript(name, extra, true, depth), env);
    }
    return { tests: [], complete: false };
  };
  return resolve(command.cmd, command.args, command.env ?? {}, 0);
}

/** @param {Resolved} resolved @param {Record<string, string>} env of the command around it @returns {Resolved} */
function withEnv(resolved, env) {
  return { ...resolved, tests: resolved.tests.map((test) => ({ ...test, env: { ...env, ...test.env } })) };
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
 * @returns {Array<{ words: string[], env: Record<string, string> }> | null} null when it needs a shell
 */
function splitScript(script) {
  /** @type {string[][]} */
  const commands = [[]];
  const token = /\s*(?:(&&)|((?:"[^"$`\\]*"|'[^']*'|[^\s"'&|;<>()$`\\])+))/y;
  let at = 0;
  const text = script.trim();
  while (at < text.length) {
    token.lastIndex = at;
    const match = token.exec(text);
    if (!match) return null;
    at = token.lastIndex;
    if (match[1]) commands.push([]);
    else /** @type {string[]} */ (commands.at(-1)).push(match[2].replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
  }
  const out = commands.map((words) => {
    /** @type {Record<string, string>} */
    const env = {};
    const rest = words[0] === 'cross-env' ? words.slice(1) : [...words];
    while (/^[A-Za-z_]\w*=/.test(rest[0] ?? '')) {
      const word = /** @type {string} */ (rest.shift());
      env[word.slice(0, word.indexOf('='))] = word.slice(word.indexOf('=') + 1);
    }
    return { words: rest, env };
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
