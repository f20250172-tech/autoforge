// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { codeOnly, lineAt, scanText } from '../../../src/builder/js-text.js';

/** @param {string} source */
const texts = (source) => scanText(source).map((t) => [t.type, t.value]);

test('strings, templates, regular expressions and comments are told apart from code', () => {
  assert.deepEqual(texts('a("x\\n\\u0041", \'it\\\'s\'); // "no"\n/* `no` */ b(`two\nlines`);'), [
    ['string', 'x\nA'], ['string', "it's"], ['comment', '// "no"'], ['comment', '/* `no` */'], ['string', 'two\nlines'],
  ]);
  assert.deepEqual(texts('const re = /[\'"/]\\/x/gi; const s = "y";'), [['regex', '/[\'"/]\\/x/gi'], ['string', 'y']]);
  assert.deepEqual(texts('const a = b / c; const d = "/";'), [['string', '/']], 'a division is no regular expression');
  assert.deepEqual(texts('return /"/.test(x) ? f(1) / 2 : "z"'), [['regex', '/"/'], ['string', 'z']]);
  assert.deepEqual(texts('`a ${f({ b: `in ${1}` }, "c")} d`').filter(([type]) => type === 'string'), [['string', 'c']]);
});

test('codeOnly keeps every position, and the code inside a template', () => {
  const source = 'f("x"); // y\n`${process.exit(1)}`;\n';
  const code = codeOnly(source);
  assert.equal(code.length, source.length);
  assert.equal(code.indexOf('process'), source.indexOf('process'));
  assert.ok(!/[xy]/.test(code.slice(0, 13)), code);
  assert.equal(lineAt(source, source.indexOf('process')), 2);
});

test('unfinished and hostile text ends in time', () => {
  const started = performance.now();
  for (const piece of ['`${', '"', '/', '/*', '`', '\\', '${{', "'\n", 'return /[']) codeOnly(piece.repeat(100_000));
  assert.ok(performance.now() - started < 5_000);
});
