// @ts-check
/**
 * Questions in the terminal. One prompter serves a whole command, so that lines piped in at once are not lost
 * between two questions.
 */
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { CancelledError, ForgeError } from '../core/errors.js';
import { cleanText } from './output.js';

/**
 * @param {{ stdin: NodeJS.ReadableStream & { isTTY?: boolean }, stdout: import('./output.js').OutStream,
 *   onInterrupt: () => void, signal: AbortSignal }} options `onInterrupt` receives Ctrl+C typed while the terminal
 *   is in raw mode, where it does not arrive as a signal
 */
export function createPrompter({ stdin, stdout, onInterrupt, signal }) {
  let muted = false;
  const echo = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) stdout.write(String(chunk));
      done();
    },
  });
  // Whoever redirects the output still types at a terminal: only raw mode keeps it from showing the key.
  const isTerminal = stdin.isTTY === true;
  const rl = readline.createInterface({ input: stdin, output: echo, terminal: isTerminal, historySize: 0 });
  /** @type {string[]} */
  const lines = [];
  /** @type {((line: string | null) => void) | null} */
  let waiting = null;
  let ended = false;

  rl.on('line', (line) => {
    if (waiting) waiting(line);
    else lines.push(line);
  });
  rl.on('close', () => {
    ended = true;
    waiting?.(null);
  });
  rl.on('SIGINT', onInterrupt);

  /** @param {AbortSignal} [extra] @returns {Promise<string>} */
  function nextLine(extra) {
    const buffered = lines.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    return new Promise((resolve, reject) => {
      const stops = [signal, ...(extra ? [extra] : [])];
      const finish = () => {
        waiting = null;
        for (const s of stops) s.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        finish();
        reject(new CancelledError('Stopped.'));
      };
      if (stops.some((s) => s.aborted)) {
        onAbort();
        return;
      }
      if (ended) {
        reject(inputEnded());
        return;
      }
      for (const s of stops) s.addEventListener('abort', onAbort, { once: true });
      waiting = (line) => {
        finish();
        if (line === null) reject(inputEnded());
        else resolve(line);
      };
    });
  }

  const prompter = {
    /**
     * @param {string} question
     * @param {{ default?: string, signal?: AbortSignal, fresh?: boolean }} [options] `fresh` ignores what was typed
     *   before the question appeared
     * @returns {Promise<string>} trimmed
     */
    async ask(question, options = {}) {
      if (options.fresh && isTerminal) lines.length = 0;
      const text = `${cleanText(question)}${options.default ? ` [${cleanText(options.default)}]` : ''}: `;
      if (isTerminal) {
        rl.setPrompt(text);
        rl.prompt();
      } else {
        stdout.write(text);
      }
      const answer = (await nextLine(options.signal)).trim();
      if (!isTerminal) stdout.write('\n');
      return answer === '' ? (options.default ?? '') : answer;
    },
    /** Like `ask`, but nothing that is typed is shown. @param {string} question */
    async secret(question) {
      stdout.write(`${cleanText(question)} (what you type stays hidden): `);
      muted = true;
      try {
        if (isTerminal) {
          rl.setPrompt('');
          rl.prompt();
        }
        return (await nextLine()).trim();
      } finally {
        muted = false;
        stdout.write('\n');
      }
    },
    /**
     * @param {string} question
     * @param {boolean} [fallback] without it, only a clear answer counts
     * @param {{ signal?: AbortSignal, fresh?: boolean }} [options]
     * @returns {Promise<boolean>}
     */
    async confirm(question, fallback, options = {}) {
      const choices = fallback === undefined ? 'y/n' : fallback ? 'Y/n' : 'y/N';
      for (;;) {
        const answer = (await prompter.ask(`${question} (${choices})`, options)).toLowerCase();
        if (answer === '' && fallback !== undefined) return fallback;
        if (['y', 'yes'].includes(answer)) return true;
        if (['n', 'no'].includes(answer)) return false;
        stdout.write('Please type y or n.\n');
      }
    },
    /**
     * @template T
     * @param {string} question
     * @param {Array<{ value: T, label: string }>} options
     * @param {{ default?: number, signal?: AbortSignal, fresh?: boolean }} [settings] `default`: index
     * @returns {Promise<T>}
     */
    async choose(question, options, settings = {}) {
      options.forEach((option, i) => stdout.write(`  ${i + 1}) ${cleanText(option.label)}\n`));
      const { default: preset, ...rest } = settings;
      for (;;) {
        const answer = await prompter.ask(
          question,
          { ...rest, default: preset === undefined ? undefined : String(preset + 1) },
        );
        const byNumber = /^\d+$/.test(answer) ? options[Number(answer) - 1] : undefined;
        const isMeant = (/** @type {{ value: T }} */ { value }) => String(value).toLowerCase() === answer.toLowerCase();
        const chosen = byNumber ?? options.find(isMeant);
        if (chosen) return chosen.value;
        stdout.write(`Please type a number from 1 to ${options.length}.\n`);
      }
    },
    close() {
      rl.close();
    },
  };
  return prompter;
}

/** @typedef {ReturnType<typeof createPrompter>} Prompter */

function inputEnded() {
  return new ForgeError('The input ended before all questions were answered.', { code: 'E_INPUT_ENDED' });
}
