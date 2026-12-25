import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";

async function setupServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "t-tasks-"));
  const server = createApp({ dataDir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { baseUrl, dataDir };
}

test("GET /api/tasks returns 200 with an empty array initially", async (t) => {
  const { baseUrl } = await setupServer(t);
  const res = await fetch(`${baseUrl}/api/tasks`);
  assert.equal(res.status, 200);
  const tasks = await res.json();
  assert.deepEqual(tasks, []);
});

test("POST /api/tasks creates task and returns 201 with task resource", async (t) => {
  const { baseUrl } = await setupServer(t);
  const res = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Task 1" }),
  });
  assert.equal(res.status, 201);
  const task = await res.json();
  assert.equal(typeof task.id, "number");
  assert.equal(task.title, "Task 1");
  assert.equal(Number(task.completed), 0);
  assert.equal(typeof task.created_at, "string");

  const listRes = await fetch(`${baseUrl}/api/tasks`);
  const tasks = await listRes.json();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, task.id);
});

test("POST /api/tasks returns 400 when title is missing or empty", async (t) => {
  const { baseUrl } = await setupServer(t);

  const missingTitleRes = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(missingTitleRes.status, 400);

  const emptyTitleRes = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "   " }),
  });
  assert.equal(emptyTitleRes.status, 400);
});

test("PATCH /api/tasks/:id updates completion status and returns 200", async (t) => {
  const { baseUrl } = await setupServer(t);
  const createRes = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "To Complete" }),
  });
  const created = await createRes.json();

  const patchRes = await fetch(`${baseUrl}/api/tasks/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ completed: 1 }),
  });
  assert.equal(patchRes.status, 200);
  const updated = await patchRes.json();
  assert.equal(updated.id, created.id);
  assert.equal(Number(updated.completed), 1);
});

test("DELETE /api/tasks/:id deletes task and returns 200", async (t) => {
  const { baseUrl } = await setupServer(t);
  const createRes = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "To Delete" }),
  });
  const created = await createRes.json();

  const deleteRes = await fetch(`${baseUrl}/api/tasks/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(deleteRes.status, 200);

  const listRes = await fetch(`${baseUrl}/api/tasks`);
  const tasks = await listRes.json();
  assert.equal(tasks.length, 0);
});

test("tasks persist in SQLite across server restarts", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "t-tasks-persist-"));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const server1 = createApp({ dataDir });
  await new Promise((resolve) => server1.listen(0, "127.0.0.1", resolve));
  const port1 = server1.address().port;

  await fetch(`http://127.0.0.1:${port1}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Persisted Task" }),
  });
  await new Promise((resolve) => server1.close(resolve));

  const server2 = createApp({ dataDir });
  await new Promise((resolve) => server2.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server2.close(resolve));
  });
  const port2 = server2.address().port;

  const res = await fetch(`http://127.0.0.1:${port2}/api/tasks`);
  assert.equal(res.status, 200);
  const tasks = await res.json();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "Persisted Task");
});
