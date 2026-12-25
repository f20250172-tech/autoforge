// @ts-check
/**
 * Human tasks (approvals, choices, inputs) in the terminal: showing them, asking for the answer, and explaining how
 * to answer them later.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, errorMessage } from '../core/errors.js';
import { validate } from '../core/schema-validate.js';
import { isPlainObject } from '../core/util.js';
import { UsageError } from './args.js';

/** @typedef {import('../types.js').HumanTask} HumanTask */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('./context.js').CommandContext} CommandContext */

const MAX_JSON_BYTES = 2_000_000;

/**
 * Read a JSON object given on the command line, or, as `@file.json`, from a file (quoting JSON is error-prone in
 * Windows terminals).
 * @param {CommandContext} ctx @param {string} text @param {string} what such as `--input`
 * @returns {Record<string, unknown>}
 */
export function readJsonObject(ctx, text, what) {
  // The quotes of a POSIX shell are ordinary characters in cmd.exe.
  const given = text.trim().replace(/^'(.*)'$/s, '$1');
  const isFile = given.startsWith('@');
  const source = isFile ? readTextFile(ctx, given.slice(1), what) : given;
  let value;
  try {
    value = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch (err) {
    const tip = isFile
      ? 'Check the file.'
      : `Terminals treat quotes differently; it is easier to save the JSON as a file and pass ${what} @file.json`;
    throw new UsageError(`${what} is not valid JSON: ${errorMessage(err)}. ${tip}`);
  }
  if (!isPlainObject(value)) throw new UsageError(`${what} must be a JSON object, such as {"name": "value"}.`);
  return value;
}

/** @param {CommandContext} ctx @param {string} name @param {string} what @returns {string} */
export function readTextFile(ctx, name, what) {
  const file = path.resolve(ctx.cwd, name);
  try {
    if (fs.statSync(file).size > MAX_JSON_BYTES) throw new ConfigError('it is larger than 2 MB');
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    const reason = err.code === 'ENOENT'
      ? 'the file does not exist'
      : err.code === 'EISDIR' ? 'it is a folder' : errorMessage(err);
    throw new ConfigError(`Cannot read ${file} (${what}): ${reason}.`);
  }
}

/** @param {CommandContext} ctx @param {HumanTask} task @returns {string[]} the commands that answer a task */
export function answerCommands(ctx, task) {
  if (task.kind === 'approval') {
    return [ctx.cmd(`approve ${task.id}`), ctx.cmd(`approve ${task.id} --reject --comment "why"`)];
  }
  if (task.kind === 'choice') {
    return (task.options ?? []).map((o) => `${ctx.cmd(`answer ${task.id} --choice ${quote(o.value)}`)}   (${o.label})`);
  }
  const names = Object.keys(task.schema?.properties ?? {}).slice(0, 4);
  const example = Object.fromEntries(names.map((name) => [name, '...']));
  return [`${ctx.cmd(`answer ${task.id} --json @answer.json`)}   (answer.json holds ${JSON.stringify(example)})`];
}

/** @param {string} value */
const quote = (value) => (/^[\w.:@/-]+$/.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`);

/** @param {CommandContext} ctx @param {HumanTask} task */
export function showTask(ctx, task) {
  const { out } = ctx;
  out.print();
  out.print(`Your decision is needed: ${task.title}`, 'bold');
  if (task.body?.trim()) {
    out.print();
    for (const line of task.body.trim().split('\n')) out.print(`  ${line}`);
  }
  out.print();
}

/**
 * Ask for the answer to a task.
 * @param {CommandContext} ctx @param {HumanTask} task @param {AbortSignal} [signal] e.g. answered elsewhere
 * @returns {Promise<unknown>} an answer in the shape `engine.answerHumanTask` expects
 */
export async function promptForAnswer(ctx, task, signal) {
  const prompter = ctx.prompter();
  const options = { signal, fresh: true };
  if (task.kind === 'approval') {
    const approved = await prompter.confirm('Approve?', undefined, options);
    const comment = await prompter.ask(approved ? 'Comment (optional)' : 'What should change? (optional)', { signal });
    return { approved, ...(comment ? { comment } : {}) };
  }
  if (task.kind === 'choice') return { value: await prompter.choose('Your choice', task.options ?? [], options) };
  return promptForObject(ctx, task.schema ?? {}, signal);
}

/** @param {CommandContext} ctx @param {JsonSchema} schema @param {AbortSignal} [signal] */
async function promptForObject(ctx, schema, signal) {
  const prompter = ctx.prompter();
  const fields = Object.entries(schema.properties ?? {});
  for (;;) {
    /** @type {Record<string, unknown>} */
    const answer = {};
    if (fields.length === 0) {
      const text = await prompter.ask('Your answer as JSON', { signal, fresh: true });
      try {
        Object.assign(answer, readJsonObject(ctx, text, 'The answer'));
      } catch (err) {
        ctx.out.error(errorMessage(err));
        continue;
      }
    }
    for (const [name, field] of fields) {
      const value = await promptForField(ctx, name, field, (schema.required ?? []).includes(name), signal);
      if (value !== undefined) answer[name] = value;
    }
    const { ok, errors } = validate(schema, answer);
    if (ok) return answer;
    ctx.out.error(`That does not fit yet: ${errors.map((e) => `${e.path || 'answer'} ${e.message}`).join('; ')}`);
  }
}

/**
 * @param {CommandContext} ctx @param {string} name @param {JsonSchema} field @param {boolean} required
 * @param {AbortSignal} [signal]
 * @returns {Promise<unknown>} undefined when an optional field is left out
 */
async function promptForField(ctx, name, field, required, signal) {
  const type = Array.isArray(field.type) ? field.type[0] : field.type;
  const label = `${field.title ?? name}${field.description ? ` - ${field.description}` : ''}`;
  const kind = field.enum ? `one of: ${field.enum.join(', ')}` : type && type !== 'string' ? type : '';
  const hint = [kind, required ? '' : 'optional'].filter(Boolean).join(', ');
  const preset = field.default === undefined
    ? undefined
    : typeof field.default === 'string' ? field.default : JSON.stringify(field.default);
  for (;;) {
    const text = await ctx.prompter().ask(`${label}${hint ? ` (${hint})` : ''}`, { signal, default: preset });
    if (text === '' && !required) return undefined;
    const value = parseField(text, type, field);
    const { ok, errors } = validate(field, value);
    if (ok) return value;
    ctx.out.error(`"${name}" ${errors[0]?.message ?? 'is not valid'}.`);
  }
}

/** @param {string} text @param {string | undefined} type @param {JsonSchema} field @returns {unknown} */
function parseField(text, type, field) {
  if (field.enum) return field.enum.find((option) => String(option) === text) ?? text;
  if (type === 'boolean') return /^(y|yes|true)$/i.test(text) ? true : /^(n|no|false)$/i.test(text) ? false : text;
  if (type === undefined || type === 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    // Lists are easier to type as "a, b, c" than as JSON.
    return type === 'array' ? text.split(',').map((item) => item.trim()).filter(Boolean) : text;
  }
}
