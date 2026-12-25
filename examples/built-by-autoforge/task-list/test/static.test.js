import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { serveStaticFile } from "../src/static.js";

test("serves index.html for GET /", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "static-test-"));
  fs.writeFileSync(path.join(tmpDir, "index.html"), "<h1>Index Page</h1>");

  const server = http.createServer((req, res) => {
    serveStaticFile(req, res, tmpDir);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/html/);
  const text = await res.text();
  assert.equal(text, "<h1>Index Page</h1>");
});

test("serves static JS and CSS files with correct MIME types", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "static-test-"));
  fs.writeFileSync(path.join(tmpDir, "app.js"), "console.log('hi');");
  fs.writeFileSync(path.join(tmpDir, "style.css"), "body { margin: 0; }");

  const server = http.createServer((req, res) => {
    serveStaticFile(req, res, tmpDir);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const jsRes = await fetch(`${baseUrl}/app.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get("content-type") || "", /javascript/);
  assert.equal(await jsRes.text(), "console.log('hi');");

  const cssRes = await fetch(`${baseUrl}/style.css`);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get("content-type") || "", /text\/css/);
  assert.equal(await cssRes.text(), "body { margin: 0; }");
});

test("returns 404 for non-existent files", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "static-test-"));

  const server = http.createServer((req, res) => {
    serveStaticFile(req, res, tmpDir);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const res = await fetch(`${baseUrl}/missing.html`);
  assert.equal(res.status, 404);
});

test("prevents path traversal outside public directory", async (t) => {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "static-parent-"));
  const publicDir = path.join(parentDir, "public");
  fs.mkdirSync(publicDir);

  const secretPath = path.join(parentDir, "secret.txt");
  fs.writeFileSync(secretPath, "SECRET_DATA");
  fs.writeFileSync(path.join(publicDir, "index.html"), "PUBLIC_DATA");

  const server = http.createServer((req, res) => {
    serveStaticFile(req, res, publicDir);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(() => {
    server.close();
    fs.rmSync(parentDir, { recursive: true, force: true });
  });

  const res1 = await fetch(`${baseUrl}/../secret.txt`);
  assert.notEqual(res1.status, 200);
  const text1 = await res1.text();
  assert.notEqual(text1, "SECRET_DATA");

  const res2 = await fetch(`${baseUrl}/%2e%2e%2fsecret.txt`);
  assert.notEqual(res2.status, 200);
  const text2 = await res2.text();
  assert.notEqual(text2, "SECRET_DATA");
});
