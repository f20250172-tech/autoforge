// @ts-check
/**
 * Entry of the command-line interface: finds the command, parses its arguments, runs it and turns every outcome into
 * an exit code. 0 = success, 1 = it did not work, 2 = the command line is wrong, 130 = stopped with Ctrl+C.
 */
import { ForgeError, errorMessage, isCancelled } from '../core/errors.js';
import { GLOBAL_FLAGS, UsageError, didYouMean, parseArgs, splitCommand } from './args.js';
import { buildCommands } from './commands-build.js';
import { capabilityCommands } from './commands-capabilities.js';
import { lessonCommands } from './commands-lessons.js';
import { projectCommands } from './commands-projects.js';
import { providerCommands } from './commands-providers.js';
import { researchCommands } from './commands-research.js';
import { roadmapCommands } from './commands-roadmap.js';
import { runCommands } from './commands-runs.js';
import { startCommand } from './commands-start.js';
import { workflowCommands } from './commands-workflows.js';
import { createContext, readVersion } from './context.js';
import { doctorCommand } from './doctor.js';
import { commandHelp, generalHelp, groupHelp } from './help.js';
import { createOutput } from './output.js';
import { setupCommand } from './setup.js';

/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CliDeps} CliDeps */
/** @typedef {import('./context.js').Io} Io */

/** Sections of the general help, in order. @type {ReadonlyArray<{ title: string, commands: Command[] }>} */
export const SECTIONS = [
  { title: 'Getting started', commands: [setupCommand, doctorCommand, startCommand] },
  { title: 'Building', commands: buildCommands },
  { title: 'Runs and decisions', commands: runCommands },
  { title: 'Projects', commands: projectCommands },
  { title: 'Workflows', commands: workflowCommands },
  { title: 'Capabilities', commands: capabilityCommands },
  { title: 'Lessons', commands: lessonCommands },
  { title: 'Research and backlog', commands: researchCommands },
  { title: 'Roadmaps', commands: roadmapCommands },
  { title: 'Model providers and secrets', commands: providerCommands },
];

/** @type {ReadonlyMap<string, Command>} */
const COMMANDS = new Map(SECTIONS.flatMap((s) => s.commands).map((command) => [command.name, command]));
const FIRST_WORDS = [...new Set([...COMMANDS.keys()].map((name) => name.split(' ')[0])), 'help'];

/** @param {string} group @returns {Command[]} */
const commandsIn = (group) => [...COMMANDS.values()].filter((c) => c.name.startsWith(`${group} `));

/** @param {string[]} words @returns {'command' | 'group' | 'none'} */
function kindOf(words) {
  const name = words.join(' ');
  if (COMMANDS.has(name)) return 'command';
  return words.length === 0 || commandsIn(name).length > 0 ? 'group' : 'none';
}

/**
 * A few commands work alone and also have commands below them: `lessons` and `lessons show`. Global switches may stand
 * between the two words.
 * @param {string[]} words @param {string[]} rest
 * @returns {{ words: string[], rest: string[] }}
 */
function withSubcommand(words, rest) {
  const name = words.join(' ');
  if (!COMMANDS.has(name) || commandsIn(name).length === 0) return { words, rest };
  const at = rest.findIndex((token) => !['--json', '--quiet', '-q', '--debug', '--help', '-h'].includes(token));
  const next = rest[at];
  if (next === undefined || next.startsWith('-')) return { words, rest };
  if (COMMANDS.has(`${name} ${next}`)) return { words: [...words, next], rest: rest.toSpliced(at, 1) };
  const names = commandsIn(name).map((c) => c.name.slice(name.length + 1));
  throw new UsageError(
    `Unknown command "${name} ${next.slice(0, 40)}".${didYouMean(next, names, `${name} `)}`,
  );
}

/**
 * Run one command line.
 * @param {readonly string[]} argv arguments after the program name
 * @param {Io} io
 * @param {CliDeps} [deps]
 * @returns {Promise<number>} the exit code; never rejects
 */
export async function main(argv, io, deps = {}) {
  // Until the arguments are parsed, a plain search decides how to report a problem with them.
  const early = argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv;
  let out = createOutput({ ...io, json: early.includes('--json') && early[0] !== 'answer' });
  let isDebugging = early.includes('--debug');
  let helpCommand = `${io.program ?? 'forge'} --help`;
  try {
    if (['--version', '-v', 'version'].includes(argv[0])) {
      if (!out.json({ version: readVersion() })) out.print(readVersion());
      return 0;
    }
    const program = io.program ?? 'forge';
    const split = splitCommand(argv, kindOf);
    const { globals } = split;
    helpCommand = split.words.length > 0 ? `${program} ${split.words.join(' ')} --help` : helpCommand;
    const { words, rest } = withSubcommand(split.words, split.rest);
    const name = words.join(' ');
    const wantsHelp = globals.help || rest.includes('--help') || rest.includes('-h');

    if (words[0] === 'help' || (words.length === 0 && (globals.help || argv.length === 0))) {
      return showHelp(out, program, words[0] === 'help' ? rest : []);
    }
    const command = COMMANDS.get(name);
    if (!command) {
      if (kindOf(words) === 'group' && words.length > 0) {
        if (wantsHelp) return showHelp(out, program, words);
        const given = rest[0] === undefined ? undefined : rest[0].slice(0, 40);
        const names = commandsIn(name).map((c) => c.name.split(' ')[1]);
        throw new UsageError(
          given === undefined
            ? `"${name}" needs one of: ${names.join(', ')}.`
            : `Unknown command "${name} ${given}".${didYouMean(given, names, `${name} `)}`,
          { hint: `See: ${program} ${name} --help` },
        );
      }
      if (words.length === 0) throw new UsageError('No command given.');
      throw new UsageError(`Unknown command "${words[0].slice(0, 40)}".${didYouMean(words[0], FIRST_WORDS)}`);
    }

    helpCommand = `${program} ${command.name} --help`;
    const parsed = parseArgs(rest, command);
    const flags = { ...globals, ...parsed.flags };
    isDebugging = flags.debug === true;
    if (flags.help) {
      for (const line of commandHelp(command, program, commandsIn(command.name))) out.print(line);
      return 0;
    }
    // `answer --json '{…}'` is the answer; without a value it means the same as everywhere else.
    const isJson = globals.json === true || flags.json === true;
    out = createOutput({ ...io, json: isJson, quiet: flags.quiet === true });

    const ctx = createContext({ io, deps, out, flags, args: parsed.args });
    try {
      return await command.run(ctx);
    } finally {
      await ctx.close();
    }
  } catch (err) {
    return report(err, out, isDebugging, helpCommand);
  }
}

/** @param {import('./output.js').Output} out @param {string} program @param {string[]} words */
function showHelp(out, program, words) {
  const name = words.filter((word) => !word.startsWith('-')).join(' ');
  const command = COMMANDS.get(name);
  const group = name === '' ? [] : commandsIn(name);
  if (name !== '' && !command && group.length === 0) {
    throw new UsageError(`There is no command "${name.slice(0, 40)}".${didYouMean(name, COMMANDS.keys())}`);
  }
  const lines = command
    ? commandHelp(command, program, group)
    : group.length > 0 ? groupHelp(name, group, program) : generalHelp(SECTIONS, program, GLOBAL_FLAGS);
  for (const line of lines) out.print(line);
  return 0;
}

/**
 * @param {unknown} err @param {import('./output.js').Output} out @param {boolean} isDebugging
 * @param {string} helpCommand
 * @returns {number} exit code
 */
function report(err, out, isDebugging, helpCommand) {
  const isKnown = err instanceof ForgeError;
  const message = errorMessage(err);
  if (isCancelled(err)) {
    out.error(err instanceof ForgeError ? message : 'Stopped.');
    return 130;
  }
  out.error(isKnown ? `Error: ${message}` : `Unexpected problem: ${message}`);
  if (err instanceof UsageError) out.error(err.hint ?? `See: ${helpCommand}`);
  if (isDebugging && err instanceof Error && err.stack) out.error(err.stack);
  else if (!isKnown) out.error('This is probably a bug in AutoForge. Add --debug to see the technical details.');
  out.json({
    error: isKnown ? { code: err.code, message, details: err.details } : { code: 'E_UNEXPECTED', message, details: {} },
  });
  return err instanceof UsageError ? 2 : 1;
}
