// @ts-check
/**
 * Backup of the database: `npm run backup`. Safe while the site is running.
 *
 *   node scripts/backup.js [--keep 7]
 *
 * Writes DATA_DIR/backups/site-YYYYMMDD-HHMMSS.db (local time), a complete database in a single file, and removes all
 * but the newest ones. The site itself makes one every day and has a "Back up now" button (src/backup.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { BACKUPS_KEPT, backupDatabase } from '../src/backup.js';
import { loadEnv } from '../src/env.js';
import { errorMessage } from '../src/util.js';

export { BACKUPS_KEPT, backupDatabase, backupStamp, isBackupDue, listBackups } from '../src/backup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const { values } = parseArgs({ options: { keep: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log('Usage: node scripts/backup.js [--keep NUMBER]   (default: keep the newest 7)');
    return;
  }
  const { DATA_DIR } = loadEnv({ cwd: ROOT });
  const keep = values.keep === undefined ? BACKUPS_KEPT : Number(values.keep);
  const { file, size, removed } = await backupDatabase({ dataDir: DATA_DIR, keep });
  console.log(file);
  console.log(`${Math.max(1, Math.round(size / 1024))} KB. Copy it to another device from time to time.`);
  if (removed.length > 0) console.log(`Removed ${removed.length} old backup(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(errorMessage(err));
    process.exitCode = 1;
  });
}
