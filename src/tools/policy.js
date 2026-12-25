// @ts-check
/**
 * Command policy: decides which external commands models, workflows and manifests may start.
 *
 * This is a guard against accidents and obviously harmful commands, not a sandbox: an allowed `node` can do anything
 * the user can. Two layers cooperate:
 *  - the command that actually starts is analysed structurally (executable name, sub-command, flags);
 *  - the whole command line is also searched as text, because arguments can carry further commands
 *    (`node -e "execSync('rm -rf /')"`). Text rules err on the side of refusing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyError } from '../core/errors.js';
import { DEFAULT_SETTINGS, SETTINGS, getSetting } from '../core/settings.js';

/** @typedef {import('../types.js').SafetySettings} SafetySettings */
/** @typedef {import('../types.js').SettingsStore} SettingsStore */

/**
 * @typedef {object} PolicyOptions
 * @property {string} [cwd] where the command will run; lets `npx <tool>` be recognised as already installed
 * @property {(message: string) => void} [warn] told once about each unusable denied pattern (default `console.warn`)
 */

/**
 * The effective safety settings. A damaged stored value falls back to its default instead of loosening the policy.
 * @param {SettingsStore} settings
 * @returns {SafetySettings}
 */
export function getSafety(settings) {
  const stored = getSetting(settings, SETTINGS.SAFETY);
  const defaults = structuredClone(DEFAULT_SETTINGS[SETTINGS.SAFETY]);
  /** @param {unknown} value @param {string[]} fallback */
  const strings = (value, fallback) => (
    Array.isArray(value) ? value.filter((v) => typeof v === 'string') : fallback
  );
  /** @param {unknown} value @param {number} fallback */
  const positive = (value, fallback) => (
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  );
  return {
    allowedCommands: strings(stored.allowedCommands, defaults.allowedCommands),
    deniedPatterns: strings(stored.deniedPatterns, defaults.deniedPatterns),
    // Anything but a real `true` counts as "no": the string "false" must not enable installs.
    allowNetworkInstall: stored.allowNetworkInstall === true,
    commandTimeoutMs: positive(stored.commandTimeoutMs, defaults.commandTimeoutMs),
    maxOutputBytes: positive(stored.maxOutputBytes, defaults.maxOutputBytes),
  };
}

/**
 * @param {{ cmd: string, args?: string[] }} command
 * @param {SafetySettings} safety
 * @param {PolicyOptions} [options]
 * @returns {{ allowed: boolean, reason: string }} `reason` explains a refusal and is empty when allowed
 */
export function checkCommand(command, safety, options = {}) {
  const { cmd, args = [] } = command;
  /** @param {string} reason */
  const deny = (reason) => ({ allowed: false, reason });
  if (typeof cmd !== 'string' || cmd.trim() === '' || /[\0\r\n]/.test(cmd)) return deny('no valid command was given');
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || a.includes('\0'))) {
    return deny('the arguments must be a list of strings');
  }

  const base = commandBaseName(cmd);
  const variants = textVariants([cmd, ...args].join(' '));
  const harmful = harmfulExecutable(base, args) ?? harmfulText(variants);
  if (harmful) return deny(harmful);

  const custom = userPatterns(safety.deniedPatterns, options.warn ?? console.warn)
    .find((re) => variants.some((text) => re.test(text)));
  if (custom) return deny(`it matches the denied pattern ${custom.source}`);

  if (!safety.allowedCommands.some((name) => commandBaseName(name) === base)) {
    const hint = /\s/.test(cmd.trim()) ? ' Give the program in "cmd" and its arguments in "args".' : '';
    return deny(`"${base}" is not one of the allowed commands (${safety.allowedCommands.join(', ')}).${hint}`);
  }
  if (!safety.allowNetworkInstall) {
    const install = networkInstall(base, args, options.cwd) ?? networkInstallText(variants);
    if (install) return deny(`${install} downloads from the network, which the safety settings do not allow`);
  }
  return { allowed: true, reason: '' };
}

/**
 * @param {{ cmd: string, args?: string[] }} command
 * @param {SafetySettings} safety
 * @param {PolicyOptions} [options]
 * @returns {void}
 * @throws {PolicyError}
 */
export function assertCommandAllowed(command, safety, options) {
  const { allowed, reason } = checkCommand(command, safety, options);
  if (allowed) return;
  const shown = [command.cmd, ...(Array.isArray(command.args) ? command.args : [])].join(' ').slice(0, 200);
  throw new PolicyError(`Command not allowed: ${shown} — ${reason}`, { command: shown, reason });
}

/* ------------------------------------------------------------------------------------------------
 * Text preparation
 * ---------------------------------------------------------------------------------------------- */

/** `C:\Tools\Node.EXE` → `node`. @param {string} cmd */
function commandBaseName(cmd) {
  const name = (String(cmd).trim().replace(/^["']+|["']+$/g, '').split(/[\\/]/).pop() ?? '').slice(0, 300);
  // Windows ignores trailing dots and spaces, so `npm.cmd.` starts npm.cmd.
  return name.toLowerCase().replace(/[. ]+$/, '').replace(/\.(exe|cmd|bat)$/, '');
}

/**
 * The command line as written, with shell quoting removed (`r""m`, `r\m`, `r^m`), and with code punctuation turned
 * into spaces (`spawn('rm', ['-rf', '/'])`). Runs of white space are collapsed: they carry no meaning here, and long
 * ones would make the patterns below slow.
 * @param {string} line
 */
function textVariants(line) {
  const unquoted = line.replace(/["'^]/g, '').replace(/\\(?=[a-z])/gi, '');
  const flat = line.replace(/["'`,()[\]{}]+/g, ' ');
  const collapse = (/** @type {string} */ s) => s.replace(/\s+/g, (gap) => (gap.includes('\n') ? '\n' : ' '));
  return [...new Set([line, unquoted, flat].map(collapse))];
}

/** User patterns already reported as unusable, so that a bad setting does not flood the log. @type {Set<string>} */
const reported = new Set();

/** @param {string[]} sources @param {(message: string) => void} warn @returns {RegExp[]} */
function userPatterns(sources, warn) {
  /** @type {RegExp[]} */
  const out = [];
  for (const source of sources) {
    let problem = 'it is empty and would refuse every command';
    if (typeof source === 'string' && source.trim() !== '') {
      try {
        out.push(new RegExp(source, 'i'));
        continue;
      } catch (err) {
        problem = err.message;
      }
    }
    if (reported.has(String(source))) continue;
    reported.add(String(source));
    warn(`Ignoring the denied pattern ${JSON.stringify(source)} in the safety settings: ${problem}`);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Always refused
 * ---------------------------------------------------------------------------------------------- */

const ELEVATE = new Set(['sudo', 'doas', 'pkexec', 'runas', 'su']);
const POWER = new Set(['shutdown', 'reboot', 'halt', 'poweroff', 'stop-computer', 'restart-computer']);
const DISK = new Set(['format', 'format.com', 'diskpart', 'fdisk', 'parted', 'wipefs']);
const NODE_PACKAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

const REASON = {
  elevate: 'commands with administrator rights are never run',
  power: 'it would shut down or restart the computer',
  disk: 'it would format or overwrite a disk',
  delete: 'it would delete a whole drive or home folder',
  push: '"git push" would publish code; a person has to do that',
  publish: 'publishing packages is left to a person',
  global: 'global installs change the computer outside the project',
  pipe: 'it would run a script straight from the internet',
};

/**
 * A place where a shell or an exec call expects a command: the start of the text, after an operator, an opening quote
 * or bracket, or after `-c`; optionally followed by a directory. Keeps prose such as `--test test/shutdown.test.js`
 * from being mistaken for a command.
 */
const AT_COMMAND = String.raw`(?:^|[;&|(\x60'"\n]\s*|\s(?:-l?c|/c|exec|nohup|env)\s+)(?:[\w.:-]*[\\/])*`;

/** @type {Array<[RegExp, string]>} */
const TEXT_RULES = [
  [new RegExp(String.raw`${AT_COMMAND}(?:sudo|doas|pkexec|runas)(?:\.exe)?\s`, 'i'), REASON.elevate],
  [
    new RegExp(
      String.raw`${AT_COMMAND}(?:shutdown|reboot|halt|poweroff|stop-computer|restart-computer)(?:\.exe)?`
        + String.raw`(?=\s|$|['"\x60);&|])`,
      'i',
    ),
    REASON.power,
  ],
  [/\bshutdown(?:\.exe)?\s+(?:now\b|[-/][a-z]\b|\+\d)|\bsystemctl\s+(?:poweroff|reboot|halt)\b|\binit\s+[06]\b/i,
    REASON.power],
  [/(?:^|[\s;&|(/'"`])mkfs(?:\.\w+)?\s/i, REASON.disk],
  [/(?:^|[\s;&|(\\/'"`])format(?:\.com)?\s+[a-z]:/i, REASON.disk],
  [/\bof=\/dev\/(?!null\b|stdout\b|stderr\b)|>\s*\/dev\/(?:sd|hd|vd|xvd|nvme|mmcblk|disk)/i, REASON.disk],
  [/\bgit(?:\.exe)?\s+(?:(?:-c|--git-dir|--work-tree|--namespace)\s+\S+\s+|-\S+\s+){0,8}(?:push|send-pack)(?![\w-])/i,
    REASON.push],
  [/\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:-\S+\s+){0,8}(?:un)?publish(?![\w:-])/i, REASON.publish],
  // Node and Python calls that delete recursively, given a root or home folder as a literal.
  [/\b(?:rm|rmdir|rimraf|rmtree)(?:sync)?\s*\(\s*['"`](?:\/+|~\/?|[a-z]:[\\/]*)['"`]/i, REASON.delete],
  [/(?:\$\(|<\(|`|\b(?:iex|invoke-expression)[\s(]*)\s?(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i,
    REASON.pipe],
  [/\b(?:iex|invoke-expression)\b.{0,200}\bdownloadstring\b/i, REASON.pipe],
];

/** @param {string} base @param {string[]} args @returns {string | null} */
function harmfulExecutable(base, args) {
  if (ELEVATE.has(base)) return REASON.elevate;
  if (POWER.has(base)) return REASON.power;
  if (DISK.has(base) || /^mkfs(\.|$)/.test(base)) return REASON.disk;
  if (base === 'git') {
    if (subcommands(args, GIT_VALUE_OPTIONS).some((s) => s === 'push' || s === 'send-pack')) return REASON.push;
    // `git -c alias.x=push x` hides what is really run.
    if (args.some((a) => /^(?:-c|--config-env=?)?alias\./i.test(a))) return 'one-off git aliases hide the real command';
  }
  if (NODE_PACKAGERS.has(base)) {
    const subs = subcommands(args, NPM_VALUE_OPTIONS);
    // npm accepts any unambiguous abbreviation, e.g. `npm publ`.
    if (subs.some((s) => (s.length > 1 && 'publish'.startsWith(s)) || (s.length > 2 && 'unpublish'.startsWith(s)))) {
      return REASON.publish;
    }
    if (isGlobalInstall(args, subs)) return REASON.global;
  }
  if (args.includes('--break-system-packages')) return REASON.global;
  return null;
}

/** @param {string[]} variants @returns {string | null} */
function harmfulText(variants) {
  for (const text of variants) {
    const rule = TEXT_RULES.find(([re]) => re.test(text));
    if (rule) return rule[1];
    if (pipesDownloadToShell(text)) return REASON.pipe;
    for (const words of commandSegments(text)) {
      if (deletesRoot(words)) return REASON.delete;
      const at = words.findIndex((w) => NODE_PACKAGERS.has(commandBaseName(w)));
      if (at !== -1) {
        const rest = words.slice(at + 1);
        if (isGlobalInstall(rest, subcommands(rest, NPM_VALUE_OPTIONS))) return REASON.global;
      }
    }
  }
  return null;
}

/** @param {string} text @returns {string[][]} the words of each command in a compound shell line */
function commandSegments(text) {
  return text.split(/[;&|\n]+/).map((s) => s.split(/\s+/).filter(Boolean));
}

const DELETERS = new Set(['rm', 'rimraf', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'unlink']);

/** Whether the words contain a recursive delete of `/`, a home folder or a drive root. @param {string[]} words */
function deletesRoot(words) {
  // Splitting on `(` and quotes finds the command inside `$(rm …)` and `sh -c "rm …"`.
  const at = words.findIndex((w) => DELETERS.has(commandBaseName(w.replace(/^.*[`("']/, ''))));
  if (at === -1) return false;
  const rest = words.slice(at + 1).map((w) => w.replace(/["'`,)\]]/g, ''));
  const recursive = commandBaseName(words[at]) === 'rimraf'
    || rest.some((w) => /^-(?=[a-z]+$)[a-z]*r/i.test(w) || /^--r[a-z]*$/i.test(w)
      || (/^(?:\/[a-z])+$/i.test(w) && /\/s/i.test(w))); // `/s`, `/q/s`
  return recursive && rest.some(isRootTarget);
}

/** @param {string} word */
function isRootTarget(word) {
  const target = path.posix.normalize(word.replaceAll('\\', '/')); // `/tmp/..` is `/`
  if (target.replace(/\/\*?$/, '') === os.homedir().replaceAll('\\', '/')) return true;
  const start = target.replace(/\/?(?:\.?\*(?:\.\*)?)?$/, ''); // without a final `/`, `/*`, `/.*` or `/*.*`
  return start === '' ? target.startsWith('/')
    : /^(?:~|\$\{?home\}?|\$env:userprofile|%userprofile%|%homepath%|%systemdrive%|[a-z]:)$/i.test(start);
}

const DOWNLOADER = /(?:^|[\s(/\\'"`])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)(?:\.exe)?\s/i;
/** What follows a pipe; the `&` belongs to `|&`. */
const INTERPRETER = new RegExp(
  String.raw`^&?\s*(?:(?:sudo|env|nohup|exec)\s+)*(?:[\w./-]*/)?`
    + String.raw`(?:(?:ba|z|da|k|c|fi|a)?sh|node|python[\d.]*|perl|ruby|php|iex|invoke-expression|powershell|pwsh|cmd)`
    + String.raw`(?:\.exe)?(?=\s|$|["'\x60)])`,
  'i',
);

/** @param {string} text */
function pipesDownloadToShell(text) {
  let downloaded = false;
  for (const part of text.split('|')) {
    if (part === '') downloaded = false; // `a || b` is not a pipe
    if (downloaded && INTERPRETER.test(part)) return true;
    downloaded ||= DOWNLOADER.test(part);
  }
  return false;
}

/* ------------------------------------------------------------------------------------------------
 * Package managers
 * ---------------------------------------------------------------------------------------------- */

const GIT_VALUE_OPTIONS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env',
]);
const NPM_VALUE_OPTIONS = new Set([
  '--prefix', '-C', '--registry', '-w', '--workspace', '--userconfig', '--cache', '--loglevel', '--tag', '--access',
  '--otp', '--location', '--omit', '--include', '--filter', '--cwd', '--dir',
]);
const NPM_INSTALL = new Set([
  'install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'ci', 'ic',
  'clean-install', 'install-clean', 'isntall-clean', 'install-test', 'it', 'install-ci-test', 'cit', 'update', 'up',
  'upgrade', 'udpate', 'exec', 'x', 'dlx', 'create', 'global',
]);
const NPM_REMOVE = new Set(['uninstall', 'un', 'unlink', 'remove', 'rm', 'r', 'link', 'ln']);

/**
 * The sub-command: the first word that is neither an option nor the value of one. After an unknown long option it is
 * unclear whether the next word is its value, so the word after that is returned as well.
 * @param {string[]} args @param {Set<string>} valueOptions
 */
function subcommands(args, valueOptions) {
  /** @type {string[]} */
  const found = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (valueOptions.has(arg)) i++;
    else if (!arg.startsWith('-')) {
      found.push(arg.toLowerCase());
      const before = args[i - 1] ?? '';
      const ambiguous = /^--[a-z]/i.test(before) && !before.includes('=')
        && !/^--(?:no-.*|silent|quiet|verbose|yes|bare|paginate)$/i.test(before);
      if (!ambiguous || found.length > 1) break;
    }
  }
  return found;
}

/** @param {string[]} args @param {string[]} subs */
function isGlobalInstall(args, subs) {
  if (subs[0] === 'global') return true; // `yarn global add`
  if (!subs.some((s) => NPM_INSTALL.has(s) || NPM_REMOVE.has(s))) return false;
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((arg, i, all) => (
    /^-(?=[a-z]+$)[a-z]*g/i.test(arg) || /^--global(?:=(?!false).*)?$/i.test(arg) || /^--location=global$/i.test(arg)
      || (arg === '--location' && all[i + 1] === 'global')
  ));
}

/** @param {string} base @param {string[]} args @param {string} [cwd] @returns {string | null} what would download */
function networkInstall(base, args, cwd) {
  if (base === 'npx' || base === 'bunx') {
    return npxDownloads(args, cwd) ? `"${base}" of a package that is not installed` : null;
  }
  if (NODE_PACKAGERS.has(base)) {
    const subs = subcommands(args, NPM_VALUE_OPTIONS);
    if (subs.length === 0) { // plain `yarn` installs
      return base === 'yarn' && !args.some((a) => /^-(?:-version|v|-help|h)$/.test(a)) ? '"yarn"' : null;
    }
    // `npm init` alone only writes package.json; with a name it downloads and runs `create-<name>`.
    if (subs.includes('init') && args.slice(args.indexOf('init') + 1).some((a) => !a.startsWith('-'))) {
      return `"${base} init <package>"`;
    }
    const hit = subs.find((s) => NPM_INSTALL.has(s));
    if (hit === 'exec' || hit === 'x') {
      const rest = args.slice(args.findIndex((a) => a.toLowerCase() === hit) + 1);
      return npxDownloads(rest, cwd) ? `"${base} ${hit}" of a package that is not installed` : null;
    }
    return hit ? `"${base} ${hit}"` : null;
  }
  const pipArgs = /^pip[\d.]*$/.test(base) ? args : pythonModulePip(base, args);
  if (pipArgs) {
    const sub = pipArgs.map((a) => a.toLowerCase()).find((a) => ['install', 'download', 'wheel'].includes(a));
    return sub ? `"pip ${sub}"` : null;
  }
  if (base === 'git') {
    const [sub] = subcommands(args, GIT_VALUE_OPTIONS);
    if (['clone', 'fetch', 'pull', 'ls-remote'].includes(sub)) return `"git ${sub}"`;
    if ((sub === 'submodule' || sub === 'remote') && args.includes('update')) return `"git ${sub} update"`;
    if (sub === 'submodule' && args.includes('add')) return '"git submodule add"';
  }
  return null;
}

/** Arguments of `python -m pip …` / `py -3 -mpip …`, or null. @param {string} base @param {string[]} args */
function pythonModulePip(base, args) {
  if (!/^(?:python[\d.]*|py)$/.test(base)) return null;
  const at = args.findIndex((a, i) => (
    /^-[a-z]{0,20}mpip$/i.test(a) || (a === 'pip' && /^-[a-z]{0,20}m$/i.test(args[i - 1] ?? ''))
  ));
  return at === -1 ? null : args.slice(at + 1);
}

/** Whether `npx …` needs a package that is not installed in `cwd`. @param {string[]} args @param {string} [cwd] */
function npxDownloads(args, cwd) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--no-install' || arg === '--no' || arg === '--offline') return false;
    if (/^(?:-p|--package(?:=.*)?)$/.test(arg)) return true;
    if (arg === '-c' || arg === '--call' || NPM_VALUE_OPTIONS.has(arg)) i++;
    else if (!arg.startsWith('-')) return !isInstalled(arg, cwd);
  }
  return false; // `npx --version`
}

/** @param {string} name @param {string} [cwd] */
function isInstalled(name, cwd) {
  if (!cwd || !/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) return false; // versions, URLs and paths are not local names
  const modules = path.join(cwd, 'node_modules');
  return fs.existsSync(path.join(modules, '.bin', name)) || fs.existsSync(path.join(modules, name, 'package.json'));
}

/** The same rules for commands inside arguments. @param {string[]} variants @returns {string | null} */
function networkInstallText(variants) {
  const re = new RegExp(
    String.raw`\b(?:(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:-\S+\s+){0,8}(?:install|i|add|ci)`
      + String.raw`|pip[\d.]*\s+(?:-\S+\s+){0,8}(?:install|download)`
      + String.raw`|git\s+(?:-\S+\s+){0,8}(?:clone|fetch|pull))(?![\w:-])`,
    'i',
  );
  for (const text of variants) {
    const hit = re.exec(text);
    if (hit) return `"${hit[0]}"`;
  }
  return null;
}
