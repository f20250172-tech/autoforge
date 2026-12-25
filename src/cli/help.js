// @ts-check
/** Help texts, generated from the command definitions so that they cannot disagree with the parser. */
import { GLOBAL_FLAGS } from './args.js';

/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./args.js').FlagSpec} FlagSpec */

const WIDTH = 96;

/** @param {string} text @param {number} width @returns {string[]} */
function wrap(text, width) {
  /** @type {string[]} */
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  return [...lines, line];
}

/** Two columns; the right one is wrapped. @param {Array<[string, string]>} rows @returns {string[]} */
function columns(rows) {
  const left = Math.min(34, Math.max(...rows.map(([name]) => name.length)));
  return rows.flatMap(([name, text]) => {
    const lines = wrap(text, WIDTH - left - 4);
    const first = name.length > left
      ? [`  ${name}`, `  ${' '.repeat(left)}  ${lines[0]}`]
      : [`  ${name.padEnd(left)}  ${lines[0]}`];
    return [...first, ...lines.slice(1).map((line) => `  ${' '.repeat(left)}  ${line}`)];
  });
}

/** @param {string} name @param {FlagSpec} spec @returns {[string, string]} */
function flagRow(name, spec) {
  const value = spec.type === 'boolean'
    ? ''
    : ` ${spec.type === 'json' ? "'{...}'" : `<${spec.value ?? (spec.type === 'integer' ? 'n' : 'value')}>`}`;
  const short = spec.short ? `-${spec.short}, ` : '';
  const choices = spec.choices
    ? ` (${spec.choices.join(', ')}${spec.list ? '; separate several with commas' : ''})`
    : '';
  return [`${short}--${spec.negated ? 'no-' : ''}${name}${value}`, spec.help + choices];
}

/** @param {Command} command */
function usage(command) {
  const positionals = (command.positionals ?? []).map((p) => {
    const name = p.rest ? `"<${p.name}>"` : `<${p.name}>`;
    return p.required ? name : `[${name}]`;
  });
  const options = Object.keys(command.flags ?? {}).length > 0 ? ['[options]'] : [];
  return [command.name, ...positionals, ...options].join(' ');
}

/**
 * @param {Command} command @param {string} program @param {Command[]} [subcommands] such as `lessons show` of `lessons`
 * @returns {string[]}
 */
export function commandHelp(command, program, subcommands = []) {
  const flags = Object.entries(command.flags ?? {}).map(([name, spec]) => flagRow(name, spec));
  const globals = Object.entries(GLOBAL_FLAGS).filter(([name]) => !Object.hasOwn(command.flags ?? {}, name))
    .map(([name, spec]) => flagRow(name, spec));
  return [
    `${command.summary}`,
    '',
    `Usage: ${program} ${usage(command)}`,
    ...(command.details ? ['', ...command.details.split('\n').flatMap((line) => wrap(line, WIDTH))] : []),
    ...(flags.length > 0 ? ['', 'Options:', ...columns(flags)] : []),
    ...(subcommands.length > 0
      ? ['', 'Related commands:', ...columns(subcommands.map((c) => [usage(c), c.summary]))]
      : []),
    '',
    'Options of every command:',
    ...columns(globals),
    '',
    'Examples:',
    ...command.examples.map((example) => `  ${program} ${example}`),
  ];
}

/** @param {string} group @param {Command[]} commands @param {string} program @returns {string[]} */
export function groupHelp(group, commands, program) {
  return [
    `Usage: ${program} ${group} <command>`,
    '',
    'Commands:',
    ...columns(commands.map((c) => [usage(c), c.summary])),
    '',
    'Examples:',
    ...commands.slice(0, 4).map((c) => `  ${program} ${c.examples[0]}`),
    '',
    `Details of one command: ${program} ${commands[0].name} --help`,
  ];
}

/**
 * @param {ReadonlyArray<{ title: string, commands: Command[] }>} sections @param {string} program
 * @param {import('./args.js').FlagSpecs} globals
 * @returns {string[]}
 */
export function generalHelp(sections, program, globals) {
  return [
    'AutoForge builds, tests and repairs software from a description in plain language.',
    '',
    `Usage: ${program} <command> [options]`,
    ...sections.flatMap((section) => [
      '',
      `${section.title}:`,
      ...columns(section.commands.map((c) => [c.name, c.summary])),
    ]),
    '',
    'Where things are kept:',
    ...columns([
      ['Data, keys and logs', 'the folder "data" next to AutoForge, or the one given with --home or FORGE_HOME'],
      ['Built projects', 'the folder "projects" next to AutoForge, or inside the folder given with --home or '
        + 'FORGE_HOME; FORGE_PROJECTS chooses another one'],
    ]),
    '',
    'Options of every command:',
    ...columns(Object.entries(globals).map(([name, spec]) => flagRow(name, spec))),
    '',
    'Examples:',
    `  ${program} setup`,
    `  ${program} build "A small web app to track my reading list with notes and ratings"`,
    `  ${program} start`,
    '',
    `Details of one command: ${program} build --help`,
  ];
}
