// @ts-check
/**
 * Set a new admin password: `npm run set-password`
 *
 *   node scripts/set-admin-password.js [--username NAME] [--new-site] [NEW_PASSWORD]
 *
 * Works on the site in DATA_DIR. When there is none it stops: on a hosted site the variable is often missing in the
 * console, and a second, empty site would get the password. `--new-site` makes one on purpose, before the first start.
 *
 * Without a password on the command line it is asked for (hidden), or read from standard input when that is a pipe.
 * Asking is safer: arguments end up in the shell history. All sessions of the user are signed out, and all browsers
 * count as new. May be used while the site is running.
 *
 * Prints a link that signs in once within 15 minutes and makes that browser a known one. It works while strangers use up
 * all sign-in attempts, so whoever can run this command always gets in.
 */
import fs from 'node:fs';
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

/** Whether the file is a database of this site. @param {string} file */
function isSite(file) {
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) return false;
  const db = openDb(file);
  try {
    return db.get("SELECT 1 AS yes FROM sqlite_schema WHERE type = 'table' AND name = 'admin_users'") !== undefined;
  } finally {
    db.close();
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      username: { type: 'string', short: 'u' }, 'new-site': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals.length > 1) {
    console.log('Usage: node scripts/set-admin-password.js [--username NAME] [--new-site] [NEW_PASSWORD]');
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

  const file = path.join(env.DATA_DIR, 'site.db');
  // Checked before anything is asked or written.
  if (!values['new-site'] && !isSite(file)) {
    throw new Error(`There is no site in ${env.DATA_DIR}. Set DATA_DIR to the data folder of the site.`);
  }

  const password = positionals[0] ?? await askForPassword(username);

  const db = openDb(file);
  try {
    migrate(db);
    const auth = createAuth({ db });
    const { created } = await auth.setPassword(username, password);
    const link = auth.createLink(username);
    console.log(created
      ? `Admin user "${username}" created.`
      : `Password of "${username}" changed; all its sessions were signed out.`);
    console.log(`Changed the site in ${env.DATA_DIR}`);
    // Behind the #, so that the secret part reaches neither a log nor a program that opens links to preview them.
    const local = `http://localhost:${env.PORT}`;
    const addresses = [...new Set([env.explicit.includes('PUBLIC_URL') ? env.PUBLIC_URL : local, local])];
    console.log('\nTo sign in now, open this link in your browser. It works once, within 15 minutes, while the site runs:'
      + `\n\n  ${addresses.map((address) => `${address}/admin/#/sign-in/${link}`).join('\n  or on this computer: ')}\n`);
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(errorMessage(err));
  process.exitCode = 1;
});
