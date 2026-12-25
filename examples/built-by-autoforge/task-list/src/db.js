import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function initDatabase(dataDir) {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const dbPath = path.join(dataDir, "tasks.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  return db;
}

export function getAllTasks(db) {
  const stmt = db.prepare("SELECT id, title, completed, created_at FROM tasks ORDER BY id ASC");
  return stmt.all();
}

export function getTaskById(db, id) {
  const stmt = db.prepare("SELECT id, title, completed, created_at FROM tasks WHERE id = ?");
  const row = stmt.get(Number(id));
  return row ?? null;
}

export function createTask(db, title) {
  const stmt = db.prepare("INSERT INTO tasks (title) VALUES (?)");
  const info = stmt.run(title);
  return getTaskById(db, info.lastInsertRowid);
}

export function updateTask(db, id, completed) {
  const numId = Number(id);
  const compVal = (completed === true || Number(completed) === 1) ? 1 : 0;
  const stmt = db.prepare("UPDATE tasks SET completed = ? WHERE id = ?");
  const info = stmt.run(compVal, numId);
  if (info.changes === 0) {
    return null;
  }
  return getTaskById(db, numId);
}

export function deleteTask(db, id) {
  const numId = Number(id);
  const stmt = db.prepare("DELETE FROM tasks WHERE id = ?");
  const info = stmt.run(numId);
  return info.changes > 0;
}
