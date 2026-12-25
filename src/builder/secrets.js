// @ts-check
/**
 * Hard-coded credentials in a built project, found with the detector of the bundled capability `secret-scan`.
 */
import fs from 'node:fs';
import { resolveInside } from '../core/fsx.js';
import { findSecrets, identifiesItself, mask, randomValuesIn } from '../../capabilities/secret-scan/detect.js';
import { lineAt } from './js-text.js';

/**
 * @typedef {object} SecretHit
 * @property {string} file
 * @property {number} line
 * @property {string} kind
 * @property {string} preview masked
 * @property {boolean} certain false for a value in a test that only looks like a credential
 */

/** Larger files are data, and binary ones cannot hold a readable credential. */
const MAX_SECRET_SCAN_BYTES = 1024 * 1024;
/** Templates that show which settings exist; their values are examples. */
const EXAMPLE_FILE = /\.(?:example|sample|template|dist)(?:\.\w+)?$|(?:^|\/)(?:example|sample)\.env$/i;
/** Files whose values are made up to test with. */
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|__fixtures__|mocks?|__mocks__)\/|\.(?:test|spec)\.\w+$/i;

/** @typedef {{ index: number, kind: string, preview: string, length: number }} Place */

/**
 * @param {string} text @param {string} file decides whether unquoted values are considered @param {string[]} known
 * @returns {Place[]} in order of position, without overlaps
 */
function findPlaces(text, file, known) {
  /** @type {Place[]} */
  const places = findSecrets(text, file).map(({ index, kind, preview }) => (
    { index, kind, preview, length: secretLength(text.slice(index), kind, preview) }));
  for (const value of known) {
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) {
      if (places.some((p) => at < p.index + p.length && at + value.length > p.index && identifiesItself(p.kind))) continue;
      places.push({ index: at, kind: 'secret-from-the-request', preview: mask(value), length: value.length });
    }
  }
  // Where two findings overlap, the one that says more about the origin stays.
  places.sort((a, b) => Number(b.kind === 'secret-from-the-request') - Number(a.kind === 'secret-from-the-request') || a.index - b.index);
  /** @type {Place[]} */
  const kept = [];
  for (const place of places) {
    if (!kept.some((k) => place.index < k.index + k.length && place.index + place.length > k.index)) kept.push(place);
  }
  return kept.sort((a, b) => a.index - b.index);
}

/**
 * The credentials that a person wrote into a request. Nobody has to say that a value is one: if it looks generated and
 * turns up in the project again, it must not be passed on with it.
 * @param {string} request
 * @returns {string[]}
 */
export function requestSecrets(request) {
  return randomValuesIn(request);
}

/**
 * Look for hard-coded credentials.
 * @param {string} projectDir
 * @param {string[]} files project-relative POSIX paths
 * @param {{ known?: string[] }} [options] `known`: values that are credentials wherever they appear
 * @returns {SecretHit[]}
 */
export function scanSecrets(projectDir, files, options = {}) {
  /** @type {SecretHit[]} */
  const findings = [];
  for (const file of files) {
    if (EXAMPLE_FILE.test(file)) continue;
    let data;
    try {
      const abs = resolveInside(projectDir, file);
      if (fs.statSync(abs).size > MAX_SECRET_SCAN_BYTES) continue;
      data = fs.readFileSync(abs);
    } catch (err) {
      if (err.code === 'ENOENT') continue; // removed since it was listed
      throw err;
    }
    // Windows tools write UTF-16, which is full of NUL bytes without being binary.
    const utf16 = data[0] === 0xff && data[1] === 0xfe;
    if (!utf16 && data.subarray(0, 8_000).includes(0)) continue;
    const text = data.toString(utf16 ? 'utf16le' : 'utf8');
    for (const { index, kind, preview } of findPlaces(text, file, options.known ?? [])) {
      const certain = !TEST_FILE.test(file) || identifiesItself(kind) || kind === 'secret-from-the-request';
      findings.push({ file, line: lineAt(text, index), kind, preview, certain });
    }
  }
  return findings;
}

/**
 * Replace credentials in a text by their masked form, for files that quote what a person or a program wrote.
 * @param {string} text
 * @param {{ bareValues?: boolean, known?: string[] }} [options] `bareValues`: also find `API_KEY=…` without quotes;
 *   `known`: values that are credentials wherever they appear
 * @returns {string}
 */
export function redactSecrets(text, options = {}) {
  let out = '';
  let from = 0;
  for (const { index, preview, length } of findPlaces(text, options.bareValues ? 'text.env' : 'text.md', options.known ?? [])) {
    out += text.slice(from, index) + preview;
    from = index + length;
  }
  return out + text.slice(from);
}

/** @param {string} rest text from the start of the secret @param {string} kind @param {string} preview */
function secretLength(rest, kind, preview) {
  if (kind === 'private-key') {
    return /^-----BEGIN[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/.exec(rest)?.[0].length ?? rest.length;
  }
  if (kind === 'password-in-url') return rest.indexOf('@', rest.indexOf('://')) + 1;
  // The masked form says how long the original is: `sk-p•••• (51 characters)`.
  return Number(/\((\d+) characters\)$/.exec(preview)?.[1] ?? 0);
}

