import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFileBlocks, parseSearchReplace, applyEdit, findPlaceholders,
  exportSurface, auditImports, cleanPath,
} from '../../../src/agent/protocol.js';
import { stripThink, extractJson, trimLog } from '../../../src/llm/text.js';

const F = '```';

test('parseFileBlocks: plain, fenced, and backtick-containing content', () => {
  const out = parseFileBlocks([
    'Here are the files.',
    '=== FILE: src/db.js ===',
    "export const x = 1;",
    '=== END FILE ===',
    '',
    '=== FILE: README.md ===',
    `${F}markdown`,
    '# Title',
    `${F}js`,
    'console.log(1)',
    F,
    'tail',
    F,
    '=== END FILE ===',
  ].join('\n'));
  assert.equal(out.truncated, null);
  assert.deepEqual(out.errors, []);
  assert.equal(out.files.length, 2);
  assert.equal(out.files[0].content, 'export const x = 1;\n');
  // the outer fence is stripped, the inner fenced js block survives intact
  assert.equal(out.files[1].content, `# Title\n${F}js\nconsole.log(1)\n${F}\ntail\n`);
});

test('parseFileBlocks: unfenced markdown file with inner fences is left untouched', () => {
  const out = parseFileBlocks(`=== FILE: a.md ===\n# T\n${F}js\nx\n${F}\n=== END FILE ===`);
  assert.equal(out.files[0].content, `# T\n${F}js\nx\n${F}\n`);
});

test('parseFileBlocks: missing END marker is reported as truncation, not written', () => {
  const out = parseFileBlocks('=== FILE: a.js ===\nexport const a = 1;\n=== END FILE ===\n=== FILE: b.js ===\nexport function b() {\n  return');
  assert.equal(out.files.length, 1);
  assert.equal(out.truncated.path, 'b.js');
  assert.match(out.truncated.partial, /return$/);
});

test('parseFileBlocks: think tags stripped, CRLF handled, unsafe paths rejected', () => {
  const out = parseFileBlocks('<think>=== FILE: evil.js ===\nx\n=== END FILE ===</think>\r\n=== FILE: ../../etc/passwd ===\r\nx\r\n=== END FILE ===\r\n=== FILE: `./ok.js` ===\r\nconst a = 1;\r\n=== END FILE ===');
  assert.deepEqual(out.files.map((f) => f.path), ['ok.js']);
  assert.equal(out.errors.length, 1);
  assert.equal(cleanPath('C:\\Windows\\x.js'), null);
  assert.equal(cleanPath('/abs/x.js'), null);
  assert.equal(cleanPath('**src\\util.js**:'), 'src/util.js');
});

test('parseSearchReplace: filename before fence, inside fence (diff-fenced), and reuse of last filename', () => {
  const text = [
    'src/a.js', `${F}js`, '<<<<<<< SEARCH', 'const a = 1;', '=======', 'const a = 2;', '>>>>>>> REPLACE', F,
    F, 'src/b.js', '<<<<<<< SEARCH', 'x', '=======', 'y', '>>>>>>> REPLACE', F,
    '<<<<<<< SEARCH', 'p', '=======', 'q', '>>>>>>> REPLACE',
  ].join('\n');
  const { edits, error } = parseSearchReplace(text);
  assert.equal(error, null);
  assert.deepEqual(edits.map((e) => e.path), ['src/a.js', 'src/b.js', 'src/b.js']);
  assert.equal(edits[0].replace, 'const a = 2;');
});

test('parseSearchReplace: cut-off block is an error (truncation)', () => {
  const { error } = parseSearchReplace('a.js\n<<<<<<< SEARCH\nx\n=======\ny');
  assert.match(error, /REPLACE/);
});

test('applyEdit: exact, $-safe, CRLF preserved', () => {
  const res = applyEdit('a\r\nconst price = 1;\r\nc\r\n', 'const price = 1;', "const price = '$&$1$$';");
  assert.equal(res.ok, true);
  assert.equal(res.strategy, 'exact');
  assert.equal(res.content, "a\r\nconst price = '$&$1$$';\r\nc\r\n");
});

test('applyEdit: trailing whitespace / smart quotes tolerated', () => {
  const res = applyEdit("function f() {   \n  return 'x';\n}\n", "function f() {\n  return \u2018x\u2019;", 'function f() {\n  return 1;');
  assert.equal(res.ok, true);
  assert.equal(res.strategy, 'normalized');
  assert.equal(res.content, 'function f() {\n  return 1;\n}\n');
});

test('applyEdit: uniformly outdented SEARCH/REPLACE is re-indented', () => {
  const file = 'class A {\n    run() {\n        return 1;\n    }\n}\n';
  const res = applyEdit(file, 'run() {\n    return 1;\n}', 'run() {\n    return 2;\n}');
  assert.equal(res.ok, true);
  assert.equal(res.strategy, 'indent');
  assert.equal(res.content, 'class A {\n    run() {\n        return 2;\n    }\n}\n');
});

test('applyEdit: ambiguous match refused; miss gives did-you-mean hint; identical refused', () => {
  const amb = applyEdit('x = 1\ny\nx = 1\n', 'x = 1', 'x = 2');
  assert.equal(amb.ok, false);
  assert.match(amb.reason, /matches 2 places/);
  const miss = applyEdit('function add(a, b) {\n  // sum\n  return a + b;\n}\n', 'function add(a, b) {\n  return a + b;\n}', 'function add(a, b) {\n  return a - b;\n}');
  assert.equal(miss.ok, false);
  assert.match(miss.hint, /\/\/ sum/);
  assert.equal(applyEdit('a\n', 'a', 'a').ok, false);
});

test('findPlaceholders: catches lazy elisions, not real code', () => {
  const bad = [
    '// ... rest of the code remains the same',
    '  // ... existing code ...',
    '# ... (remaining routes unchanged)',
    '/* ... */',
    '// TODO: implement validation',
    "throw new Error('Not implemented');",
    '  ...',
    '// rest of file omitted',
    '// Add your logic here',
    '<!-- rest of the page goes here -->',
  ];
  for (const line of bad) assert.equal(findPlaceholders(line).length, 1, line);
  const good = [
    'const all = [...a, ...b];',
    'function f(...args) { return args; }',
    "console.log('Loading...');",
    '// Spread the rest of the arguments into the call',
    'const { a, ...rest } = obj;',
    '// existing customers are matched by phone number',
  ];
  for (const line of good) assert.equal(findPlaceholders(line).length, 0, line);
});

test('exportSurface: real signatures incl. defaults, destructuring, multi-line', () => {
  const src = [
    "import { DatabaseSync } from 'node:sqlite';",
    "export const VERSION = '1.0';",
    "export function openDb(path = ':memory:') { return new DatabaseSync(path); }",
    'export async function addLead(db, { name, phone }) { return 1; }',
    'export async function sendMessage(',
    '  to,',
    '  { text, retries = 3 } = {},',
    ') {',
    '}',
    'export class Store extends Base {',
    'export const handler = async (req, res) => {};',
    'export default function main() {}',
    "export { a, b as c } from './x.js';",
  ].join('\n');
  assert.deepEqual(exportSurface(src), [
    'export const VERSION',
    "export function openDb(path = ':memory:')",
    'export async function addLead(db, { name, phone })',
    'export async function sendMessage( to, { text, retries = 3 } = {}, )',
    'export class Store extends Base',
    'export const handler = <function>',
    'export default function main()',
    "export { a, b as c } from './x.js'",
  ]);
});

test('auditImports: only node:* and relative specifiers are allowed', () => {
  const src = [
    "import http from 'node:http';",
    "import { x } from './x.js';",
    "import express from 'express';",
    "import fs from 'fs';",
    "const m = await import('left-pad');",
    "const r = require('lodash');",
    "export { y } from '../y.js';",
    "export * from 'zod';",
    "const s = 'import x from \\'not-real\\'';",
  ].join('\n');
  assert.deepEqual(auditImports(src).sort(), ['express', 'fs', 'left-pad', 'lodash', 'zod']);
});

test('extractJson: raw, fenced, prose-wrapped (citation marker does not shadow payload), failure', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson(`Sure!\n${F}json\n{"a":[1,2]}\n${F}\nDone.`), { a: [1, 2] });
  assert.deepEqual(extractJson('According to [1], here is the JSON: {"city":"Paris"}'), { city: 'Paris' });
  assert.deepEqual(extractJson('<think>{"no":1}</think>{"yes":2}'), { yes: 2 });
  assert.equal(extractJson('no json here'), undefined);
  assert.equal(extractJson('{"a": 1, "b": '), undefined); // truncated
});

test('trimLog and stripThink', () => {
  const log = ['AssertionError: boom', '    at f (file:///p/a.js:1:1)', '    at Test.run (node:internal/test_runner/test:1047:25)',
    '(node:1) ExperimentalWarning: SQLite is an experimental feature'].join('\n');
  assert.equal(trimLog(log), 'AssertionError: boom\n    at f (file:///p/a.js:1:1)');
  const long = 'x'.repeat(20000);
  const t = trimLog(long, 1000);
  assert.ok(t.length < 1100 && t.includes('characters omitted'));
  assert.equal(stripThink('<think>hmm</think>\nanswer'), 'answer');
  assert.equal(stripThink('reasoning leaked</think>answer'), 'answer');
});

import { parseDispute, parseSingleFile, cutToLastCompleteLine, stitchContinuation } from '../../../src/agent/protocol.js';

test('parseSingleFile: happy path, prose before, sentinel after', () => {
  const r = parseSingleFile(`I will write the module.\n\nsrc/db.js\n${F}js\nexport const a = 1;\n${F}\nEND_OF_FILE\n`, { expectedPath: 'src/db.js' });
  assert.deepEqual(r, { ok: true, path: 'src/db.js', content: 'export const a = 1;\n', warnings: [] });
});

test('parseSingleFile: file that itself contains fences (README) uses first-open..last-close', () => {
  const r = parseSingleFile(`README.md\n${F}markdown\n# App\n${F}bash\nnode server.js\n${F}\nDone.\n${F}\nEND_OF_FILE`, { expectedPath: 'README.md' });
  assert.equal(r.ok, true);
  assert.equal(r.content, `# App\n${F}bash\nnode server.js\n${F}\nDone.\n`);
});

test('parseSingleFile: truncation signals (finish_reason=length, missing closing fence, inner-fence trap)', () => {
  const cut = `src/a.js\n${F}js\nexport function f() {\n  return 1`;
  assert.equal(parseSingleFile(cut, { expectedPath: 'src/a.js', finishReason: 'length' }).reason, 'truncated');
  assert.equal(parseSingleFile(cut, { expectedPath: 'src/a.js', finishReason: 'stop' }).reason, 'truncated');
  // README cut right after an inner fenced block: last fence line is an inner one -> only the API signal saves us
  const trap = `README.md\n${F}markdown\n# App\n${F}bash\nnode server.js\n${F}\n`;
  assert.equal(parseSingleFile(trap, { expectedPath: 'README.md', finishReason: 'length' }).reason, 'truncated');
  assert.equal(parseSingleFile(trap, { expectedPath: 'README.md', finishReason: null }).reason, 'truncated');
});

test('parseSingleFile: missing sentinel tolerated on clean stop; wrong path rejected; bogus dir prefix tolerated', () => {
  const ok = parseSingleFile(`**src/a.js**:\n${F}\nconst a = 1;\n${F}\n`, { expectedPath: 'src/a.js' });
  assert.equal(ok.ok, true);
  assert.equal(ok.warnings.length, 1);
  assert.equal(parseSingleFile(`src/other.js\n${F}\nx\n${F}\nEND_OF_FILE`, { expectedPath: 'src/a.js' }).reason, 'path-mismatch');
  const pre = parseSingleFile(`path/to/a.js\n${F}\nx\n${F}\nEND_OF_FILE`, { expectedPath: 'src/a.js' });
  assert.equal(pre.ok, true);
  assert.equal(pre.path, 'src/a.js');
  assert.equal(parseSingleFile('no code here', { expectedPath: 'a.js' }).reason, 'no-fence');
});

test('cutToLastCompleteLine + stitchContinuation: overlap removed, fences and sentinel stripped', () => {
  const partial = 'export function a() {\n  return 1;\n}\n\nexport function b() {\n  const x = [1, 2';
  const { kept, lastLines } = cutToLastCompleteLine(partial);
  assert.equal(kept.endsWith('export function b() {'), true);
  assert.match(lastLines, /export function b\(\) \{$/);
  const cont = `${F}js\nexport function b() {\n  const x = [1, 2, 3];\n  return x;\n}\n${F}\nEND_OF_FILE`;
  const s = stitchContinuation(kept, cont);
  assert.equal(s.overlap, 1);
  assert.equal(s.complete, true);
  assert.equal(s.content, 'export function a() {\n  return 1;\n}\n\nexport function b() {\n  const x = [1, 2, 3];\n  return x;\n}\n');
  const s2 = stitchContinuation(kept, '  const x = [1, 2, 3];\n  return x;\n}');
  assert.equal(s2.overlap, 0);
  assert.equal(s2.complete, false);
  assert.equal(s2.content, s.content);
});

test('stitchContinuation: complete only when the model finished the file', () => {
  const html = '<!doctype html>\n<html>\n<body>';
  /** @param {string} text @param {string} [kept] */
  const complete = (text, kept = html) => stitchContinuation(kept, text).complete;
  assert.equal(complete('I am sorry, I cannot see the previous file. Please send it again.'), false);
  assert.equal(complete('</body>\n</html>\nEND_OF_FILE'), true);
  assert.equal(complete(`</body>\n</html>\n${F}`), true, 'closes the code block of the first answer');
  assert.equal(complete(`${F}html\n</body>\n</html>\n${F}`), true, 'in a code block of its own');
  assert.equal(complete(`Sorry, here is an example:\n${F}html\n<p>\n${F}`), false, 'the block belongs to the prose');
  assert.equal(complete(`${F}html\n</body>`), false, 'cut off again');

  // A document that was cut inside one of its own code samples.
  const readme = `# App\n${F}bash\nnode server.js`;
  const rest = stitchContinuation(readme, `npm test\n${F}\nDone.\n${F}\nEND_OF_FILE`);
  assert.deepEqual([rest.complete, rest.content], [true, `# App\n${F}bash\nnode server.js\nnpm test\n${F}\nDone.\n`]);
  const closing = stitchContinuation(readme, `${F}\nDone.\n${F}\nEND_OF_FILE`);
  assert.deepEqual([closing.complete, closing.content], [true, `# App\n${F}bash\nnode server.js\n${F}\nDone.\n`]);
});

test('stitchContinuation: a continuation that starts the file again is the file', () => {
  const kept = '<!doctype html>\n<html>\n<head><title>Shop</title></head>\n<body>\n<h1>Shop</h1>';
  const full = `${kept}\n<p>x</p>\n</body>\n</html>`;
  for (const answer of [
    `${F}html\n${full}\n${F}\nEND_OF_FILE`, `${full}\n${F}\nEND_OF_FILE`, `${full}\nEND_OF_FILE`,
    `public/index.html\n${F}html\n${full}\n${F}\nEND_OF_FILE`,
    `Here is the complete file again:\n\npublic/index.html\n${F}html\n${full}\n${F}`,
  ]) {
    const s = stitchContinuation(kept, answer);
    assert.deepEqual([s.complete, s.restarted, s.content], [true, true, `${full}\n`], answer.slice(0, 40));
  }
  assert.equal(stitchContinuation(kept, `${F}html\n${kept}\n<p>x`).complete, false, 'cut off again');
  // Files whose lines repeat are not taken for a new start.
  const list = stitchContinuation('<ul>\n<li>a</li>\n<li>b</li>', `<li>c</li>\n</ul>\n<ul>\n<li>a</li>\n</ul>\n${F}`);
  assert.deepEqual([list.restarted, list.content], [false, '<ul>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ul>\n<ul>\n<li>a</li>\n</ul>\n']);
});

test('stitchContinuation: a sentence to the reader never ends up in the file', () => {
  const kept = '<!doctype html>\n<html>\n<body>';
  const rest = `<p>x</p>\n</body>\n</html>\n${F}\nEND_OF_FILE`;
  for (const sentence of [
    'Here is the rest of the page:', "Here's the remaining code:", 'I am sorry, I cannot see the previous file.', 'Sure! Continuing from there.',
    'Continuing the file from where it was cut off:',
  ]) {
    const s = stitchContinuation(kept, `${sentence}\n\n${rest}`);
    assert.deepEqual([s.complete, s.prose], [false, true], sentence);
  }
  // Text of the page itself is not taken for one.
  for (const line of ['Here is our menu for today.', 'Sorry to see you go!', '<p>Here is the rest of the story:</p>', 'This is the best page of all.', 'I am a baker.', 'okay {']) {
    assert.equal(stitchContinuation(kept, `${line}\n${rest}`).complete, true, line);
  }
});

test('parseDispute reads an objection to a test, and nothing else', () => {
  assert.equal(parseDispute('TEST_CONTRADICTS_SPEC: test/a.test.js counts 10 words, there are 9.\nEND_OF_FILE'), 'test/a.test.js counts 10 words, there are 9.');
  assert.equal(parseDispute(`${F}\n**TEST_CONTRADICTS_SPEC** wrong\nnumber\n${F}`), 'wrong number');
  assert.equal(parseDispute('TEST_CONTRADICTS_SPEC'), '', 'without a reason');
  assert.equal(parseDispute(`src/a.js\n${F}js\nconst a = 1;\n${F}\nEND_OF_FILE\nTEST_CONTRADICTS_SPEC: by the way`), null, 'the file counts');
  assert.equal(parseDispute('The test is wrong.'), null);
});
