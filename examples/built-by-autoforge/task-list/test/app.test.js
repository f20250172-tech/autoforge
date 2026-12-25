import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startServer(t, dataDir) {
  const server = createApp({ dataDir });
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  t.after(() => new Promise((res) => server.close(() => res())));
  return { origin: `http://127.0.0.1:${server.address().port}`, server };
}

test("GET /healthz returns 200 with ok: true", async (t) => {
  const dataDir = createTempDir(t);
  const { origin } = await startServer(t, dataDir);

  const res = await fetch(`${origin}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { ok: true });
});

test("GET / serves static index.html", async (t) => {
  const dataDir = createTempDir(t);
  const { origin } = await startServer(t, dataDir);

  const res = await fetch(`${origin}/`);
  assert.equal(res.status, 200);
  const contentType = res.headers.get("content-type") || "";
  assert.match(contentType, /text\/html/);
  const text = await res.text();
  assert.ok(text.includes("<html") || text.includes("<!DOCTYPE") || text.includes("<body"));
});

test("Unknown API route returns 404 JSON error", async (t) => {
  const dataDir = createTempDir(t);
  const { origin } = await startServer(t, dataDir);

  const res = await fetch(`${origin}/api/unknown-endpoint`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.ok(typeof body.error === "string");
});

test("Task CRUD API flow and validation", async (t) => {
  const dataDir = createTempDir(t);
  const { origin } = await startServer(t, dataDir);

  const badRes = await fetch(`${origin}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "" }),
  });
  assert.equal(badRes.status, 400);

  const postRes = await fetch(`${origin}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test task" }),
  });
  assert.equal(postRes.status, 201);
  const created = await postRes.json();
  assert.equal(created.title, "Test task");
  assert.equal(created.completed, 0);
  assert.ok(created.id !== undefined);

  const listRes = await fetch(`${origin}/api/tasks`);
  assert.equal(listRes.status, 200);
  const tasks = await listRes.json();
  assert.ok(Array.isArray(tasks));
  assert.equal(tasks.length, 1);

  const patchRes = await fetch(`${origin}/api/tasks/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ completed: 1 }),
  });
  assert.equal(patchRes.status, 200);
  const updated = await patchRes.json();
  assert.equal(updated.completed, 1);

  const delRes = await fetch(`${origin}/api/tasks/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 200);

  const emptyRes = await fetch(`${origin}/api/tasks`);
  const remaining = await emptyRes.json();
  assert.equal(remaining.length, 0);
});

test("persists tasks across app restarts", async (t) => {
  const dataDir = createTempDir(t);

  const s1 = createApp({ dataDir });
  await new Promise((res) => s1.listen(0, "127.0.0.1", res));
  t.after(() => new Promise((res) => s1.close(() => res())));
  const origin1 = `http://127.0.0.1:${s1.address().port}`;

  const postRes = await fetch(`${origin1}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Persistent Task" }),
  });
  assert.equal(postRes.status, 201);

  await new Promise((res) => s1.close(res));

  const s2 = createApp({ dataDir });
  await new Promise((res) => s2.listen(0, "127.0.0.1", res));
  t.after(() => new Promise((res) => s2.close(() => res())));
  const origin2 = `http://127.0.0.1:${s2.address().port}`;

  const getRes = await fetch(`${origin2}/api/tasks`);
  assert.equal(getRes.status, 200);
  const tasks = await getRes.json();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "Persistent Task");
});
