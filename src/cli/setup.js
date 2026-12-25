// @ts-check
/** forge setup: the first-run wizard, and its non-interactive form. */
import { ValidationError, errorMessage } from '../core/errors.js';
import { getSetting } from '../core/settings.js';
import { nextWindowStart } from '../core/cron.js';
import { PROVIDER_PRESETS } from '../llm/providers.js';
import { UsageError } from './args.js';
import { warnRestart } from './outcome.js';
import {
  PROVIDER_FLAGS, activateProvider, addFromFlags, checkModels, completeUrl, printAdded, printProbe, publicProvider,
  restoreProvider,
} from './provider-setup.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').ProviderConfig} ProviderConfig */
/** @typedef {import('../llm/providers.js').ProviderPreset} ProviderPreset */
/** @typedef {import('./context.js').CommandContext} CommandContext */

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const LOCAL_URL = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/;

/** @param {string} text such as `9-15` or `09:00-15:00` @returns {{ start: string, end: string }} */
export function parseHours(text) {
  const match = /^\s*(\d{1,2})(?::(\d{2}))?\s*(?:-|\u2013|to)\s*(\d{1,2})(?::(\d{2}))?\s*$/i.exec(text);
  const [from, fromMinute, to, toMinute] = (match ?? []).slice(1).map((part) => Number(part ?? 0));
  if (!match || from > 23 || to > 24 || fromMinute > 59 || toMinute > 59 || (to === 24 && toMinute > 0)) {
    throw new ValidationError(`"${text}" is not a time span. Write it like 09:00-15:00.`);
  }
  /** @param {number} hour @param {number} minute */
  const time = (hour, minute) => `${String(hour % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const hours = { start: time(from, fromMinute), end: time(to, toMinute) };
  if (hours.start === hours.end) {
    throw new ValidationError('The start and the end are the same. To work at any time, choose "always".');
  }
  return hours;
}

/** @param {string} text such as `every day`, `weekdays`, `mon-fri` or `mon, wed, sat` @returns {number[]} */
export function parseDays(text) {
  const value = text.trim().toLowerCase();
  if (['', 'every day', 'everyday', 'daily', 'all'].includes(value)) return EVERY_DAY;
  if (value === 'weekdays') return [1, 2, 3, 4, 5];
  if (value === 'weekends' || value === 'weekend') return [0, 6];
  /** @param {string} name */
  const day = (name) => {
    const index = name.length >= 3 ? DAY_NAMES.findIndex((short) => name.startsWith(short)) : -1;
    if (index === -1) {
      throw new ValidationError(`"${name}" is not a day. Write: every day, weekdays, or days like mon, wed, fri.`);
    }
    return index;
  };
  const days = value.split(/\s*,\s*|\s+/).filter(Boolean).flatMap((part) => {
    const [first, last] = part.split('-').map(day);
    if (last === undefined) return [first];
    return EVERY_DAY.slice(0, ((last - first + 7) % 7) + 1).map((offset) => (first + offset) % 7);
  });
  return [...new Set(days)].sort();
}

/**
 * @param {CommandContext} ctx @param {App} app @param {string} hours `always` or a time span @param {string} days
 */
function saveHours(ctx, app, hours, days) {
  const { settings } = app.services;
  const production = getSetting(settings, 'production');
  if (hours.trim().toLowerCase() === 'always') {
    settings.set('production', { ...production, enabled: false });
    return 'AutoForge works whenever there is work.';
  }
  const window = { days: parseDays(days), ...parseHours(hours) };
  nextWindowStart([window], ctx.now()); // the scheduler's own check
  settings.set('production', { ...production, enabled: true, windows: [window] });
  const names = window.days.length === 7 ? 'every day' : window.days.map((d) => DAY_NAMES[d]).join(', ');
  return `AutoForge works from ${window.start} to ${window.end}, ${names} (local time).`;
}

/**
 * Repeat a question until the answer can be used.
 * @template T @param {CommandContext} ctx @param {() => Promise<string>} ask @param {(answer: string) => T} read
 */
async function askUntilValid(ctx, ask, read) {
  for (;;) {
    const answer = await ask();
    try {
      return read(answer);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      ctx.out.print(errorMessage(err), 'yellow');
    }
  }
}

/**
 * @param {CommandContext} ctx @param {App} app @param {ProviderPreset} preset
 * @param {ProviderConfig | undefined} current
 * @returns {Promise<ProviderConfig>} the saved provider
 */
async function askForAccess(ctx, app, preset, current) {
  const prompter = ctx.prompter();
  const usualUrl = current?.baseUrl ?? preset.baseUrl;
  // Hosted providers have one address; only local servers and gateways are installed in different places.
  const asksUrl = usualUrl === '' || preset.id === 'custom' || LOCAL_URL.test(preset.baseUrl);
  const baseUrl = asksUrl
    ? await askUntilValid(
      ctx,
      () => prompter.ask('Address of the server', { default: usualUrl }),
      (text) => completeUrl(preset, text),
    )
    : usualUrl;

  /** @type {string | undefined} */
  let apiKey;
  if (preset.needsKey || preset.id === 'custom') {
    const hasKey = Boolean(current?.secretName && app.services.secrets.has(current.secretName));
    if (preset.needsKey) ctx.out.print(`You find or create the key here: ${preset.keyUrl}`);
    const hint = hasKey ? ', Enter keeps the saved one' : preset.needsKey ? '' : ', Enter if there is none';
    for (;;) {
      apiKey = (await prompter.secret(`Key${hint}`)) || undefined;
      if (apiKey || hasKey || !preset.needsKey) break;
      ctx.out.print('The key is needed. Paste it and press Enter, or press Ctrl+C to stop.', 'yellow');
    }
  }
  return app.providers.save({ preset: preset.id, baseUrl, enabled: true, ...(apiKey ? { apiKey } : {}) });
}

/**
 * Ask for a provider, test it and save it.
 * @param {CommandContext} ctx @param {App} app
 * @returns {Promise<ProviderConfig | null>} null when it was skipped
 */
export async function askForProvider(ctx, app) {
  const { out } = ctx;
  const prompter = ctx.prompter();
  out.print('Where should the AI models come from?', 'bold');
  const preset = await prompter.choose(
    'Number',
    PROVIDER_PRESETS.map((p, i) => ({ value: p, label: `${p.label}${i === 0 ? ' - recommended' : ''}` })),
    { default: 0 },
  );
  out.print();
  out.print(preset.note);
  const previous = app.providers.get(preset.id);
  const previousKey = previous ? app.providers.secretOf(previous) : undefined;
  let isSaved = false;
  try {
    for (;;) {
      const provider = await askForAccess(ctx, app, preset, app.providers.get(preset.id));
      out.print('Testing the connection and the models. This can take a minute or two...');
      const test = await checkModels(ctx, app, provider);
      out.print(test.detail, test.ok ? 'green' : 'yellow');
      printProbe(ctx, test);
      const next = test.ok ? 'save' : await prompter.choose(
        'What now?',
        [
          { value: 'retry', label: 'Enter the address and the key again' },
          { value: 'save', label: 'Save it anyway (for example because the server is not running yet)' },
          { value: 'skip', label: 'Skip this provider' },
        ],
        { default: 0 },
      );
      if (next === 'retry') continue;
      if (next === 'skip') return null;
      activateProvider(app, provider.id, test);
      isSaved = true;
      out.print(`Saved ${provider.label}.`, 'green');
      if (test.models.length === 0 && provider.kind !== 'freellmapi') {
        out.print(
          'Its models are not known yet, so it is not used. Once it answers, run: '
            + ctx.cmd(`providers test ${provider.id}`),
        );
      }
      return app.providers.get(provider.id) ?? provider;
    }
  } finally {
    // Also after Ctrl+C: an untested change must not replace something that worked.
    if (!isSaved) restoreProvider(app, preset.id, previous, previousKey);
  }
}

/** @param {CommandContext} ctx @param {App} app */
async function askForHours(ctx, app) {
  const { out } = ctx;
  const prompter = ctx.prompter();
  out.print();
  out.print('When may AutoForge work on builds?', 'bold');
  const choice = await prompter.choose(
    'Number',
    [
      { value: 'always', label: 'At any time' },
      { value: 'window', label: 'Only at certain hours of the day' },
    ],
    { default: 0 },
  );
  if (choice === 'always') {
    out.print(saveHours(ctx, app, 'always', ''));
    return;
  }
  const hours = await askUntilValid(ctx, () => prompter.ask('Hours', { default: '09:00-15:00' }), (text) => {
    parseHours(text);
    return text;
  });
  const days = await askUntilValid(ctx, () => prompter.ask(
    'Days (every day, weekdays, or a list like mon, wed, fri)',
    { default: 'every day' },
  ), (text) => {
    parseDays(text);
    return text;
  });
  out.print(saveHours(ctx, app, hours, days));
}

/** @param {CommandContext} ctx */
function printNextSteps(ctx) {
  const { out } = ctx;
  out.info();
  out.info('Setup is complete. What you can do next:', 'bold');
  out.info(`  ${ctx.cmd('start')}          start AutoForge and open the dashboard`);
  out.info(`  ${ctx.cmd('demo')}           build an example website with support chat`);
  out.info(`  ${ctx.cmd('build "..."')}    build something from your own description`);
  out.info(`  ${ctx.cmd('doctor')}         check the installation`);
}

/** @param {CommandContext} ctx @returns {Promise<number>} */
async function runWizard(ctx) {
  const { out } = ctx;
  const app = await ctx.openApp();
  out.print('Welcome to AutoForge.', 'bold');
  out.print();
  out.print(
    'AutoForge needs access to AI models. FreeLLMAPI is a free program that runs on your computer and combines the',
  );
  out.print(
    'free offers of many model providers behind one address and one key. You can also use a single provider directly,',
  );
  out.print('or models that run on your own computer.');
  out.print();
  let added = await askForProvider(ctx, app);
  while (await ctx.prompter().confirm(
    added ? '\nAdd another provider as a backup?' : '\nChoose a different provider?',
    !added,
  )) {
    out.print();
    added = (await askForProvider(ctx, app)) ?? added;
  }
  await askForHours(ctx, app);
  if (app.providers.list().length === 0) {
    out.print(
      'No model provider is set up yet, so only blueprints with sample texts can be built. Run this again at any '
        + `time: ${ctx.cmd('setup')}`,
      'yellow',
    );
  }
  printNextSteps(ctx);
  warnRestart(ctx, 'the new settings');
  return 0;
}

/** @type {import('./context.js').Command} */
export const setupCommand = {
  name: 'setup',
  summary: 'Set up model access and working hours',
  details: 'Without options it asks step by step. With --preset or --hours it asks nothing, for scripts.\n'
    + 'The key is typed into a hidden prompt, or read from an environment variable. It is stored encrypted, and '
    + 'there is no option to pass it directly, because command lines are kept in the shell history.',
  flags: {
    ...PROVIDER_FLAGS,
    hours: { type: 'string', value: 'span', help: 'working hours such as 09:00-15:00, or "always"' },
    days: {
      type: 'string',
      value: 'days',
      help: 'days for --hours: "every day", weekdays, or a list like mon,wed,fri',
    },
  },
  examples: [
    'setup',
    'setup --preset freellmapi --url http://localhost:3001/v1 --key-env FREELLMAPI_KEY',
    'setup --preset ollama --hours 09:00-15:00 --days weekdays',
  ],
  async run(ctx) {
    const { flags, out } = ctx;
    if (flags.days && !flags.hours) throw new UsageError('--days only makes sense together with --hours.');
    if (!flags.preset && (flags.url || flags['key-env'] || flags.id || flags.label)) {
      throw new UsageError(
        `Say which provider this is for with --preset: ${PROVIDER_PRESETS.map((p) => p.id).join(', ')}.`,
      );
    }
    if (!flags.preset && !flags.hours) {
      if (out.isJson) throw new UsageError('With --json nothing can be asked. Add --preset or --hours.');
      return runWizard(ctx);
    }
    if (flags.hours && flags.hours.trim().toLowerCase() !== 'always') {
      parseHours(flags.hours); // before anything is saved
      parseDays(flags.days ?? '');
    }
    const app = await ctx.openApp();
    const added = flags.preset ? await addFromFlags(ctx, app) : null;
    const hours = flags.hours ? saveHours(ctx, app, flags.hours, flags.days ?? '') : null;
    warnRestart(ctx, 'the new settings');
    const code = added && !added.test.ok ? 1 : 0;
    const production = getSetting(app.services.settings, 'production');
    if (out.json({ provider: added && publicProvider(app, added.provider), test: added?.test ?? null, production })) {
      return code;
    }
    if (added) printAdded(ctx, added);
    if (hours) out.print(hours);
    if (code === 0) printNextSteps(ctx);
    return code;
  },
};
