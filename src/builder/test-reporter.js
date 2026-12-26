// @ts-check
/**
 * A reporter for `node --test` that writes one JSON object about what the readable report does not say: tests that
 * were registered but never reported (something ended the process first), the file of every test that passed or was
 * skipped, with the reason, what a test wanted to tell a person (`NOTE: …` as a diagnostic), and how long the run stood still. Used by `test-run.js` next to the TAP reporter.
 *
 * It also enforces the limit for a single test. The option `--test-timeout` cannot do that: Node.js applies it to a whole
 * test file, so many short tests in one file would be cancelled. Here the clock starts again whenever a test starts or
 * ends. When nothing has happened for the whole limit, a test hangs or takes too long, and the process of its file is
 * stopped; the other files still run. The files have to run one after another for this.
 */
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {{ name: string, file: string }} TestName */
/**
 * @typedef {{ lost: TestName[], skipped: Array<TestName & { reason: string }>, passed: TestName[], failed: TestName[], overdue: TestName[], told: Array<{ file: string, text: string }>, longestMs: number }} Registry
 *   `skipped`: also those marked todo, whose reason is ''; `passed`, `failed`: top-level tests that ran to their end;
 *   `overdue`: tests that were stopped at the limit; `told`: see `NOTE`; `longestMs`: the longest time without a test starting or ending
 */

/** How a test marks a diagnostic that a person should read. What code prints is no diagnostic and never counts. */
const NOTE = 'NOTE: ';
/** A test can write as much as it likes. */
const MAX_TOLD = 200;

/** How often a process is looked for that has not even written its first note. */
const RETRY_MS = 50;

/**
 * Stop the process of a test file.
 * @param {string} notesDir written by `test-guard.js` @param {string} file absolute
 * @returns {boolean} whether it was found
 */
function stopFile(notesDir, file) {
  const names = fs.readdirSync(notesDir);
  for (const name of names.filter((n) => n.endsWith('.started') && !names.includes(n.replace(/started$/, 'finished')))) {
    try {
      const note = JSON.parse(fs.readFileSync(path.join(notesDir, name), 'utf8'));
      // Only the file in question: the number of a process that ended earlier may belong to another program by now.
      if (fs.realpathSync(note.file) !== fs.realpathSync(file)) continue;
      process.kill(note.pid, 'SIGKILL');
      return true;
    } catch {
      // It ended by itself in this moment, or its note is not complete yet.
    }
  }
  return false;
}

/**
 * The runner of Node.js loads reporters by their default export, hence the exception from the style rules.
 * @param {AsyncIterable<{ type: string, data: any }>} source
 */
export default async function* reportRegistry(source) {
  const options = new URL(import.meta.url).searchParams;
  const limitMs = Number(options.get('limit') ?? 0);
  /** @type {Map<string, TestName & { open: number, running: boolean }>} */
  const registered = new Map();
  /** @type {Registry['skipped']} */
  const skipped = [];
  /** @type {TestName[]} */
  const passed = [];
  /** @type {TestName[]} */
  const failed = [];
  /** @type {TestName[]} */
  const overdue = [];
  /** @type {Registry['told']} */
  const told = [];
  let longestMs = 0;
  let last = Date.now();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const stop = () => {
    // The test that started last is the one that hangs; the entries before it are the suites and the file it is in.
    const { name, file } = [...registered.values()].filter((entry) => entry.running).at(-1) ?? { name: '', file: '' };
    if (stopFile(options.get('notes') ?? '', file)) overdue.push({ name, file });
    else timer = setTimeout(stop, RETRY_MS);
  };
  for await (const { type, data } of source) {
    if (type === 'test:enqueue' || type === 'test:dequeue' || type === 'test:complete') {
      const key = JSON.stringify([data.file, data.nesting, data.line, data.column, data.name]);
      const entry = registered.get(key) ?? { name: data.name, file: data.file ?? '', open: 0, running: false };
      if (type !== 'test:dequeue') entry.open += type === 'test:enqueue' ? 1 : -1;
      if (type === 'test:dequeue') registered.delete(key); // to the end: the order is that of the starts
      entry.running = type === 'test:dequeue';
      registered.set(key, entry);
      if (type !== 'test:enqueue') {
        const now = Date.now();
        longestMs = Math.max(longestMs, now - last);
        last = now;
        clearTimeout(timer);
        if (limitMs > 0) timer = setTimeout(stop, limitMs);
      }
    } else if (type === 'test:pass' || type === 'test:fail') {
      const { name, file = '', skip, todo } = data;
      // A test that ends itself with an error after t.skip() is reported as failed and counted as skipped.
      if (skip !== undefined || (todo !== undefined && type === 'test:pass')) skipped.push({ name, file, reason: typeof skip === 'string' ? skip : '' });
      else if (type === 'test:pass' && data.nesting === 0) passed.push({ name, file });
      else if (type === 'test:fail' && data.nesting === 0) failed.push({ name, file });
    } else if (type === 'test:diagnostic' && told.length < MAX_TOLD && String(data.message).startsWith(NOTE)) {
      told.push({ file: data.file ?? '', text: data.message.slice(NOTE.length) });
    }
  }
  clearTimeout(timer);
  const lost = [...registered.values()].filter((entry) => entry.open > 0).map(({ name, file }) => ({ name, file }));
  yield JSON.stringify({ lost, skipped, passed, failed, overdue, told, longestMs });
}
