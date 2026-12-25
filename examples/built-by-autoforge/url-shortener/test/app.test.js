import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createApp } from "../src/app.js";

function startTestServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "url-shortener-test-"));
  const server = createApp({ dataDir });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const baseUrl = `http://127.0.0.1:${address.port}`;
      resolve({
        baseUrl,
        server,
        cleanup: () => {
          server.close();
          try {
            fs.rmSync(dataDir, { recursive: true, force: true });
          } catch {}
        },
      });
    });
    server.on("error", reject);
  });
}

test("GET /healthz returns ok", async (t) => {
  const { baseUrl, cleanup } = await startTestServer();
  t.after(cleanup);

  const res = await fetch(`${baseUrl}/healthz`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(json, { ok: true });
});

test("POST /api/links validates URL and creates short link, and GET /api/links lists them", async (t) => {
  const { baseUrl, cleanup } = await startTestServer();
  t.after(cleanup);

  // Invalid URL (ftp)
  const badRes = await fetch(`${baseUrl}/api/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "ftp://example.com" }),
  });
  assert.equal(badRes.status, 400);

  // Missing URL / invalid JSON
  const missingRes = await fetch(`${baseUrl}/api/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(missingRes.status, 400);

  // Valid URL
  const postRes = await fetch(`${baseUrl}/api/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/path?foo=bar" }),
  });
  assert.equal(postRes.status, 201);
  const link = await postRes.json();
  assert.match(link.code, /^[a-zA-Z0-9]{6}$/);
  assert.equal(link.url, "https://example.com/path?foo=bar");
  assert.equal(link.clicks, 0);
  assert.ok(link.created_at);

  // List links
  const listRes = await fetch(`${baseUrl}/api/links`);
  assert.equal(listRes.status, 200);
  const links = await listRes.json();
  assert.equal(Array.isArray(links), true);
  assert.equal(links.length, 1);
  assert.equal(links[0].code, link.code);
});

test("GET /:code redirects with 302 and increments clicks, 404 for unknown", async (t) => {
  const { baseUrl, cleanup } = await startTestServer();
  t.after(cleanup);

  const targetUrl = "https://example.org/";
  const postRes = await fetch(`${baseUrl}/api/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: targetUrl }),
  });
  const link = await postRes.json();

  // Unknown code -> 404
  const unknownRes = await fetch(`${baseUrl}/ABC123`, { redirect: "manual" });
  assert.equal(unknownRes.status, 404);

  // Known code -> 302
  const redirRes = await fetch(`${baseUrl}/${link.code}`, { redirect: "manual" });
  assert.equal(redirRes.status, 302);
  assert.equal(redirRes.headers.get("location"), targetUrl);

  // Check clicks incremented
  const listRes = await fetch(`${baseUrl}/api/links`);
  const links = await listRes.json();
  assert.equal(links[0].clicks, 1);
});

test("GET / serves the web UI HTML page", async (t) => {
  const { baseUrl, cleanup } = await startTestServer();
  t.after(cleanup);

  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<html/i);
});
