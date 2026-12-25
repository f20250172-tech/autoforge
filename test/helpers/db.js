// @ts-check
/** Migrated databases for tests. The caller closes them. */
import path from 'node:path';
import { openDatabase } from '../../src/core/db.js';

/**
 * @param {import('../../src/types.js').Clock} [clock]
 * @returns {import('../../src/types.js').Db} in-memory database with the full schema
 */
export function createTestDb(clock) {
  return openDatabase(':memory:', clock);
}

/**
 * @param {string} dir directory for the file `test.db` (see `useTempDir`); calling again opens a second connection
 * @param {import('../../src/types.js').Clock} [clock]
 * @returns {import('../../src/types.js').Db} file database with the full schema
 */
export function createTestDbFile(dir, clock) {
  return openDatabase(path.join(dir, 'test.db'), clock);
}
