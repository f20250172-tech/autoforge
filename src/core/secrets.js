// @ts-check
/**
 * API keys encrypted at rest in the `secrets` table.
 *
 * AES-256-GCM with a random 32-byte key kept in a separate file, so that a copied or leaked database alone reveals
 * nothing but the masked hints. The secret's name is authenticated together with the value: a ciphertext moved to
 * another row does not decrypt, so nobody can redirect one provider's key to another by editing the database.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { systemClock } from './clock.js';
import { ConfigError, ValidationError, errorMessage } from './errors.js';
import { maskSecret } from './util.js';

/** @typedef {import('../types.js').Clock} Clock */
/** @typedef {import('../types.js').Db} Db */
/** @typedef {import('../types.js').SecretStore} SecretStore */

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Keys and header values of model providers; they are changed together with the provider. */
const PROVIDER_PREFIX = 'llm.';

/** Whether a person may see and change the secret by its name. @param {string} name */
export function isPersonalSecret(name) {
  return !name.startsWith(PROVIDER_PREFIX);
}

/**
 * Check the name of a secret that a person stores, such as the secret of a webhook.
 * @param {string} name
 * @throws {ValidationError}
 */
export function assertPersonalSecretName(name) {
  if (!isPersonalSecret(name)) {
    throw new ValidationError(`"${PROVIDER_PREFIX}…" is reserved for model providers. Change the provider instead.`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) {
    throw new ValidationError('The name of a secret has 1 to 100 letters, digits, dots, dashes and underscores.');
  }
}

/**
 * Secret store over the `secrets` table.
 *
 * The key file is created by the first `set()` and read again on every use: restoring it from a backup takes effect
 * without a restart, and a key that no longer exists on disk is never used to encrypt anything.
 * `get()` throws ConfigError when a stored secret cannot be decrypted; `has`, `hint` and `list` never need the key.
 * @param {Db} db
 * @param {string} keyFile
 * @param {Clock} [clock]
 * @returns {SecretStore}
 */
export function createSecretStore(db, keyFile, clock = systemClock) {
  return {
    set(name, value) {
      if (typeof name !== 'string' || name === '') throw new ValidationError('A secret needs a non-empty name.');
      if (typeof value !== 'string' || value === '') {
        throw new ValidationError(`The secret "${name}" must be non-empty text. Use delete() to remove it.`);
      }
      const key = readKey(keyFile) ?? createKey(keyFile);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(name, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      db.run(
        `INSERT INTO secrets (name, ciphertext, iv, tag, hint, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag,
           hint = excluded.hint, updated_at = excluded.updated_at`,
        [name, ciphertext, iv, cipher.getAuthTag(), maskSecret(value), clock.now()],
      );
    },
    get(name) {
      const row = /** @type {{ ciphertext: Uint8Array, iv: Uint8Array, tag: Uint8Array } | undefined} */ (
        db.get('SELECT ciphertext, iv, tag FROM secrets WHERE name = ?', [name])
      );
      if (!row) return undefined;
      const key = readKey(keyFile);
      if (!key) {
        throw new ConfigError(
          `The secret "${name}" cannot be read because the key file ${keyFile} is missing. ` +
            'Restore that file from a backup, or enter the secret again.',
          { name, keyFile },
        );
      }
      try {
        const decipher = createDecipheriv(ALGORITHM, key, row.iv, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(name, 'utf8'));
        decipher.setAuthTag(row.tag);
        return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString('utf8');
      } catch {
        // The crypto error ("unable to authenticate data") says nothing the person could act on.
        throw new ConfigError(
          `The secret "${name}" cannot be decrypted: the key file ${keyFile} does not belong to this database, or ` +
            'the stored value is damaged. Restore the matching key file, or enter the secret again.',
          { name, keyFile },
        );
      }
    },
    has(name) {
      return db.get('SELECT 1 FROM secrets WHERE name = ?', [name]) !== undefined;
    },
    delete(name) {
      db.run('DELETE FROM secrets WHERE name = ?', [name]);
    },
    hint(name) {
      const row = /** @type {{ hint: string } | undefined} */ (
        db.get('SELECT hint FROM secrets WHERE name = ?', [name])
      );
      return row?.hint;
    },
    list() {
      return /** @type {{ name: string, hint: string, updatedAt: number }[]} */ (
        db.all('SELECT name, hint, updated_at AS updatedAt FROM secrets ORDER BY name')
      );
    },
  };
}

/**
 * @param {string} keyFile
 * @returns {Buffer | undefined} undefined when the file does not exist
 */
function readKey(keyFile) {
  let key;
  try {
    key = fs.readFileSync(keyFile);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return undefined;
    throw new ConfigError(`Cannot read the key file ${keyFile}: ${errorMessage(err)}. Check its permissions.`, {
      keyFile,
    });
  }
  if (key.length !== KEY_BYTES) {
    // Not replaced automatically: a good copy may still exist, and overwriting would end any chance of recovery.
    throw new ConfigError(
      `The key file ${keyFile} is damaged (${key.length} bytes instead of ${KEY_BYTES}). Restore it from a backup, ` +
        'or delete it and enter your API keys again.',
      { keyFile, bytes: key.length },
    );
  }
  return key;
}

/**
 * Create the key file unless another process does so first; either way return the key that is on disk.
 * @param {string} keyFile
 * @returns {Buffer}
 */
function createKey(keyFile) {
  const key = randomBytes(KEY_BYTES);
  // Written under a temporary name and then linked: the key file appears complete or not at all, and linking fails
  // if it exists. A plain exclusive write would let another process read it while it is still empty.
  const temporary = `${keyFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(temporary, key, { mode: 0o600, flag: 'wx', flush: true });
    try {
      fs.linkSync(temporary, keyFile);
    } catch (err) {
      // Some file systems (exFAT, network shares) have no hard links.
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') {
        fs.writeFileSync(keyFile, key, { mode: 0o600, flag: 'wx', flush: true });
      }
    }
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') {
      throw new ConfigError(
        `Cannot create the key file ${keyFile}: ${errorMessage(err)}. Make its folder writable and try again.`,
        { keyFile },
      );
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  const stored = readKey(keyFile);
  if (!stored) throw new ConfigError(`The key file ${keyFile} disappeared while it was being created. Try again.`);
  return stored;
}
