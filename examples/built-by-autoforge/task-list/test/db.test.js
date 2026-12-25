import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  initDatabase,
  getAllTasks,
  createTask,
  getTaskById,
  updateTask,
  deleteTask
} from "../src/db.js";

test("Database initialization and CRUD operations", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-test-"));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const db = initDatabase(tmpDir);

  await t.test("getAllTasks returns empty array initially", () => {
    const tasks = getAllTasks(db);
    assert.deepEqual(tasks, []);
  });

  await t.test("createTask creates and returns a task", () => {
    const task = createTask(db, "Test task 1");
    assert.equal(typeof task.id, "number");
    assert.equal(task.title, "Test task 1");
    assert.equal(task.completed, 0);
    assert.ok(task.created_at);
  });

  await t.test("getAllTasks returns created tasks", () => {
    createTask(db, "Test task 2");
    const tasks = getAllTasks(db);
    assert.equal(tasks.length, 2);
    assert.equal(tasks[1].title, "Test task 2");
  });

  await t.test("getTaskById returns the correct task or null", () => {
    const task = createTask(db, "Find me");
    const found = getTaskById(db, task.id);
    assert.equal(found.title, "Find me");

    const notFound = getTaskById(db, 999999);
    assert.equal(notFound, null);
  });

  await t.test("updateTask modifies completion state", () => {
    const task = createTask(db, "Complete me");
    assert.equal(task.completed, 0);

    const updated = updateTask(db, task.id, 1);
    assert.equal(updated.completed, 1);

    const fetched = getTaskById(db, task.id);
    assert.equal(fetched.completed, 1);

    const missingUpdate = updateTask(db, 999999, 1);
    assert.equal(missingUpdate, null);
  });

  await t.test("deleteTask removes task and reports success", () => {
    const task = createTask(db, "Delete me");
    const deleted = deleteTask(db, task.id);
    assert.equal(deleted, true);

    const found = getTaskById(db, task.id);
    assert.equal(found, null);

    const deleteAgain = deleteTask(db, task.id);
    assert.equal(deleteAgain, false);
  });

  await t.test("database persistence across initialization", () => {
    const task = createTask(db, "Persistent task");
    db.close();

    const db2 = initDatabase(tmpDir);
    t.after(() => db2.close());

    const found = getTaskById(db2, task.id);
    assert.equal(found.title, "Persistent task");
  });
});
