import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { parseJsonBody } from "../src/body.js";

test("parseJsonBody - successfully parses valid JSON payload", async () => {
  const payload = { title: "Buy groceries" };
  const req = Readable.from([JSON.stringify(payload)]);
  const body = await parseJsonBody(req);
  assert.deepStrictEqual(body, payload);
});

test("parseJsonBody - parses JSON payload delivered in multiple chunks", async () => {
  const req = Readable.from(['{"title":', '"Multi-chunk task"}']);
  const body = await parseJsonBody(req);
  assert.deepStrictEqual(body, { title: "Multi-chunk task" });
});

test("parseJsonBody - rejects payload exceeding custom size limit", async () => {
  const req = Readable.from([JSON.stringify({ title: "x".repeat(200) })]);
  await assert.rejects(
    () => parseJsonBody(req, 100),
    (err) => {
      assert.ok(err instanceof Error);
      return true;
    }
  );
});

test("parseJsonBody - rejects payload exceeding default 100 kB limit", async () => {
  const largeString = "a".repeat(100 * 1024 + 1);
  const req = Readable.from([JSON.stringify({ data: largeString })]);
  await assert.rejects(
    () => parseJsonBody(req),
    (err) => {
      assert.ok(err instanceof Error);
      return true;
    }
  );
});

test("parseJsonBody - rejects invalid JSON syntax", async () => {
  const req = Readable.from(["{ invalid json }"]);
  await assert.rejects(
    () => parseJsonBody(req),
    (err) => {
      assert.ok(err instanceof Error);
      return true;
    }
  );
});

test("parseJsonBody - rejects empty stream", async () => {
  const req = Readable.from([]);
  await assert.rejects(
    () => parseJsonBody(req),
    (err) => {
      assert.ok(err instanceof Error);
      return true;
    }
  );
});
