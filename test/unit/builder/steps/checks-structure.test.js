// @ts-check
/** A statement test cannot hide a failure, and none of its checks can be left out: both sides of the gate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { writtenChecks } from '../../../../src/builder/steps/check-gate.js';
import { statementTestProblems } from '../../../../src/builder/steps/checks.js';
import { FEATURE, PAGE_TEST, REQUEST_TEST } from './checks-project.js';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { startTestService } from '../lib/testing.js';\nimport { createApp } from '../src/app.js';\n";
const START = '  const site = await startTestService(createApp);\n  t.after(site.close);\n';
const ASKS = "  const answer = await site.request('POST', '/api/orders', { body: {} });\n";
const OPENS = "  const page = await (await openBrowser(t)).open(site, '/orders.html');\n";
/** @param {string} body of the test of F2.2 @param {string} [more] behind the tests @param {string} [head] */
const requests = (body, more = '', head = HEAD) => statementTestProblems(
  `${head}test('F2.1 one', async (t) => {\n${START}${ASKS}  assert.equal(answer.status, 400);\n});\ntest('F2.2 two', async (t) => {\n${START}${ASKS}${body}\n});\n${more}`, { path: REQUEST_TEST, feature: FEATURE });
/** @param {string} body @param {string} [more] */
const pages = (body, more = '') => statementTestProblems(
  `${HEAD}import { openBrowser } from '../lib/browser-testing.js';\ntest('F2.1 one', async (t) => {\n${START}${OPENS}  await page.waitForText('main', 'x');\n});\ntest('F2.2 two', async (t) => {\n${START}${OPENS}${body}\n});\n${more}`, { path: PAGE_TEST, feature: FEATURE });

/** @param {(body: string, more?: string) => string[]} gate @param {Record<string, string | [string, string]>} cases @param {RegExp} says */
function refuses(gate, cases, says) {
  for (const [name, one] of Object.entries(cases)) {
    const [body, more] = Array.isArray(one) ? one : [one];
    const problems = gate(body, more);
    assert.ok(problems.length > 0, `not refused: ${name}`);
    assert.match(problems.join('\n'), says, name);
  }
}

test('nothing may catch the error of a check', () => {
  refuses(requests, {
    'try and catch': '  try { assert.equal(answer.status, 400); } catch (err) { console.log(err); }',
    'catch without a name': '  try { assert.equal(answer.status, 400); } catch { }',
    'around the request alone': "  try { await site.request('GET', '/x'); } catch (err) { }\n  assert.equal(answer.status, 400);",
    '.catch()': '  await Promise.resolve(answer).then((a) => a).catch(() => {});\n  assert.equal(answer.status, 400);',
    '.catch() in the next line': "  await site.request('GET', '/x')\n    .catch(() => {});\n  assert.equal(answer.status, 400);",
    'a second function of then()': "  await site.request('GET', '/x').then((a) => a, () => {});\n  assert.equal(answer.status, 400);",
    'Promise.allSettled': '  await Promise.allSettled([1]);\n  assert.equal(answer.status, 400);',
    'return in finally': '  try { assert.equal(answer.status, 400); } finally { return; }',
    'a listener of the process': "  process.on('unhandledRejection', () => {});\n  assert.equal(answer.status, 400);",
  }, /assert the status first|hides? an error/);
  refuses(pages, {
    'a caught wait': "  await page.waitForText('main', 'x').catch(() => {});",
    'a wait in try and catch': "  try {\n    await page.waitForText('main', 'x');\n  } catch (err) {\n    console.log('not shown yet');\n  }",
  }, /catch must not be used in this file/);
});

test('no check stands behind a condition', () => {
  refuses(requests, {
    if: "  if (answer.status === 400) assert.equal(answer.json.error, 'x');",
    'if with braces': '  if (answer.json) {\n    assert.equal(answer.status, 400);\n  }',
    'if in the line before': '  if (answer.json)\n    assert.equal(answer.status, 400)',
    'a block in an if': '  if (answer.json) { { assert.equal(answer.status, 400); } }',
    else: '  if (answer.json) console.log(1);\n  else assert.equal(answer.status, 400);',
    'else with braces': '  if (answer.json) { console.log(1); } else { assert.equal(answer.status, 400); }',
    'an if around a loop': '  if (answer.json) for (const a of [answer]) assert.equal(a.status, 400);',
    while: '  while (answer.json) { assert.equal(answer.status, 400); break; }',
    '? :': '  answer.json ? assert.equal(answer.status, 400) : null;',
    ': of ? :': '  const x = answer.json ? { a: 1 } : assert.equal(answer.status, 400);',
    '&&': '  answer.json && assert.equal(answer.status, 400);',
    '|| in brackets': '  answer.json || (console.log(1), assert.equal(answer.status, 400));',
    '??': '  answer.json ?? assert.equal(answer.status, 400);',
    'over two lines, without semicolons': '  answer.json\n    && assert.equal(answer.status, 400)',
    switch: '  switch (answer.status) { case 400: assert.equal(1, 1); break; default: }',
    'a subtest': "  if (answer.json) await t.test('part', () => { assert.equal(answer.status, 400); });",
    'a loop with forEach': '  answer.json && [answer].forEach((a) => assert.equal(a.status, 400));',
    'a helper': ['  if (answer.json) refused(answer);', 'function refused(a) { assert.equal(a.status, 400); }'],
    'a helper of a helper': ['  first(answer);', 'const first = (a) => { if (a.json) second(a); };\nconst second = (a) => assert.equal(a.status, 400);'],
    'an assertion of the test itself': '  if (answer.json) t.assert.equal(answer.status, 400);',
  }, /line \d+: .* stands behind a condition \(.+\), so it may never run\. Send the request, assert the status first, then the field/);
  refuses(pages, {
    'a wait': "  if ((await page.text('main')).includes('x')) await page.waitForText('main', 'x');",
    'an action': "  if (await page.isVisible('#more')) await page.click('#more');\n  await page.waitForText('main', 'x');",
    'a field': "  answer && await page.fill('#name', 'Ann');\n  await page.waitForText('main', 'x');",
  }, /stands behind a condition .* Do every step on the page directly in the test/);
});

test('no check stands in a function that nobody may call, or behind a way out', () => {
  refuses(requests, {
    'a timer': '  setTimeout(() => assert.equal(answer.status, 400), 0).unref();',
    'then()': "  site.request('GET', '/x').then((a) => { assert.equal(a.status, 400); });",
    'some()': '  [answer].some((a) => { assert.equal(a.status, 400); return true; });',
    'a stand-in': "  site.outside('https://a.example/', (request) => { assert.equal(request.method, 'POST'); return {}; });",
    'an object without a name': '  site.x = { status() { assert.equal(answer.status, 400); } };',
    'a function of the file that does not call it': ['  keep(() => { assert.equal(answer.status, 400); });', 'const keep = (work) => { console.log(typeof work); };'],
    'a function of the file that calls something else': ['  each(1, () => { assert.equal(answer.status, 400); });', 'function each(work, other) { work(); return other; }'],
    'an assertion that is expected to fail': '  assert.throws(() => assert.equal(answer.status, 400));',
  }, /is inside a (?:function|method).*so it may never run/);
  refuses(requests, {
    'never called': ['  assert.ok(site);', 'function refused(a) { assert.equal(a.status, 400); }'],
    'only passed on': ['  setTimeout(refused, 0);', 'function refused(a) { assert.equal(a.status, 400); }'],
    'a function in an object that nobody calls': '  const checks = { status: () => assert.equal(answer.status, 400) };',
    'a method that nobody calls': '  const checks = { status() { assert.equal(answer.status, 400); } };',
    'another method is called': '  const checks = { status() { assert.equal(answer.status, 400); }, other() {} };\n  checks.other();',
  }, /holds checks and is/);
  refuses(requests, {
    'a method behind a condition': ['  if (answer.json) checks.refused(answer);', 'const checks = { refused(a) { assert.equal(a.status, 400); } };'],
    'a helper that calls what it is given under a condition': ['  await when(answer.json, () => { assert.equal(answer.status, 400); });', 'async function when(is, work) { if (is) await work(); }'],
  }, /stands behind a condition \(if\), so it may never run/);
  refuses(requests, {
    return: '  if (answer.status !== 400) return;\n  assert.equal(answer.json.error, 1);',
    'return in a helper': ['  refused(answer);', 'function refused(a) {\n  if (!a.json) { return; }\n  assert.equal(a.status, 400);\n}'],
    'return before a subtest': "  if (!answer.json) return;\n  await t.test('part', () => { assert.equal(answer.status, 400); });",
    continue: '  for (const a of [answer]) {\n    if (!a.json) continue;\n    assert.equal(a.status, 400);\n  }',
  }, /leaves before .* so that check may never run/);
});

test('what cannot be counted has to be written so that it can', () => {
  refuses(requests, { 't.assert.ok()': '  t.assert.ok(answer.status === 400);' }, /write assert\.ok\(…\) in place of t\.assert\.ok\(…\)/);
  refuses(requests, { 'assert()': '  assert(answer.status === 400);' }, /write assert\.ok\(…\) or a comparison such as assert\.equal\(actual, expected\)/);
  refuses(requests, { 'another name': '  const check = assert.equal;\n  if (answer.json) check(answer.status, 400);', 'one function of it': '  const { equal } = assert;\n  equal(answer.status, 400);' }, /assert must be used directly/);
  refuses(pages, { 'another name': "  const wait = page.waitForText;\n  await wait('main', 'x');" }, /page\.waitForText must be called directly/);
  refuses(pages, { 'taken out': "  const { waitForText } = page;\n  await waitForText('main', 'x');", 'by a text': "  await page['waitForText']('main', 'x');" }, /write page\.click\(…\), page\.waitForText\(…\) and so on directly/);
});

test('honest tests pass', () => {
  /** @type {Record<string, string | [string, string?, string?]>} */
  const honest = {
    'try with finally': '  try {\n    assert.equal(answer.status, 400);\n  } finally {\n    await site.close();\n  }',
    'for of': '  for (const a of [answer, answer]) {\n    assert.equal(a.status, 400);\n  }',
    'for without braces': '  for (const a of [answer]) assert.equal(a.status, 400);',
    'for await': '  for await (const a of [answer]) { assert.equal(a.status, 400); }',
    'for with a counter': '  let n = 0;\n  for (let i = 0; i < 9 && n !== 3; i++) n++;\n  assert.equal(n, 3);',
    forEach: '  [answer].forEach((a) => assert.equal(a.status, 400));',
    'map in Promise.all': "  await Promise.all(['a', 'b'].map(async (name) => {\n    const a = await site.request('GET', name);\n    assert.equal(a.status, 404);\n  }));",
    subtests: "  await t.test('part', async () => { assert.equal(answer.status, 400); });",
    'a hook': '  t.after(() => { assert.equal(answer.status, 400); });',
    'a helper below': ['  await refused(site, {});', 'async function refused(site, body) {\n  assert.equal((await site.request(\'POST\', \'/x\', { body })).status, 400);\n}'],
    'a helper as a constant, called in a loop': ['  for (const a of [answer]) refused(a);\n  [answer].forEach(refused);', 'const refused = (a) => assert.equal(a.status, 400);'],
    'a helper with a condition that checks nothing': ['  assert.equal(await send(site), 400);', "async function send(site, more) {\n  if (more) return 1;\n  return (await site.request('POST', '/x')).status;\n}"],
    'a helper that looks for something': ['  assert.equal(find(answer).status, 400);', "function find(a) {\n  for (const one of [a]) if (one.status) return one;\n  assert.fail('not there');\n}"],
    'throws and rejects': "  assert.throws(() => JSON.parse('{'));\n  await assert.rejects(async () => { await site.request('GET', 'x'); }, /x/);",
    'conditions inside of an assertion': "  assert.ok(answer.status === 400 && answer.text !== '');\n  assert.equal(answer.json?.error ?? '', answer.json ? 'x' : '');",
    'conditions before it': "  const body = answer.json ? { a: 1 } : {};\n  if (answer.json) { body.b = 1; }\n  assert.deepEqual(body, {});",
    'a condition before it, without semicolons': '  const ok = answer.json && answer.status\n  assert.equal(ok, 400)\n  if (ok) console.log(1)\n  assert.ok(ok)',
    'while without a check': '  let n = 0;\n  while (n < 3) n++;\n  assert.equal(n, 3);\n  do { n--; } while (n > 0)\n  assert.equal(n, 0);',
    'break in a loop without a check': '  let last;\n  for (const a of [answer]) { if (a.json) break; last = a; }\n  assert.equal(last, undefined);',
    'a function that a helper always calls': ['  await withSite(t, async (s) => {\n    assert.equal((await s.request(\'GET\', \'/x\')).status, 404);\n  });', 'async function withSite(t, work) {\n  const s = await startTestService(createApp);\n  t.after(s.close);\n  await work(s);\n}'],
    'the same as a constant, with the name of a function': ['  each([1], refused);\n  function refused(n) { assert.equal(answer.status, 400 * n); }', 'const each = (list, work) => { for (const one of list) work(one); };'],
    'methods of an object': ['  await checks.refused(site);\n  checks.same(1);', "const checks = {\n  async refused(site) { assert.equal((await site.request('GET', '/x')).status, 404); },\n  same: (a) => assert.equal(a, 1),\n};"],
    'an error of its own': "  if (answer.status !== 400) throw new Error('accepted');\n  assert.ok(answer.json);",
    'words in texts and comments': "  // if (x) assert.equal(1, 2); .catch()\n  assert.equal('if (x) try { } catch { }'.length, 23);",
    'called at once': '  await (async () => { assert.equal(answer.status, 400); })();',
    'single functions': ['  equal(answer.status, 400);\n  ok(answer.json);', '', HEAD.replace('import assert', 'import assert, { equal, ok }')],
    'a list with fill() and a word like assert': "  const list = answer.json ? new Array(3).fill('a') : [];\n  const asserted = list; const o = { assert: 1 };\n  assert.equal(asserted.length + o.assert, 4);",
    'a type of error': '  assert.throws(() => { throw new assert.AssertionError({}); }, assert.AssertionError);',
  };
  for (const [name, one] of Object.entries(honest)) {
    const [body, more, head] = Array.isArray(one) ? one : [one];
    assert.deepEqual(requests(body, more, head), [], name);
  }
  for (const [name, one] of Object.entries({
    'reads what is there': "  const text = await page.text('main');\n  assert.equal(text.includes('x'), false);\n  if (await page.isVisible('#more')) console.log(text);",
    'a loop': "  for (const name of ['a', 'b']) {\n    await page.fill('#name', name);\n    await page.click('button');\n    await page.waitForText('main', name);\n  }",
    'something that cannot be clicked': "  await assert.rejects(() => page.click('#gone'));",
    'two visitors': "  const browser = await openBrowser(t);\n  const owner = await browser.open(site, '/admin.html');\n  await owner.signInAsOwner();\n  await owner.waitForText('main', 'x');",
    'a helper': ['  await order(page);', "async function order(page) {\n  await page.fill('#name', 'x');\n  await page.click('button');\n}"],
  })) {
    const [body, more] = Array.isArray(one) ? one : [one];
    assert.deepEqual(pages(body, more), [], name);
  }
});

test('every assertion and every wait has its place and the loop around it, so that it can be compared with what ran', () => {
  const text = `${HEAD}import { openBrowser } from '../lib/browser-testing.js';
test('F2.1 one', async (t) => {
  assert.equal(1, 1);
  for (const a of [])
    assert.ok(a);
  [1].forEach((a) => {
    for (const b of [a]) { assert
      .equal(b, 1); }
    assert.fail('not there');
  });
  const page = await (await openBrowser(t)).open({}, '/');
  await page.click('#a');
  await page.waitForText('main', 'x');
  t.assert.equal(1, 1);
});
`;
  assert.deepEqual(writtenChecks(text).map(({ what, line, loop }) => [what, line, loop]).sort((a, b) => Number(a[1]) - Number(b[1])),
    [['assert.equal()', 7, null], ['assert.ok()', 9, 8], ['assert.equal()', 11, 11], ['page.waitForText()', 17, null], ['assert.equal()', 18, null]], 'an action is none, and neither is what always fails');
  for (const { start, end, what } of writtenChecks(text)) assert.match(text.slice(start, end), new RegExp(`^[\\w.\\s]*${what.split('.')[1].slice(0, -2)}\\(?$`));
});
