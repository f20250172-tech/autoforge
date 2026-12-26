import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { DATABASE_FILE } from './database.js';
import { loadFeatures } from './features.js';
import { startTestService } from './testing.js';

const folder = process.argv[2];
const lines = folder && fs.existsSync(folder)
  ? fs.readdirSync(folder).flatMap((name) => fs.readFileSync(path.join(folder, name), 'utf8').split('\n')).filter(Boolean).map((line) => JSON.parse(line))
  : [];
const takesOf = ({ method, pattern }) => lines.find((line) => line.method === method && line.pattern === pattern && line.takes)?.takes ?? '';
const answerOf = ({ method, pattern }) => lines.filter((line) => line.method === method && line.pattern === pattern && line.status < 300)
  .reduce((best, { fields }) => (fields.length > best.length ? fields : best), '');

try {
  const features = await loadFeatures();
  const site = await startTestService(createApp);
  const db = new DatabaseSync(path.join(site.dataDir, DATABASE_FILE));
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'lib\\_%' ESCAPE '\\' ORDER BY rowid").all()
    .map(({ name }) => ({ name, columns: db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(name).map((column) => column.name) }));
  db.close();
  const routes = site.routes().map((route) => ({ ...route, takes: takesOf(route), answer: answerOf(route) }));
  await site.close();
  console.log(JSON.stringify({
    routes, tables, pages: [],
    features: features.map(({ number, file }) => ({ number: Number(number), file, pages: [], widgets: [] })),
  }));
} catch (err) {
  console.error(`The project cannot be described: ${err.message}`);
  process.exitCode = 1;
}
