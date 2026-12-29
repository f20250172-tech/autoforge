// @ts-check
/**
 * What the code of a tool may do: ask the source through lib/http.js, and turn its answer into the result. It reaches
 * nothing else of this computer, and it cannot look at the recorded answers.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const SRC = new URL('../../src/', import.meta.url);
const ALLOWED = [
  '../lib/http.js', '../lib/xml.js', '../lib/html.js', '../lib/doi.js', '../lib/kind.js', '../lib/package.js',
  '../lib/page.js', '../lib/day.js', '../lib/mentions.js', '../lib/words.js', '../lib/support.js',
  'node:url', 'node:util',
];

/** What the code may not name, and what to do instead. */
const FORBIDDEN = /** @type {[RegExp, string][]} */ ([
  [/(?<![.\w$])fetch\s*\(/,
    'every request goes through getJson, getText or postJson of ../lib/http.js, not through fetch'],
  [/\bglobalThis\b/, 'globalThis is not needed here'],
  [/(?<![.\w$])process\b/, 'the program may not read or change the process'],
  [/(?<![.\w$])(?:eval|Function|require)\s*\(/, 'code may not be made or loaded while the program runs'],
  [/\bimport\s*\(/, 'write imports at the top of the file, not import(...)'],
  [/(?<![.\w$])(?:setTimeout|setInterval)\s*\(/, 'waiting and trying again is done by ../lib/http.js'],
]);

const COMMENT = /\/\*[\s\S]*?\*\/|(?<![:\\'"`/])\/\/[^\n]*/;
const TEXT = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/;
const NO_CODE = new RegExp(`${COMMENT.source}|${TEXT.source}`, 'g');

/** The code with the content of texts, templates and comments blanked: only code is judged. @param {string} code */
function bare(code) {
  const blank = (/** @type {string} */ text) => text.replace(/[^\n]/g, ' ');
  return code.replace(NO_CODE, (part) => (
    part[0] === '`' ? part.replace(/(^`|\})[^$]*?(?=\$\{|`$)/g, blank) : blank(part)));
}

const files = fs.readdirSync(SRC, { recursive: true }).map((file) => String(file).replaceAll('\\', '/'));

for (const name of files.filter((file) => file.endsWith('.js'))) {
  test(`rules: src/${name}`, () => {
    const code = fs.readFileSync(new URL(name, SRC), 'utf8');
    /** @type {string[]} */
    const problems = [];
    const lines = code.split('\n');
    const seen = bare(code).split('\n');
    lines.forEach((line, i) => {
      const at = `src/${name}:${i + 1}`;
      const from = /(?:^|\s|\})from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/.exec(line);
      const module = from?.[1] ?? from?.[2];
      if (module && /^\s*(?:import|export|\})/.test(line) && !ALLOWED.includes(module)) {
        problems.push(`${at}: "${module}" may not be imported. Allowed are ${ALLOWED.join(', ')}`);
      }
      for (const [pattern, advice] of FORBIDDEN) if (pattern.test(seen[i])) problems.push(`${at}: ${advice}`);
    });
    assert.equal(problems.length, 0, problems.join('\n'));
  });
}
