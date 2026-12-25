import test from "node:test";
import assert from "node:assert/strict";
import { generateShortCode, isValidHttpUrl } from "../src/utils.js";

test("generateShortCode produces a 6-character alphanumeric string", () => {
  const code = generateShortCode();
  assert.equal(typeof code, "string");
  assert.equal(code.length, 6);
  assert.match(code, /^[a-zA-Z0-9]{6}$/);
});

test("generateShortCode produces unique codes on consecutive calls", () => {
  const codes = new Set();
  for (let i = 0; i < 50; i++) {
    codes.add(generateShortCode());
  }
  assert.equal(codes.size, 50);
});

test("isValidHttpUrl validates http and https URLs correctly", () => {
  assert.equal(isValidHttpUrl("https://example.com"), true);
  assert.equal(isValidHttpUrl("http://example.com/path?query=1"), true);
});

test("isValidHttpUrl rejects non-http/https or invalid URL strings", () => {
  assert.equal(isValidHttpUrl("ftp://example.com"), false);
  assert.equal(isValidHttpUrl("file:///etc/passwd"), false);
  assert.equal(isValidHttpUrl("just-a-string"), false);
  assert.equal(isValidHttpUrl(""), false);
  assert.equal(isValidHttpUrl(null), false);
  assert.equal(isValidHttpUrl(undefined), false);
});
