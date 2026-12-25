// @ts-check
/**
 * Command-line parsing. Pure: tokens in, flags and positional arguments out, or a UsageError that names the closest
 * valid spelling. Error messages never repeat the value of an unknown flag, because it may be a key somebody tried
 * to pass on the command line.
 */
import { ForgeError } from '../core/errors.js';

/**
 * @typedef {object} FlagSpec
 * @property {'boolean' | 'string' | 'integer' | 'json'} type `json`: `--name '{…}'` stores the text, while `--name`
 *   without an object or `@file` behind it stores `true`
 * @property {string} help
 * @property {string} [value] placeholder shown in the help
 * @property {readonly string[]} [choices]
 * @property {boolean} [list] comma-separated choices; may be repeated
 * @property {string} [short] one letter
 * @property {boolean} [negated] on by default, documented (and switched off) as `--no-<name>`
 * @property {number} [min]
 * @property {number} [max]
 */

/** @typedef {Record<string, FlagSpec>} FlagSpecs */
/** @typedef {{ name: string, required?: boolean, rest?: boolean }} PositionalSpec */
/** @typedef {Record<string, any>} FlagValues */

/** The command line itself is wrong (exit code 2). */
export class UsageError extends ForgeError {
  /** @param {string} message @param {{ hint?: string }} [options] */
  constructor(message, options = {}) {
    super(message, { code: 'E_USAGE' });
    this.hint = options.hint;
  }
}

/** Accepted by every command, before or after its name. @type {FlagSpecs} */
export const GLOBAL_FLAGS = {
  home: {
    type: 'string',
    value: 'dir',
    help: 'data directory to use (default: FORGE_HOME, or "data" next to AutoForge); built projects go to '
      + '"projects" inside it unless FORGE_PROJECTS is set',
  },
  json: { type: 'boolean', help: 'print machine-readable JSON' },
  quiet: { type: 'boolean', short: 'q', help: 'print results only, no progress or hints' },
  debug: { type: 'boolean', help: 'print technical details when something fails' },
  help: { type: 'boolean', short: 'h', help: 'show help for the command' },
};

/** People try these first; a key on the command line would stay in the shell history. */
const KEY_FLAGS = new Set(['key', 'api-key', 'apikey', 'token', 'secret', 'password']);

/**
 * Edit distance where swapping two neighbouring letters counts as one mistake.
 * @param {string} a @param {string} b
 */
export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/**
 * @param {string} input @param {Iterable<string>} candidates
 * @returns {string | undefined} the closest candidate, if any is close enough to be what was meant
 */
export function closest(input, candidates) {
  const text = input.toLowerCase().slice(0, 60);
  if (text === '') return undefined;
  /** @type {string | undefined} */
  let best;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const name = candidate.toLowerCase();
    // A long enough beginning counts as one mistake: "proj" means "projects".
    const distance = text.length >= 3 && name.startsWith(text) ? 1 : editDistance(text, name);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return bestDistance <= Math.max(1, Math.floor(text.length / 3)) ? best : undefined;
}

/**
 * @param {string} input @param {Iterable<string>} candidates @param {string} [prefix]
 * @returns {string} "" or a sentence
 */
export function didYouMean(input, candidates, prefix = '') {
  const match = closest(input, candidates);
  return match === undefined ? '' : ` Did you mean "${prefix}${match}"?`;
}

/** @param {string} token */
function isFlag(token) {
  return /^-[^\d\s.]/.test(token);
}

/** @param {string} token @param {FlagSpecs} flags */
function lookUp(token, flags) {
  // Word processors and web pages turn "--" into a dash that looks the same.
  if (/^[\u2013\u2014][a-z]/i.test(token)) {
    throw new UsageError(
      `"${token.split('=')[0]}" starts with a long dash. Type two hyphens instead: --${token.slice(1).split('=')[0]}`,
    );
  }
  if (!token.startsWith('--')) {
    const found = Object.entries(flags).find(([, spec]) => spec.short === token.slice(1));
    if (!found) throw new UsageError(`Unknown option "${token.slice(0, 2)}".`);
    return { name: found[0], spec: found[1], inline: undefined, off: false };
  }
  const eq = token.indexOf('=');
  const given = eq === -1 ? token.slice(2) : token.slice(2, eq);
  const inline = eq === -1 ? undefined : token.slice(eq + 1);
  if (Object.hasOwn(flags, given)) return { name: given, spec: flags[given], inline, off: false };
  const positive = given.startsWith('no-') ? given.slice(3) : '';
  if (Object.hasOwn(flags, positive) && flags[positive].negated) {
    return { name: positive, spec: flags[positive], inline, off: true };
  }
  if (KEY_FLAGS.has(given.toLowerCase())) {
    throw new UsageError(
      `There is no --${given} option on purpose: command lines are kept in the shell history. `
        + 'Put the key into an environment variable and pass its name with --key-env, or run the setup without '
        + 'options and type the key there.',
    );
  }
  const names = Object.entries(flags).map(([name, spec]) => (spec.negated ? `no-${name}` : name));
  throw new UsageError(`Unknown option "--${given.slice(0, 40)}".${didYouMean(given, names, '--')}`);
}

/** @param {string} name @param {FlagSpec} spec @param {string} text */
function convert(name, spec, text) {
  if (spec.type === 'integer') {
    const n = Number(text);
    if (!/^[+-]?\d+$/.test(text.trim()) || !Number.isSafeInteger(n)) {
      throw new UsageError(`--${name} needs a whole number.`);
    }
    if ((spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max)) {
      const range = spec.max === undefined ? `at least ${spec.min}` : `between ${spec.min} and ${spec.max}`;
      throw new UsageError(`--${name} must be ${range}.`);
    }
    return n;
  }
  if (!spec.choices) return text;
  const values = spec.list ? text.split(',').map((v) => v.trim()).filter((v) => v !== '') : [text];
  for (const value of values.length > 0 ? values : ['']) {
    if (spec.choices.includes(value)) continue;
    throw new UsageError(
      `--${name} does not accept "${value.slice(0, 40)}". Use ${spec.list ? 'any of' : 'one of'}: `
        + `${spec.choices.join(', ')}.`
        + didYouMean(value, spec.choices),
    );
  }
  return spec.list ? values : text;
}

/**
 * Read one flag starting at `tokens[index]`.
 * @param {readonly string[]} tokens @param {number} index @param {FlagSpecs} flags @param {FlagValues} values
 * @returns {number} index of the next unread token
 */
function readFlag(tokens, index, flags, values) {
  const { name, spec, inline, off } = lookUp(tokens[index], flags);
  if (spec.type === 'boolean') {
    if (inline !== undefined && inline !== 'true' && inline !== 'false') {
      throw new UsageError(`--${off ? 'no-' : ''}${name} does not take a value.`);
    }
    values[name] = (inline !== 'false') !== off;
    return index + 1;
  }
  const next = tokens[index + 1];
  if (spec.type === 'json' && inline === undefined && !/^\s*'?[{@]/.test(next ?? '')) {
    values[name] ??= true;
    return index + 1;
  }
  const text = inline ?? next;
  if (text === undefined || (inline === undefined && isFlag(text))) {
    throw new UsageError(
      `--${name} needs a value, for example --${name} ${spec.choices?.[0] ?? `<${spec.value ?? 'value'}>`}`,
    );
  }
  const value = convert(name, spec, text);
  values[name] = Array.isArray(value) ? [...new Set([...(values[name] ?? []), ...value])] : value;
  return inline === undefined ? index + 2 : index + 1;
}

/**
 * Split off the command name. Global flags may stand before it.
 * @param {readonly string[]} argv
 * @param {(words: string[]) => 'command' | 'group' | 'none'} kindOf what these words name together
 * @returns {{ words: string[], rest: string[], globals: FlagValues }} `rest` is parsed with the flags of the command
 */
export function splitCommand(argv, kindOf) {
  /** @type {FlagValues} */
  const globals = {};
  /** @type {string[]} */
  const words = [];
  let i = 0;
  while (i < argv.length) {
    if (argv[i] !== '--' && isFlag(argv[i])) {
      if (kindOf(words) === 'command') break;
      i = readFlag(argv, i, GLOBAL_FLAGS, globals);
      continue;
    }
    const next = [...words, argv[i]];
    if (words.length > 0 && kindOf(next) === 'none') break;
    words.push(argv[i]);
    i++;
    if (kindOf(words) !== 'group') break;
  }
  return { words, rest: argv.slice(i), globals };
}

/**
 * @param {readonly string[]} tokens
 * @param {{ flags?: FlagSpecs, positionals?: PositionalSpec[] }} spec
 * @returns {{ flags: FlagValues, args: Record<string, string | undefined> }} a `rest` positional takes all remaining
 *   words, joined by spaces, so that a sentence works without quotes too
 */
export function parseArgs(tokens, spec) {
  const flags = { ...GLOBAL_FLAGS, ...spec.flags };
  /** @type {FlagValues} */
  const values = {};
  /** @type {string[]} */
  const words = [];
  for (let i = 0; i < tokens.length;) {
    if (tokens[i] === '--') {
      words.push(...tokens.slice(i + 1));
      break;
    }
    if (isFlag(tokens[i]) || /^[\u2013\u2014][a-z]/i.test(tokens[i])) i = readFlag(tokens, i, flags, values);
    else words.push(tokens[i++]);
  }
  /** @type {Record<string, string | undefined>} */
  const args = {};
  if (values.help) return { flags: values, args }; // help must work for an incomplete command line
  for (const positional of spec.positionals ?? []) {
    const value = positional.rest ? words.splice(0).join(' ') : words.shift();
    if (value !== undefined && value.trim() !== '') args[positional.name] = value;
    else if (positional.required) throw new UsageError(`Missing <${positional.name}>.`);
  }
  if (words.length > 0) {
    throw new UsageError(
      `Unexpected argument "${words[0].slice(0, 60)}". Put text that contains spaces in double quotes.`,
    );
  }
  return { flags: values, args };
}
