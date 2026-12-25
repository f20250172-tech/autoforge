// @ts-check
/** The check of the project's pages: what it finds, and what it leaves alone. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { HttpError } from '../../lib/service.js';
import { checkPages, findMissing, readScript, readTags } from './page-rules.js';
import { start, tempDir } from './helper.js';

/** Written apart, so that nobody takes the texts below for imports of this file. */
const LOAD = 'import';

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files content by name in public/ */
function pages(t, files) {
  const dir = tempDir(t);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

/** @param {import('node:test').TestContext} t @param {string} html @param {Record<string, string>} [files] */
const problemsOf = (t, html, files = {}) => checkPages(pages(t, { 'index.html': html, ...files })).problems;

test('a good page passes, and so does a project without pages', (t) => {
  const files = {
    'main.js': `import { api } from './lib/api.js';\nexport { api };\nconst b = await ${LOAD}('./parts/b.js');\nb.b();`,
    'parts/b.js': "import '../main.js';\nexport const b = () => 1;",
    'lib/api.js': 'export const api = 1; x.innerHTML = 1;',
  };
  assert.deepEqual(problemsOf(t, `<!doctype html><html lang="en"><head><title>1 < 2 & <style></title>
    <!-- <script>old()</script> <p onclick="x()"> -->
    <link rel="canonical" href="https://shop.example/"><link rel="stylesheet" href="/style.css?v=2">
    <script type="module" src="/main.js"></script><script type="application/ld+json">{"@type":"Shop"}</script></head>
    <body><p title="style=x onclick=y" data-style="a" one two>Text</p><a href="https://maps.example">Map</a>
    <a href="mailto:a@b.example">Mail</a><a href="#top">Up</a><img src="data:image/png;base64,AA==" alt="">
    <textarea><script>only text</script></textarea></body></html>`, files), []);
  assert.deepEqual(checkPages(path.join(tempDir(t), 'missing')), { problems: [], references: [] });
});

test('scripts and styles inside of the HTML are found, each with its line and what to do', (t) => {
  /** @type {[string, RegExp][]} */
  const cases = [
    ['\n<script type="module">start()</script>', /^public\/index\.html:2: the code inside this <script>.*\/main\.js/],
    ['<SCRIPT>start()</SCRIPT>', /is blocked and never runs/],
    ['<script src="/main.js">start()</script>', /is blocked and never runs/],
    ['<script></script>', /is blocked and never runs/],
    ['<style>p { color: red }</style>', /Move them to public\/style\.css/],
    ['<svg><style>p {}</style></svg>', /Move them to public\/style\.css/],
    ['<p style="color: red">x</p>', /the attribute style="…" is blocked/],
    ["<p STYLE='color: red'>x</p>", /the attribute style="…" is blocked/],
    ['<button type=button onclick=go()>x</button>', /addEventListener\('click', …\)/],
    ['<form\n  onSubmit="return go()"></form>', /addEventListener\('submit', …\)/],
    ['<a href="javascript:go()">x</a>', /begins with "javascript:"/],
  ];
  for (const [html, message] of cases) {
    const problems = problemsOf(t, html, { 'main.js': '' });
    assert.equal(problems.length, 1, `${html}: ${problems}`);
    assert.match(problems[0], message);
  }
});

test('what a page loads from another website is found, a link to one is not', (t) => {
  for (const html of [
    '<script src="https://cdn.example/x.js"></script>', '<link rel="stylesheet" href="//cdn.example/x.css">',
    '<link rel="icon" href="https://x.example/i.png">', '<img src="http://x.example/a.png">',
    '<img srcset="/a.png 1x, https://x.example/b.png 2x">', '<iframe src="https://maps.example"></iframe>',
    '<form action="https://forms.example"></form>',
  ]) assert.match(problemsOf(t, html).join(), /names another website/, html);
  assert.deepEqual(problemsOf(t, '<a href="https://x.example/">x</a><link rel="me" href="https://x.example">'), []);
});

test('a script that uses import but is not loaded as a module is found', (t) => {
  const files = {
    'main.js': "import { b } from './b.js';", 'b.js': 'export const b = 1;', 'old.js': `${LOAD}('./b.js');`,
  };
  const html = '<script src="/main.js"></script><script src="/old.js"></script>'
    + '<script type="module" src="/b.js"></script>';
  const problems = problemsOf(t, html, files);
  assert.equal(problems.length, 1, String(problems));
  assert.match(problems[0], /\/main\.js uses import or export.*type="module"/);
});

test('scripts that write HTML are found, words in comments and texts are not', (t) => {
  for (const code of [
    'list.innerHTML = `<b>${name}</b>`;', "el.insertAdjacentHTML('beforeend', x);", 'a.outerHTML = b;',
    'document.write(x);', 'const s = `${box.innerHTML = x}`;', "el('p', { innerHTML: x });",
    'const r = /[/"\']/; box.innerHTML = r;']) {
    const found = problemsOf(t, '', { 'main.js': `\n${code}` }).join();
    assert.match(found, /^public\/main\.js:2: .* is blocked, because/, code);
  }
  assert.deepEqual(problemsOf(t, '', { 'main.js': `// never innerHTML
    /* nor document.write() */ const text = 'innerHTML'; const other = \`outerHTML \${text} innerHTML\`;
    const quote = /["'\`]/g; const half = 4 / 2 / 1; const url = 'http://x.example'; my.documentwrite();` }), []);
});

test('an import of a file that does not exist, a package or another website is found', (t) => {
  for (const [code, message] of /** @type {[string, RegExp][]} */ ([
    ["import { api } from './api.js';", /there is no file public\/api\.js/],
    ["import './lib/api.js';", /there is no file public\/lib\/api\.js/],
    ["export * from '../src/a.js';", /there is no file public\/src\/a\.js/],
    [`const m = await ${LOAD}('./late.js');`, /there is no file public\/late\.js/],
    ["import dayjs from 'dayjs';", /'dayjs' is blocked or not found/],
    ["import {\n  a,\n} from 'https://cdn.example/x.js';", /can import only files in public/],
  ])) {
    const problems = problemsOf(t, '', { 'main.js': code });
    assert.equal(problems.length, 1, `${code}: ${problems}`);
    assert.match(problems[0], message);
  }
  assert.deepEqual(problemsOf(t, '', { 'main.js': `say('import x from \\'dayjs\\''); Array.from('abc'); // from 'x'
    const page = (name) => ${LOAD}('./pages/' + name); const other = (name) => ${LOAD}(\`./\${name}.js\`);` }), []);
});

test('addresses of the site are asked from the running service', async (t) => {
  const html = `<link rel="stylesheet" href="style.css"><script type="module" src="/main.js"></script>
    <img src="/qr.png"><a href="/shop">1</a><a href="/api/admin/list.csv">2</a><a href="/entry/5?a=1&amp;b=2">3</a>
    <a href="/files">4</a><form action="/api/send" method="post"></form>
    <a href="/admin/login">bad</a><a href="help.html#x">bad</a><img src="/pic%20ture.png">`;
  const publicDir = pages(t, { 'deep/index.html': html, 'deep/style.css': '', 'main.js': '', 'files/index.html': '' });
  /** @type {string[]} */
  const seen = [];
  const site = await start(t, ({ router }) => {
    router.get('/qr.png', () => Buffer.from('x'));
    router.get('/shop', () => 'shop');
    router.get('/entry/:id', ({ query }) => {
      seen.push(query.b);
      throw new HttpError(404, 'This entry does not exist.'); // the database of a test is empty
    });
    router.post('/api/send', () => {});
    router.admin('GET', '/api/admin/list.csv', () => 1);
  }, { publicDir });
  const { problems, references } = checkPages(publicDir);
  assert.deepEqual(problems, []);
  const missing = await findMissing(references, (address) => site.request('GET', address));
  assert.deepEqual(missing.map((line) => /^public\/deep\/index\.html:\d: "([^"]+)" leads to nothing/.exec(line)?.[1]),
    ['/admin/login', 'help.html#x', '/pic%20ture.png']);
  assert.match(missing[1], /no file public\/deep\/help\.html and no route '\/deep\/help\.html'/);
  assert.deepEqual(seen, ['2']);
});

test('odd HTML and scripts are read without harm', () => {
  const tags = readTags('<p a=1 A=2 b=\'"\' c>x</p><script>if (a < b) "</p>"');
  assert.deepEqual(tags.map((tag) => [tag.name, tag.content]), [['p', ''], ['script', 'if (a < b) "</p>"']]);
  assert.equal(readTags('<p a=1 A=2>')[0].attributes.get('a'), '1');
  for (const source of ['`', '`${', '`${`${1}`}`', "'", '/*', '/', 'a = b\n/ c', '}', '"\\']) readScript(source);
  assert.deepEqual(readScript('a(`x${b({ c: `y` })}z`)').texts, ['x', 'y', 'z']);
});
