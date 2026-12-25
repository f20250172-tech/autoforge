// @ts-check
/**
 * Set a new admin password: `npm run set-password`
 *
 *   node scripts/set-admin-password.js [--username NAME] [NEW_PASSWORD]
 *
 * Without a password on the command line it is asked for (hidden), or read from standard input when that is a pipe.
 * Asking is safer: arguments end up in the shell history. All sessions of the user are signed out. May be used while
 * the site is running.
 */
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createAuth, passwordProblem } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { loadEnv, parseVar } from '../src/env.js';
import { migrate } from '../src/schema.js';
import { errorMessage } from '../src/util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * One reader for all questions: a second one would lose lines that arrived together with the first answer.
 * @returns {{ ask: (question: string) => Promise<string>, close: () => void }} answers are not echoed on a terminal
 */
function createPrompt() {
  const terminal = process.stdin.isTTY === true;
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = readline.createInterface({ input: process.stdin, output: silent, terminal });
  const lines = input[Symbol.asyncIterator]();
  return {
    async ask(question) {
      if (terminal) process.stdout.write(question);
      const { value, done } = await lines.next();
      if (terminal) process.stdout.write('\n');
      if (done) throw new Error('Cancelled; nothing was changed.');
      return value;
    },
    close: () => input.close(),
  };
}

/** @param {string} username @returns {Promise<string>} */
async function askForPassword(username) {
  const prompt = createPrompt();
  try {
    const password = await prompt.ask(`New password for "${username}": `);
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);
    if (process.stdin.isTTY && (await prompt.ask('Repeat the password: ')) !== password) {
      throw new Error('The passwords are different.');
    }
    return password;
  } finally {
    prompt.close();
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { username: { type: 'string', short: 'u' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || positionals.length > 1) {
    console.log('Usage: node scripts/set-admin-password.js [--username NAME] [NEW_PASSWORD]');
    if (!values.help) process.exitCode = 1;
    return;
  }

  const env = loadEnv({ cwd: ROOT });
  const username = values.username ?? env.ADMIN_USERNAME;
  try {
    parseVar('ADMIN_USERNAME', username);
  } catch (err) {
    throw new Error(`The user name ${errorMessage(err)}`);
  }

  const password = positionals[0] ?? await askForPassword(username);

  const db = openDb(path.join(env.DATA_DIR, 'site.db'));
  try {
    migrate(db);
    const { created } = await createAuth({ db }).setPassword(username, password);
    console.log(created
      ? `Admin user "${username}" created.`
      : `Password of "${username}" changed; all its sessions were signed out.`);
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(errorMessage(err));
  process.exitCode = 1;
});
