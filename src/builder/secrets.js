// @ts-check
/**
 * Hard-coded credentials in a built project, found with the detector of the bundled capability `secret-scan`.
 *
 * Only what is certain blocks a project: a format that identifies itself, and a value that the person called a key,
 * token, password or secret in the request. Those count in every file, also in `.env.example`, which is handed on with
 * the project. Everything else may be a public key, an example or a made-up test value, and is a note.
 */
import fs from 'node:fs';
import { resolveInside } from '../core/fsx.js';
import { findSecrets, identifiesItself, mask, valuesInRequest } from '../../capabilities/secret-scan/detect.js';
import { lineAt } from './js-text.js';

/**
 * @typedef {object} SecretHit
 * @property {string} file
 * @property {number} line
 * @property {string} kind
 * @property {string} preview masked
 * @property {boolean} certain false for a value that only looks like a credential
 * @property {boolean} fromRequest the person wrote it into the request, so the person has to know what became of it
 */

/** Kind of a credential that the person wrote into the request. */
export const FROM_REQUEST = 'secret-from-the-request';
/** Kind of a value of the request that looks generated, although nobody called it a credential. */
const DOUBTFUL = 'value-from-the-request';

/** Larger files are data, and binary ones cannot hold a readable credential. */
const MAX_SECRET_SCAN_BYTES = 1024 * 1024;
/** Templates that show which settings exist: random-looking values are examples there, real credentials are not. */
const EXAMPLE_FILE = /\.(?:example|sample|template|dist)(?:\.\w+)?$|(?:^|\/)(?:example|sample|template)\.env$/i;

/** @typedef {{ index: number, kind: string, preview: string, length: number, certain: boolean }} Place */

/**
 * @param {string} text @param {string} file decides whether unquoted values are considered
 * @param {{ known?: string[], doubtful?: string[] }} values of the request
 * @returns {Place[]} in order of position, without overlaps
 */
function findPlaces(text, file, { known = [], doubtful = [] }) {
  /** @type {Place[]} */
  const places = findSecrets(text, file).map(({ index, kind, preview, certain }) => (
    { index, kind, preview, certain, length: secretLength(text.slice(index), kind, preview) }));
  for (const [values, kind] of /** @type {Array<[string[], string]>} */ ([[known, FROM_REQUEST], [doubtful, DOUBTFUL]])) {
    for (const value of values) {
      for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) {
        if (places.some((p) => at < p.index + p.length && at + value.length > p.index && (identifiesItself(p.kind) || kind === DOUBTFUL))) continue;
        places.push({ index: at, kind, preview: mask(value), length: value.length, certain: kind === FROM_REQUEST });
      }
    }
  }
  // Where two findings overlap, the one that says more about the origin stays.
  places.sort((a, b) => Number(b.kind === FROM_REQUEST) - Number(a.kind === FROM_REQUEST) || a.index - b.index);
  /** @type {Place[]} */
  const kept = [];
  for (const place of places) {
    if (!kept.some((k) => place.index < k.index + k.length && place.index + place.length > k.index)) kept.push(place);
  }
  return kept.sort((a, b) => a.index - b.index);
}

/**
 * What a request holds in the way of credentials.
 * @param {string} request
 * @returns {{ secrets: string[], doubtful: string[], masked: string[] }} `secrets`: must not turn up in the project;
 *   `doubtful`: worth a note when they do; `masked`: not to be shown in full in the report. An example that the person
 *   gave stays readable there, because it explains the request
 */
export function readRequestSecrets(request) {
  const { credentials, doubtful, examples } = valuesInRequest(request);
  return { secrets: credentials, doubtful: [...doubtful, ...examples], masked: [...credentials, ...doubtful] };
}

/** @param {string} request @returns {string[]} the credentials that a person wrote into a request */
export function requestSecrets(request) {
  return readRequestSecrets(request).secrets;
}

/** For the person, who has to put them into the settings file by hand. @param {string[]} secrets @returns {string} */
export function maskedSecrets(secrets) {
  return secrets.map(mask).join(', ');
}

/**
 * Look for hard-coded credentials.
 * @param {string} projectDir
 * @param {string[]} files project-relative POSIX paths
 * @param {{ known?: string[], doubtful?: string[] }} [options] `known`: values that are credentials wherever they
 *   appear; `doubtful`: values that are worth a note
 * @returns {SecretHit[]}
 */
export function scanSecrets(projectDir, files, options = {}) {
  /** @type {SecretHit[]} */
  const findings = [];
  for (const file of files) {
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
    for (const { index, kind, preview, certain } of findPlaces(text, file, options)) {
      if (!certain && EXAMPLE_FILE.test(file)) continue;
      const fromRequest = kind === FROM_REQUEST || (options.known ?? []).some((value) => text.startsWith(value, index));
      findings.push({ file, line: lineAt(text, index), kind, preview, certain, fromRequest });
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
  for (const { index, preview, length } of findPlaces(text, options.bareValues ? 'text.env' : 'text.md', { known: options.known })) {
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
