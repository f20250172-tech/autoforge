import { DatabaseSync } from "node:sqlite";
import nodeFs from "node:fs";
import nodePath from "node:path";

export function initDb(dataDir) {
  nodeFs.mkdirSync(dataDir, { recursive: true });
  const dbPath = nodePath.join(dataDir, "database.sqlite");
  const db = new DatabaseSync(dbPath);

  db.exec(`
    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      url TEXT NOT NULL,
      clicks INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  return db;
}

export function createLink(db, { code, url }) {
  const stmt = db.prepare(`
    INSERT INTO links (code, url, clicks, created_at)
    VALUES (?, ?, 0, datetime('now'))
  `);
  stmt.run(code, url);

  return getLinkByCode(db, code);
}

export function getLinkByCode(db, code) {
  const stmt = db.prepare(`
    SELECT id, code, url, clicks, created_at
    FROM links
    WHERE code = ?
  `);
  const row = stmt.get(code);
  return row || null;
}

export function incrementClicks(db, code) {
  const stmt = db.prepare(`
    UPDATE links
    SET clicks = clicks + 1
    WHERE code = ?
  `);
  stmt.run(code);
}

export function getAllLinks(db) {
  const stmt = db.prepare(`
    SELECT id, code, url, clicks, created_at
    FROM links
    ORDER BY datetime(created_at) DESC, id DESC
  `);
  return stmt.all();
}
