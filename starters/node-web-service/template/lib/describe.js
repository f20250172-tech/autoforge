// @ts-check
/**
 * `node lib/describe.js [folder of the record]`: what the project consists of, as one line of JSON for AutoForge. It is
 * measured on the service, started with an empty database, and not guessed from the code: routes, tables, pages and
 * features. `takes` and `answer` of a route hold the names of the fields that it was sent and that it answered in the
 * tests, when they were recorded.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openExisting } from './database.js';
import { errorMessage } from './errors.js';
import { loadFeatures } from './features.js';
import { readTags } from './html.js';
import { readRecord } from './record.js';
import { startTestService } from './testing.js';

const ROOT = path.join(import.meta.dirname, '..');

/** @param {string} dataDir @returns {{ name: string, columns: string[] }[]} */
function readTables(dataDir) {
  const db = openExisting(dataDir);
  try {
    return db.all(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'lib\\_%' ESCAPE '\\'
      AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY rowid`).map(({ name }) => ({
      name, columns: db.all('SELECT name FROM pragma_table_info(?) ORDER BY cid', name).map((column) => column.name),
    }));
  } finally {
    db.close();
  }
}

/** @param {string} publicDir @param {import('./features.js').FeaturePage[]} listed */
function readPages(publicDir, listed) {
  if (!fs.existsSync(publicDir)) return [];
  return fs.readdirSync(publicDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.html$/i.test(entry.name))
    .map((entry) => path.relative(publicDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((name) => !name.startsWith('lib/')).sort()
    .map((name) => {
      const address = `/${name}`;
      const known = listed.find((page) => page.address.replace(/\/$/, '/index.html') === address);
      const tags = readTags(fs.readFileSync(path.join(publicDir, name), 'utf8'));
      /** @param {RegExp} tag @param {string} attribute */
      const all = (tag, attribute) => [...new Set(tags.filter((one) => tag.test(one.name))
        .flatMap((one) => one.attributes.get(attribute) || []))];
      return {
        address,
        title: known?.title ?? tags.find((tag) => tag.name === 'title')?.content.trim() ?? '',
        owner: known?.owner ?? false,
        ids: all(/./, 'id'),
        fields: all(/^(?:input|select|textarea)$/, 'name'),
        scripts: all(/^script$/, 'src'),
      };
    });
}

/**
 * The fullest successful answer, and the fullest request that was not refused: an empty list says less than one with
 * entries, and a request that leaves out what is optional less than one that has it.
 * @param {import('./record.js').RecordLine[]} all @param {string} method @param {string} pattern
 */
function recorded(all, method, pattern) {
  const lines = all.filter((line) => line.method === method && line.pattern === pattern);
  const fullest = (/** @type {unknown[]} */ texts) => texts.map((text) => String(text ?? ''))
    .reduce((best, text) => (text.length > best.length ? text : best), '');
  return {
    takes: fullest(lines.map((line) => line.takes)),
    answer: fullest(lines.filter(({ status }) => status >= 200 && status < 300).map((line) => line.fields)),
  };
}

/** @param {string} [record] a folder that was named in TEST_RECORD while the tests ran */
export async function describeProject(record) {
  const lines = record ? readRecord(record) : [];
  const { createApp } = await import(new URL('../src/app.js', import.meta.url).href);
  const features = await loadFeatures();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'describe-'));
  try {
    const site = await startTestService(createApp, { dataDir });
    try {
      return {
        routes: site.routes().map(({ method, pattern, admin }) => (
          { method, pattern, admin, ...recorded(lines, method, pattern) })),
        tables: readTables(dataDir),
        pages: readPages(path.join(ROOT, 'public'), features.flatMap((feature) => feature.pages)),
        features: features.map(({ number, file, pages, widgets }) => ({ number: Number(number), file, pages, widgets })),
      };
    } finally {
      await site.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const print = process.stdout.write.bind(process.stdout);
  // What the project prints meanwhile must not stand between the reader and the one line.
  process.stdout.write = /** @type {typeof process.stdout.write} */ (process.stderr.write.bind(process.stderr));
  try {
    const line = `${JSON.stringify(await describeProject(process.argv[2]))}\n`;
    print(line, () => process.exit(0)); // also when the project left a timer running
  } catch (err) {
    console.error(`The project cannot be described: ${errorMessage(err)}`);
    process.exit(1);
  }
}
