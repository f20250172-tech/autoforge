import test from "node:test";
import assert from "node:assert/strict";
import { parseCSV } from "../src/parser.js";

test("parseCSV parses basic comma-separated values correctly", () => {
  const csv = "name,age,city\nAlice,30,New York\nBob,25,London";
  const result = parseCSV(csv);
  assert.deepEqual(result, [
    ["name", "age", "city"],
    ["Alice", "30", "New York"],
    ["Bob", "25", "London"],
  ]);
});

test("parseCSV handles quoted fields containing commas", () => {
  const csv = "id,description\n1,\"widgets, gadgets\"\n2,normal";
  const result = parseCSV(csv);
  assert.deepEqual(result, [
    ["id", "description"],
    ["1", "widgets, gadgets"],
    ["2", "normal"],
  ]);
});

test("parseCSV handles escaped double-quotes inside quoted fields", () => {
  const csv = "message\n\"hello \"\"world\"\", nicely\"";
  const result = parseCSV(csv);
  assert.deepEqual(result, [
    ["message"],
    ["hello \"world\", nicely"],
  ]);
});

test("parseCSV handles embedded newlines inside quoted fields", () => {
  const csv = "id,note\n1,\"line one\nline two\"\n2,simple";
  const result = parseCSV(csv);
  assert.deepEqual(result, [
    ["id", "note"],
    ["1", "line one\nline two"],
    ["2", "simple"],
  ]);
});

test("parseCSV handles empty input gracefully", () => {
  const result = parseCSV("");
  assert.deepEqual(result, []);
});

test("parseCSV handles unmatched quotes by treating rest of field or input", () => {
  const csv = "name,value\nAlice,\"unclosed quote";
  const result = parseCSV(csv);
  assert.equal(result.length, 2);
  assert.equal(result[1][1], "unclosed quote");
});
