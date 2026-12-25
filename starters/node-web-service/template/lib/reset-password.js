// @ts-check
/**
 * `npm run reset-password`: the way back in when the password is lost, or while strangers use up all sign-in attempts.
 * Works while the service is running. Whoever can
 * start this can read the database anyway, so nothing is asked.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generatePassword, replacePassword } from './auth.js';
import { openExisting } from './database.js';
import { errorMessage } from './errors.js';
import { readEnvironment, readSettings } from './settings.js';

const ROOT = path.join(import.meta.dirname, '..');

/** @param {string} dataDir @returns {string} the new password; everybody is signed out */
export function resetPassword(dataDir) {
  const db = openExisting(dataDir);
  try {
    const password = generatePassword();
    replacePassword(db, password, Date.now());
    return password;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { dataDir } = readSettings(readEnvironment(ROOT));
    console.log(`New password: ${resetPassword(path.resolve(ROOT, dataDir))}\nEverybody was signed out.`);
  } catch (err) {
    console.error(`The password was not changed: ${errorMessage(err)}`);
    process.exitCode = 1;
  }
}
