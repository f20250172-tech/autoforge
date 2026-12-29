// @ts-check
/**
 * Runs the tool against recorded answers of the source. Every line of a failure starts with the file and line of the
 * code that has to change, and says what the source gets, what it needs and what to call.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createReplay, differencesOf, linesOf, placeInSource } from '../../lib/replay.js';

const read = (/** @type {string} */ file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const [{ name: tool, offers }] = JSON.parse(read('capability.json')).tools;
const { cases } = JSON.parse(read(offers.contract));
const file = `src/${tool}.js`;
const start = read(file).split('\n').findIndex((line) => new RegExp(`\\bexport\\b.*\\b${tool}\\b`).test(line)) + 1 || 1;
const place = `${file}:${start}`;

/** @param {any} err what was thrown @returns {string} where in src/ that was */
const placeOf = (err) => (err instanceof SyntaxError ? '' : placeInSource(String(err?.stack))) || place;

/** @param {any} error what was thrown @param {string} wanted @param {unknown} got
 * @returns {string} "" when it is right */
function errorProblem(error, wanted, got) {
  if (error?.name === wanted) return '';
  const [source, advice] = wanted === 'RateLimited'
    ? ['the source answers 429 (wait)', 'Let the error of lib/http.js pass, do not catch it.']
    : ['the source answers with an error, or without the list that was asked for',
      'That is never "nothing found". Take the list with listIn(answer, \'...\') of lib/http.js, throw new '
      + 'SourceError(message) for an error inside the answer, and let the errors of lib/http.js pass.'];
  const instead = error ? `threw ${error.name}: ${error.message}` : `returned ${JSON.stringify(got)?.slice(0, 120)}`;
  return `${source}, so an error named ${wanted} must leave the function, but it ${instead}. ${advice}`;
}

const LONG_INPUT = 600;
/** How often each kind of mistake was described. The third time in full only makes the message longer.
 * @type {Map<string, number>} */
const told = new Map();

/** @param {string} line @param {string} said the case @returns {string} */
function inShort(line, said) {
  const kind = line.replace(said, '').replace(/"(?:[^"\\]|\\.)*"|\bGET \S+|[^\s:]*\d\S*/g, '');
  told.set(kind, (told.get(kind) ?? 0) + 1);
  if (Number(told.get(kind)) <= 2) return line;
  return `${line.slice(0, line.indexOf(': '))}: ${said} the same is wrong as above`;
}

for (const { name, input, exchanges, expect, expectError } of cases) {
  test(`contract: ${name}`, async () => {
    const { tools } = await import('../../index.js');
    const replay = createReplay(exchanges);
    const real = globalThis.fetch;
    globalThis.fetch = replay.fetch;
    let got;
    /** @type {any} */
    let error;
    try {
      got = await tools[tool](structuredClone(input));
    } catch (err) {
      error = err;
    } finally {
      globalThis.fetch = real;
    }
    const said = `for the input ${JSON.stringify(input)} (${name})`;
    // A request that was made from a callback does not tell its place.
    const lines = [...new Set(replay.problems)]
      .map((line) => `${line.startsWith('src/') ? '' : `${place}: `}${line}. This was ${said}`);
    if (lines.length === 0) {
      const add = (/** @type {string} */ text, at = place) => { if (text) lines.push(`${at}: ${said} ${text}`); };
      if (expectError) add(errorProblem(error, expectError, got), error ? placeOf(error) : place);
      else if (error) add(`it threw ${error.name}: ${error.message}`, placeOf(error));
      else for (const line of linesOf(differencesOf(expect, JSON.parse(JSON.stringify(got ?? null))))) add(line);
      if (lines.length === 0 && replay.unused().length > 0) add('the answer of the source was not asked for');
    }
    // A whole page as the input is told once. Again and again it would push out what is wrong.
    const again = said.length > LONG_INPUT ? `for the same input (${name})` : said;
    const message = lines.map((line, i) => (i === 0 ? inShort(line, said) : inShort(line.replace(said, again), again)));
    assert.equal(lines.length, 0, message.join('\n'));
  });
}
