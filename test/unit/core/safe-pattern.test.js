// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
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

test('a group that can be empty is refused when it must repeat, and accepted when it need not', () => {
  for (const source of [
    '^(\\d?){26}$', '^(a?){30}$', '^(?:[a-z]?){24,40}$', '^(?:\\d?){40}-$', '^(?:|a){30}$', '^(?:\\d{0,1}){30}$',
    '(?:.?){30}\\n', '^(?:(?:a?){5}){5}$', '^(?:(?=a)a?){30}$', '^(?:a?){12}(?:a?){12}$', '^(?:a?){2,}$', '^(?:a*){3}$',
    // The same with rounds, or a place, that can be empty in several ways.
    '^(?:|){30}x', '^(?:\\b|^){30}x', `^${'(?:|)'.repeat(30)}x`, '^(?:a(?:b*|c*))*$', '^(?:a(?:|\\b)){1,40}$',
  ]) {
    assert.match(patternProblem(source) ?? '', /repeats a group/, source);
  }
  for (const source of [
    '^(\\d?)$', '^(-?\\d?)?$', '^(?:a?)*$', '^(?:a?){0,5}$', '^(?:a?){1,30}$', '^(?:\\d{0,2}){1}$', '^\\d{0,26}$', '^(?:\\d ?){16}$',
    '^(\\d*|[a-z]*)$', '^(?:|a|bc)$', '^(\\s*\\w)*$', '^[a-f\\d]{4}(-?[a-f\\d]{4}){3}$',
  ]) {
    assert.equal(patternProblem(source), null, source);
  }
});

const TIMING_WORKER = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ source, texts }) => {
  const pattern = new RegExp(source);
  const started = performance.now();
  for (const text of texts) pattern.test(text);
  parentPort.postMessage(performance.now() - started);
});`;

test('random patterns that are accepted are quick, also with groups that can be empty', async (t) => {
  let seed = 20_240_611;
  const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
  const pick = (/** @type {string[]} */ list) => list[Math.floor(random() * list.length)];
  const atom = () => pick(['a', 'b', '[ab]', '\\w', '.', '[^b]', '\\d', '-', '\\b']);
  const quantifier = () => pick(['', '', '*', '+', '?', '{2,}', '{0,3}', '{3}', '{1,40}', '{20}', '{30}', '{2,30}', '+?']);
  /** @param {number} depth @returns {string} */
  const generate = (depth) => Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
    if (depth === 0 || random() < 0.5) return atom() + (random() < 0.5 ? quantifier() : pick(['', '?']));
    const alternatives = [generate(depth - 1), ...(random() < 0.35 ? [generate(depth - 1)] : [])];
    if (random() < 0.25) alternatives.splice(Math.floor(random() * 2), 0, '');
    return `(?:${alternatives.join('|')})${quantifier()}`;
  }).join('');
  const texts = ['a', 'b', 'ab', 'a-', '1', 'aab'].flatMap((unit) => ['!', '\n', 'b'].map((end) => unit.repeat(40) + end));

  const worker = new Worker(TIMING_WORKER, { eval: true });
  t.after(() => worker.terminate());
  let accepted = 0;
  let optionalGroups = 0;
  for (let i = 0; i < 6_000; i++) {
    const source = `${pick(['^', '^', ''])}${generate(2)}${pick(['$', '!', ''])}`;
    if (/\?\)\{(?:3|[23]0|2,30|2,)\}/.test(source)) optionalGroups++;
    try {
      new RegExp(source);
    } catch {
      continue; // `\\b*` is not a pattern
    }
    if (patternProblem(source) !== null) continue;
    accepted++;
    const ms = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${source} does not end`)), 20_000);
      worker.once('message', (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      worker.postMessage({ source, texts });
    });
    assert.ok(ms < 2_000, `${source} took ${ms} ms`);
  }
  assert.ok(accepted > 500 && optionalGroups > 100, `${accepted} accepted, ${optionalGroups} with optional groups`);
});

test('repetitions that share characters are refused when there are too many of them', () => {
  assert.equal(patternProblem('^\\d+\\d+$'), null, 'one pair is quick enough');
  for (const source of [
    '^\\d+\\d+\\d+$', '.*.*.*x', '\\d+\\d+x', '\\w{2,}a*^', '^(.*?,){11}P', '[^\\s@]+@[^\\s@]+\\.[^\\s@]+$', '^a*(-a*)?a*-?a*$',
  ]) {
    assert.match(patternProblem(source) ?? '', /one after another|repeats a group/, source);
  }
});

test('a long text that is read again behind every length of a repetition is refused', () => {
  for (const source of ['.+\\w{20}!', '.+[ab]{250}!', `.+${'\\w'.repeat(100)}!`, `.+${'ab'.repeat(120)}!`, '^\\w+(?=\\w{400}!)']) {
    assert.match(patternProblem(source) ?? '', /one after another|only allowed at the beginning/, source);
  }
  for (const source of [
    '^.+\\w{20}!', '.+\\.json$', '\\w+\\d{4}$', '[0-9a-f]{32}', '\\d+(?!\\d{3})', '.+example\\.com/some/long/path/here$',
  ]) {
    assert.equal(patternProblem(source), null, source);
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
