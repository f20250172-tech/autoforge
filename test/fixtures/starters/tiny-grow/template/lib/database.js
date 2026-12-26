import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DATABASE_FILE = 'app.sqlite';

/** The migrations of each feature run once, in order; one that has run must never change. */
export function openDatabase(folder, _migrations, _now, _warn, features = []) {
  fs.mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, DATABASE_FILE));
  db.exec('CREATE TABLE IF NOT EXISTS lib_migrations (name TEXT PRIMARY KEY, sql TEXT NOT NULL) STRICT');
  for (const { number, migrations } of features) {
    migrations.forEach((sql, i) => {
      const name = `${number}.${i + 1}`;
      const done = db.prepare('SELECT sql FROM lib_migrations WHERE name = ?').get(name);
      if (done && done.sql !== sql) throw new Error(`Migration ${name} has already run on this database and was changed`);
      if (done) return;
      db.exec(sql);
      db.prepare('INSERT INTO lib_migrations (name, sql) VALUES (?, ?)').run(name, sql);
    });
  }
  return {
    run: (sql, ...values) => db.prepare(sql).run(...values),
    get: (sql, ...values) => db.prepare(sql).get(...values),
    all: (sql, ...values) => db.prepare(sql).all(...values),
    close: () => db.close(),
  };
}
