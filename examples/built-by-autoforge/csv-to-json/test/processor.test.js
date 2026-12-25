import test from "node:test";
import assert from "node:assert/strict";
import { processRecords } from "../src/processor.js";

test("processRecords returns selected columns only", () => {
  const headers = ["name", "email", "age"];
  const rows = [
    ["Alice", "alice@example.com", "30"],
    ["Bob", "bob@example.com", "25"],
  ];
  const options = { select: ["name", "email"] };

  const { result, error } = processRecords(headers, rows, options);

  assert.equal(error, null);
  assert.deepEqual(result, [
    { name: "Alice", email: "alice@example.com" },
    { name: "Bob", email: "bob@example.com" },
  ]);
});

test("processRecords filters rows matching single filter condition", () => {
  const headers = ["name", "status"];
  const rows = [
    ["Alice", "active"],
    ["Bob", "inactive"],
    ["Charlie", "active"],
  ];
  const options = { filters: { status: "active" } };

  const { result, error } = processRecords(headers, rows, options);

  assert.equal(error, null);
  assert.deepEqual(result, [
    { name: "Alice", status: "active" },
    { name: "Charlie", status: "active" },
  ]);
});

test("processRecords filters rows matching multiple filters (logical AND) and selects columns", () => {
  const headers = ["name", "age", "status"];
  const rows = [
    ["Alice", "30", "active"],
    ["Bob", "30", "inactive"],
    ["Charlie", "25", "active"],
    ["David", "30", "active"],
  ];
  const options = {
    filters: { age: "30", status: "active" },
    select: ["name"],
  };

  const { result, error } = processRecords(headers, rows, options);

  assert.equal(error, null);
  assert.deepEqual(result, [
    { name: "Alice" },
    { name: "David" },
  ]);
});

test("processRecords returns error if filter column does not exist", () => {
  const headers = ["name", "email"];
  const rows = [["Alice", "alice@example.com"]];
  const options = { filters: { unknown_col: "val" } };

  const { result, error } = processRecords(headers, rows, options);

  assert.equal(result, null);
  assert.ok(error, "Expected an error object");
  assert.match(error.message, /unknown_col/i);
});

test("processRecords returns error if select column does not exist", () => {
  const headers = ["name", "email"];
  const rows = [["Alice", "alice@example.com"]];
  const options = { select: ["name", "missing_col"] };

  const { result, error } = processRecords(headers, rows, options);

  assert.equal(result, null);
  assert.ok(error, "Expected an error object");
  assert.match(error.message, /missing_col/i);
});
