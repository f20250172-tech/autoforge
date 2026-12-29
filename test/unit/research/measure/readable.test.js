// @ts-check
/**
 * The bot reads the web and searches code, and this repository is public. So no file of it may hold a piece of a
 * question, an answer or a proof that can be read.
 *
 * When this test fails, put an example on another subject into the file it names. The test does not say what it found:
 * the output of a test is public as well. Whoever has to know unpacks the questions, see docs/MEASURING.md.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { readQuestionSet } from '../../../../src/research/measure/questions.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const RUN = 6;
/**
 * Words that everybody uses about everything. Six of them in a row ("when was the first one of") say nothing about a
 * question, and any text may hold them. A run counts only with a word that is not in this list: a name, a number, a
 * word of its subject. The words of a subject must never come into the list, or the search stops to find it.
 */
const EVERYDAY = new Set(`
  a an the this that these those it its he him his she her they them their we us our you your i my me one ones
  and or but nor so if than then as not no yes only also too very just even still yet already again
  of in on at to for from by with without into onto over under between about after before since until during through
  up down out off per via near within
  is are was were be been being am has have had having do does did done can could may might must shall should will would
  what which who whom whose when where why how
  all any both each either every few more most many much some such other another same own several enough less least
  first second third last next new newest newer old older oldest latest current now today still ever never always often
  here there people person thing things way ways time times kind part parts name number answer question
  get gets got give gives given go goes make makes made take takes taken use uses used say says said know known
  long short big small large high low good bad better best version versions different exactly really
`.trim().split(/\s+/u));

/** @param {string} text @returns {string[]} the words, whatever stands between them */
const words = (text) => text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** @param {string} text @returns {string[]} */
const runsOf = (text) => {
  const all = words(text);
  return Array.from({ length: Math.max(0, all.length - RUN + 1) }, (_, i) => all.slice(i, i + RUN).join(' '));
};

/** @param {string} run @returns {boolean} whether somebody who reads it learns something */
const isTelling = (run) => run.split(' ').some((word) => !EVERYDAY.has(word));

/**
 * Without the whole pages of the calibration: they stand on the web anyway, and what a question asks for of them is in
 * its proofs.
 * @returns {Set<string>}
 */
function secretRuns() {
  const { questions, calibration } = readQuestionSet();
  const texts = [
    ...questions.flatMap(({ question, points, wrong, out_of_date_note: note }) => [
      question, note, ...points.flatMap(({ text, quote }) => [text, quote]), ...wrong.map(({ text }) => text)]),
    ...calibration.reports.flatMap(({ report, citations }) => [report, ...citations.map(({ quote }) => quote)]),
  ];
  // The address of a big website is no secret.
  return new Set(texts.flatMap((text) => runsOf(String(text ?? '').replace(/https?:\/\/\S+/g, '\n'))));
}

/** @param {string} file @returns {string} also what a file holds packed or with escaped signs */
function readText(file) {
  const bytes = fs.readFileSync(path.join(ROOT, file));
  const text = (file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8');
  return text.includes('\\') ? `${text}\n${text.replace(/\\u([0-9a-f]{4})/gi,
    (_, code) => String.fromCharCode(parseInt(code, 16))).replace(/\\[nrt"']/g, ' ')}` : text;
}

/** @param {string} text @param {Set<string>} runs @param {Set<string>} beginnings only for the speed */
function isReadable(text, runs, beginnings) {
  const all = words(text);
  return all.some((word, i) => beginnings.has(word) && runs.has(all.slice(i, i + RUN).join(' ')));
}

/** @returns {string[]} the files that are in git, and those that `git add` would take */
function filesForGit() {
  const list = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', ROOT, 'ls-files', '-z', ...args], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  }).split('\0').filter(Boolean);
  return [...new Set([...list(), ...list('--others', '--exclude-standard')])]
    .filter((file) => fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile());
}

test('no file that git would take holds six words in a row of the packed questions', (t) => {
  /** @type {string[]} */
  let files;
  try {
    files = filesForGit();
  } catch {
    t.skip('This folder is no copy that git knows.');
    return;
  }
  assert.ok(files.includes('package.json'));
  const all = secretRuns();
  const runs = new Set([...all].filter(isTelling));
  assert.ok(runs.size > 2_000, 'the search has something to look for');
  assert.ok(runs.size > 0.98 * all.size, 'a list of everyday words that is too long would hide a real find');
  const beginnings = new Set([...runs].map((run) => run.slice(0, run.indexOf(' '))));
  const readable = files.filter((file) => isReadable(readText(file), runs, beginnings));
  assert.deepEqual(readable, [], 'these files hold a piece of the questions, the answers or the proofs');
});

test('the search finds a piece in every form in which a file can hold it', () => {
  const runs = new Set(runsOf('The pilots of the island built the tower.').filter(isTelling));
  const beginnings = new Set(['the', 'pilots', 'of']);
  for (const [text, expected] of /** @type {Array<[string, boolean]>} */ ([
    ['It says: "the pilots of the\n * island built" it.', true],
    ['the-pilots-of-the-island-built', true],
    ['The pilots of the port built the tower.', false],
  ])) assert.equal(isReadable(text, runs, beginnings), expected, text);
});

test('words that any text may hold are no find, but one name or number among them is enough', () => {
  for (const text of ['When was the first one of', 'What is the latest version of', 'it is not known how many']) {
    assert.deepEqual(runsOf(text).map(isTelling), [false], text);
  }
  for (const text of ['When was the first bridge of', 'What is the latest version 7', 'it is not known how Tolm']) {
    assert.deepEqual(runsOf(text).map(isTelling), [true], text);
  }
});
