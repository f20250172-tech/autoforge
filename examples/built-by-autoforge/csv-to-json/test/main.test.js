import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { main } from "../src/main.js";

function createMockIo() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: {
      write(str) {
        stdout += str;
      }
    },
    stderr: {
      write(str) {
        stderr += str;
      }
    },
    getStdout() {
      return stdout;
    },
    getStderr() {
      return stderr;
    }
  };
}

test("F1: basic CSV to JSON conversion to stdout", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "csvkit-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const csvPath = path.join(tmpDir, "data.csv");
  fs.writeFileSync(csvPath, "name,age\nAlice,30\nBob,25\n");

  const io = createMockIo();
  const exitCode = await main([csvPath], io);

  assert.equal(exitCode, 0);
  const parsed = JSON.parse(io.getStdout());
  assert.deepEqual(parsed, [
    { name: "Alice", age: "30" },
    { name: "Bob", age: "25" }
  ]);
});

test("F1: RFC 4180 parsing with embedded commas, quotes, and newlines", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "csvkit-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const csvPath = path.join(tmpDir, "complex.csv");
  fs.writeFileSync(
    csvPath,
    'description,note\n"hello ""world"", nicely","line1\nline2"\n'
  );

  const io = createMockIo();
  const exitCode = await main([csvPath], io);

  assert.equal(exitCode, 0);
  const parsed = JSON.parse(io.getStdout());
  assert.equal(parsed[0].description, 'hello "world", nicely');
  assert.equal(parsed[0].note, "line1\nline2");
});

test("F2: filtering rows and selecting columns", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "csvkit-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const csvPath = path.join(tmpDir, "users.csv");
  fs.writeFileSync(
    csvPath,
    "name,email,status,age\nAlice,alice@example.com,active,30\nBob,bob@example.com,inactive,25\nCharlie,charlie@example.com,active,30\n"
  );

  const io = createMockIo();
  const exitCode = await main(
    [csvPath, "--filter", "status=active", "--filter", "age=30", "--select", "name,email"],
    io
  );

  assert.equal(exitCode, 0);
  const parsed = JSON.parse(io.getStdout());
  assert.deepEqual(parsed, [
    { name: "Alice", email: "alice@example.com" },
    { name: "Charlie", email: "charlie@example.com" }
  ]);
});

test("F3: pretty printing and writing output to file", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "csvkit-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const csvPath = path.join(tmpDir, "data.csv");
  const outPath = path.join(tmpDir, "result.json");
  fs.writeFileSync(csvPath, "id,val\n1,foo\n");

  const io = createMockIo();
  const exitCode = await main([csvPath, "--pretty", "--out", outPath], io);

  assert.equal(exitCode, 0);
  assert.equal(io.getStdout(), "");

  const fileContent = fs.readFileSync(outPath, "utf8");
  assert.ok(fileContent.includes("  \"id\": \"1\""));
  const parsed = JSON.parse(fileContent);
  assert.deepEqual(parsed, [{ id: "1", val: "foo" }]);
});

test("F4: error handling for missing file and unknown columns", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "csvkit-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const missingFile = path.join(tmpDir, "nonexistent.csv");
  const io1 = createMockIo();
  const code1 = await main([missingFile], io1);
  assert.equal(code1, 1);
  assert.match(io1.getStderr(), /File not found/);

  const csvPath = path.join(tmpDir, "data.csv");
  fs.writeFileSync(csvPath, "name,age\nAlice,30\n");

  const io2 = createMockIo();
  const code2 = await main([csvPath, "--filter", "unknown_col=val"], io2);
  assert.equal(code2, 1);
  assert.match(io2.getStderr(), /Unknown column: unknown_col/);

  const io3 = createMockIo();
  const code3 = await main([csvPath, "--select", "name,missing_col"], io3);
  assert.equal(code3, 1);
  assert.match(io3.getStderr(), /Unknown column: missing_col/);
});

test("--help and --version options", async (t) => {
  const io1 = createMockIo();
  const code1 = await main(["--help"], io1);
  assert.equal(code1, 0);
  assert.match(io1.getStdout(), /Usage/);

  const io2 = createMockIo();
  const code2 = await main(["--version"], io2);
  assert.equal(code2, 0);
  assert.notEqual(io2.getStdout(), "");
});
