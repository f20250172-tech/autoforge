// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_PATTERN_CHARS, MAX_PATTERN_INPUT_CHARS, patternProblem } from '../../../src/core/safe-pattern.js';

const DAY = '(mon|tue|wed|thu|fri|sat|sun)';
const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';

/** Common patterns, each with texts that make it work hard. @type {Array<[string, string[]]>} */
const SAFE = [
  ['\\S', [' ']],
  ['^[a-z0-9]+(-[a-z0-9]+)*$', ['a', 'a-']],
  ['^[a-z]+(-[a-z]+)*(\\.[a-z]+)*$', ['a', 'a-', 'a.']],
  ['^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$', ['a', '.', 'a.']],
  ['^[\\w.%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$', ['a', 'a.', '.']],
  ['^([a-z0-9-]+\\.)+[a-z]{2,}$', ['a', 'a.', '-']],
  ['^https?://[^\\s/$.?#].[^\\s]*$', ['a', '/']],
  ['^(?:\\+?1[-. ]?)?\\(?\\d{3}\\)?[-. ]?\\d{3}[-. ]?\\d{4}$', ['1', '1-']],
  ['^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}:\\d{2})?$', ['1']],
  [`^(${OCTET}\\.){3}${OCTET}$`, ['1', '1.']],
  [`^${DAY}(,${DAY})*$`, ['mon,', 't']],
  ['^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$',
    ['1', '1.', '-1.']],
  ['^(?=.*[A-Z])(?=.*\\d).{8,64}$', ['a', '1']],
  ['^(?!.*--)[a-z0-9-]+$', ['-a', 'a']],
  ['^"[^"]*"$', ['"', 'a']],
  ['^(.|\\n)*$', ['a', '\n']],
  ['^[\\w\\-.]+\\:x$', ['a']],
  ['^\\p{L}[\\p{L}\\p{M} ]*$', ['ä', ' ']],
  ['\\.(jpe?g|png|gif)$', ['.', '.jp']],
];

test('common patterns are accepted, and are quick on the longest text', () => {
  for (const [source, units] of SAFE) {
    assert.equal(patternProblem(source), null, source);
    for (const unit of units) {
      const text = `${unit.repeat(MAX_PATTERN_INPUT_CHARS).slice(0, MAX_PATTERN_INPUT_CHARS - 1)}\u0001`;
      const started = performance.now();
      new RegExp(source).test(text);
      const ms = performance.now() - started;
      assert.ok(ms < 5_000, `${source} took ${ms} ms on ${JSON.stringify(unit)}`);
    }
  }
});

test('patterns that take exponential time are refused', () => {
  for (const source of [
    '^(a+)+$', '^(\\w+\\s?)*$', '^([a-zA-Z]+)*$', '(.*)*x', '(x*)*y', '(a*b*)*c', '^(a|a)*$', '^(a|ab|b)*$', '^(\\s|.)*$',
    '^((ab)+)+$', '^(a{1,9}){1,9}b', '^([a-z]{1,10} ?){1,8}$', '^(?:(?:a|b)+c?)+$', '^(\\w|\\u0061)*$', '^([\\d-]|\\x2d)*$',
    `^${'a?'.repeat(30)}${'a'.repeat(30)}$`, `^${'(a|a)'.repeat(30)}b`, '^((?=.*a).)*$',
    '^(https?:\\/\\/)?([\\da-z\\.-]+)\\.([a-z\\.]{2,6})([\\/\\w \\.-]*)*\\/?$',
  ]) {
    assert.ok(patternProblem(source), source);
  }
});

test('repetitions that share characters are refused when there are too many of them', () => {
  assert.equal(patternProblem('^\\d+\\d+$'), null, 'one pair is quick enough');
  for (const source of [
    '^\\d+\\d+\\d+$', '.*.*.*x', '\\d+\\d+x', '^(.*?,){11}P', '[^\\s@]+@[^\\s@]+\\.[^\\s@]+$', '^a*(-a*)?a*-?a*$',
  ]) {
    assert.match(patternProblem(source) ?? '', /one after another|repeats a group/, source);
  }
});

test('what cannot be judged is refused with a reason', () => {
  assert.match(patternProblem('^(["\']).*\\1$') ?? '', /refers back/);
  assert.match(patternProblem('^a+(?=.*b)') ?? '', /only allowed at the beginning/);
  assert.match(patternProblem('^(?i:a)$') ?? '', /cannot be checked/);
  assert.match(patternProblem('a'.repeat(MAX_PATTERN_CHARS + 1)) ?? '', /longer than 500/);
  assert.equal(patternProblem('a'.repeat(MAX_PATTERN_CHARS)), null);
});

test('the examination itself is quick, whatever the pattern', () => {
  const letters = Array.from({ length: 160 }, (_, i) => String.fromCharCode(0x4e00 + i));
  for (const source of [
    'a*'.repeat(250), `${letters.join('*')}*`, `(${'ab|'.repeat(160)}c)*`, `(${letters.join('|')})*`, '(ab|cd)*'.repeat(60),
    `${'('.repeat(240)}a${')'.repeat(240)}`, `${'(?:'.repeat(80)}a${'b)*'.repeat(80)}`, `(${'.?'.repeat(240)})*`,
  ]) {
    new RegExp(source);
    const started = performance.now();
    patternProblem(source);
    assert.ok(performance.now() - started < 2_000, source.slice(0, 40));
  }
});
