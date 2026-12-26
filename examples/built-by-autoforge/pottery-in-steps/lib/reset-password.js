// @ts-check
/**
 * `npm run reset-password`: the way back in when the password is lost, or while strangers use up all sign-in attempts.
 * Sets a new password, signs everybody out and prints a link that signs in once within 15 minutes. Works while the
 * service is running. Whoever can start this can read the database anyway, so nothing is asked.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetAccount } from './auth.js';
import { openExisting } from './database.js';
import { errorMessage } from './errors.js';
import { readEnvironment, readSettings } from './settings.js';

const ROOT = path.join(import.meta.dirname, '..');

/**
 * @param {string} dataDir @param {import('./auth.js').Cost} [cost] lowered by tests only
 * @returns {{ password: string, token: string }} new password, secret part of the link
 */
export function resetPassword(dataDir, cost) {
  const db = openExisting(dataDir);
  try {
    return resetAccount(db, Date.now(), cost);
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { dataDir, publicUrl, port } = readSettings(readEnvironment(ROOT));
    const { password, token } = resetPassword(path.resolve(ROOT, dataDir));
    // Behind the #, so that the secret part reaches neither a log nor a program that opens links to preview them.
    const links = [...new Set([publicUrl || `http://localhost:${port}`, `http://localhost:${port}`])]
      .map((address) => `${address}/lib/sign-in.html#${token}`);
    console.log(`New password: ${password}\nEverybody was signed out.\n\n`
      + 'To sign in now, open this link in your browser. It works once, within 15 minutes, while the service runs:\n\n'
      + `  ${links.join('\n  or on this computer: ')}\n\n`
      + 'Then choose your own password.');
  } catch (err) {
    console.error(`The password was not changed: ${errorMessage(err)}`);
    process.exitCode = 1;
  }
}
