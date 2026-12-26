// @ts-check
/**
 * Whose README.md is it? AutoForge writes one into every project and writes it anew after every step and check. A
 * person may replace or extend it, for example with how the site is deployed. From then on it is theirs: a check once
 * wrote its own text over such a file, and what the person had written was gone without a word and without a copy.
 *
 * The file that AutoForge writes ends with one line that carries the digest of its text. A file whose text still has
 * that digest is AutoForge's own; every other README is left as it is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../core/util.js';

const MARK = /^<!-- written by AutoForge: ([0-9a-f]{64}) -->[ \t]*$/m;
/** The line that AutoForge itself puts into its README when a step came in after it was written (standing.js). */
const NOTE = /^> \*\*Not up to date\.\*\*.*$/gm;

/** What counts: the text without AutoForge's own two additions, and without the empty lines around them. @param {string} text */
const body = (text) => text.replace(MARK, '').replace(NOTE, '').replace(/\n{2,}/g, '\n\n').trim();

/**
 * @param {string} projectDir
 * @returns {boolean} true when there is no README.md, or it is still the one AutoForge wrote
 */
export function readmeIsOurs(projectDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(projectDir, 'README.md'), 'utf8');
  } catch {
    return true;
  }
  const digest = MARK.exec(text)?.[1];
  return digest !== undefined && digest === sha256(body(text));
}

/** @param {string} text the README as AutoForge would write it @returns {string} with the line that lets it be recognised later */
export function signedReadme(text) {
  const clean = text.replace(MARK, '').trimEnd();
  return `${clean}\n\n<!-- written by AutoForge: ${sha256(body(clean))} -->\n`;
}

/** Said to the person when their README was left alone. */
export const README_LEFT = 'README.md was changed by hand, so AutoForge left it as it is. What AutoForge would write there now is in FORGE_REPORT.md.';
