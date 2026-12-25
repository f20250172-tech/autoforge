// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED_TAGS, parseMarkdown, safeHref } from '../../../ui/markdown.js';

/** @typedef {import('../../../ui/markdown.js').MdNode} MdNode */

/** Compact notation for assertions: `<p>a <strong>b</strong></p>`; text is escaped. @param {MdNode[]} nodes @returns {string} */
function show(nodes) {
  return nodes
    .map((n) => {
      if (typeof n === 'string') return n.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      const attrs = Object.entries(n.attrs ?? {}).map(([k, v]) => (k === 'href' || k === 'start' ? ` ${k}="${v}"` : '')).join('');
      return `<${n.tag}${attrs}>${show(n.children)}</${n.tag}>`;
    })
    .join('');
}

/** @param {string} source */
const md = (source) => show(parseMarkdown(source));

/** @param {MdNode[]} nodes @param {(n: import('../../../ui/markdown.js').MdElement) => void} visit */
function walk(nodes, visit) {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    visit(n);
    walk(n.children, visit);
  }
}

test('renders headings, paragraphs and emphasis', () => {
  assert.equal(md('# Title #\n\nOne **two** *three* ~~four~~\nfive'), '<h1>Title</h1><p>One <strong>two</strong> <em>three</em> <del>four</del>\nfive</p>');
  assert.equal(md('***both***'), '<p><strong><em>both</em></strong></p>');
  assert.equal(md('**a *b* c**'), '<p><strong>a <em>b</em> c</strong></p>');
  assert.equal(md('line  \nbreak'), '<p>line<br></br>break</p>');
  assert.equal(md('---'), '<hr></hr>');
});

test('leaves identifiers, arithmetic and unfinished markers alone', () => {
  assert.equal(md('snake_case_name and 2 * 3 * 4'), '<p>snake_case_name and 2 * 3 * 4</p>');
  assert.equal(md('**open'), '<p>**open</p>');
  assert.equal(md('a ** b *c'), '<p>a ** b *c</p>');
  assert.equal(md('**** x'), '<p>**** x</p>');
  assert.equal(md('#hashtag'), '<p>#hashtag</p>');
});

test('renders lists: nested, ordered, tasks, two-space nesting under numbers', () => {
  assert.equal(md('- a\n- b\n  - c'), '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>');
  assert.equal(md('1. a\n  - b\n2. c'), '<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>');
  assert.equal(md('3) x\n4) y'), '<ol start="3"><li>x</li><li>y</li></ol>');
  assert.equal(md('- [ ] todo\n- [x] done'), '<ul><li>\u2610 todo</li><li>\u2611 done</li></ul>');
  assert.equal(md('- a\n\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(md('text\n- item'), '<p>text</p><ul><li>item</li></ul>');
});

test('renders code without interpreting its content', () => {
  assert.equal(md('```js\n<b>**x**</b>\n```\nafter'), '<pre><code>&lt;b&gt;**x**&lt;/b&gt;</code></pre><p>after</p>');
  assert.equal(md('```\nnever closed'), '<pre><code>never closed</code></pre>');
  assert.equal(md('~~~\n```\n~~~'), '<pre><code>```</code></pre>');
  assert.equal(md('`a*b*` and ``x ` y``'), '<p><code>a*b*</code> and <code>x ` y</code></p>');
  assert.equal(md('    indented'), '<pre><code>indented</code></pre>');
});

test('renders the tables written by the build report', () => {
  assert.equal(
    md('| Check | Result |\n|---|:-:|\n| unit | **passed** |\n| a \\| b |'),
    '<table><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody><tr><td>unit</td><td><strong>passed</strong></td></tr>' +
      '<tr><td>a | b</td><td></td></tr></tbody></table>',
  );
});

test('renders quotes and Windows line endings', () => {
  assert.equal(md('> a\r\n> b\r\n\r\nc'), '<blockquote><p>a\nb</p></blockquote><p>c</p>');
});

test('links only to http and https, always in a new tab without an opener', () => {
  const nodes = parseMarkdown('[a](https://e.com/x "t") <https://b.com> https://c.com/d. (see http://f.com/g)');
  /** @type {string[]} */
  const hrefs = [];
  walk(nodes, (n) => {
    if (n.tag !== 'a') return;
    hrefs.push(n.attrs?.href ?? '');
    assert.equal(n.attrs?.target, '_blank');
    assert.equal(n.attrs?.rel, 'noopener noreferrer');
  });
  assert.deepEqual(hrefs, ['https://e.com/x', 'https://b.com/', 'https://c.com/d', 'http://f.com/g']);
  assert.equal(md('[wiki](https://e.com/a_(b))'), '<p><a href="https://e.com/a_(b)">wiki</a></p>');
  assert.equal(md('![logo](https://e.com/l.png)'), '<p><a href="https://e.com/l.png">logo</a></p>');
  assert.equal(md('[file](docs/x.md)'), '<p>file</p>');
});

test('refuses every other kind of link target', () => {
  const bad = [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<script>1</script>',
    'vbscript:x', '//evil.example', '/api/runs', 'file:///etc/passwd', 'https://user:pw@evil.example', 'https://bank.example@evil.example',
    'http://', 'https://a b', 'https://a\u0000b', 'blob:https://x', '', undefined, null, 4, {},
  ];
  for (const url of bad) assert.equal(safeHref(url), null, String(url));
  for (const url of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', '<javascript:alert(1)>', 'java\nscript:alert(1)']) {
    walk(parseMarkdown(`[x](${url}) ![y](${url}) <${url}>`), (n) => assert.notEqual(n.tag, 'a', url));
  }
});

test('raw HTML stays text, whatever it is hidden in', () => {
  const payloads = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg/onload=alert(1)>', '&lt;script&gt;alert(1)&lt;/script&gt;',
    '# <script>x</script>', '- <img src=x onerror=x>', '| <script> |\n|---|\n| <img onerror=x> |', '> <iframe src=javascript:1>',
    '[<img src=x onerror=1>](https://e.com)', '**<b onclick=x>**', '```"><script>\nx\n```', '[a](https://e.com/"onmouseover="x)',
    '<https://e.com/"><script>x</script>>', '`<script>`', '<!-- x --><script>', '<a href="javascript:x">y</a>',
  ];
  for (const payload of payloads) {
    walk(parseMarkdown(payload), (n) => {
      assert.ok(ALLOWED_TAGS.includes(n.tag), `${n.tag} from ${payload}`);
      for (const name of Object.keys(n.attrs ?? {})) assert.ok(['href', 'target', 'rel', 'start'].includes(name), `${name} from ${payload}`);
      if (n.tag === 'a') assert.match(n.attrs?.href ?? '', /^https?:\/\/[^\s"<>]*$/);
    });
  }
  assert.equal(md('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
});

test('never emits a tag outside the allowed list for random input', () => {
  const parts = ['*', '**', '_', '`', '```', '\n', '\n\n', '[', ']', '(', ')', '<', '>', 'https://a.b', 'javascript:', '|', '---', '- ', '1. ', '  ', '#', '\\', '&lt;', 'x', '!', '~~', '> '];
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let n = 0; n < 3000; n++) {
    const text = Array.from({ length: 1 + Math.floor(random() * 25) }, () => parts[Math.floor(random() * parts.length)]).join('');
    walk(parseMarkdown(text), (node) => {
      assert.ok(ALLOWED_TAGS.includes(node.tag));
      if (node.tag === 'a') assert.match(node.attrs?.href ?? '', /^https?:/);
    });
  }
});

test('tolerates missing and non-string input', () => {
  assert.deepEqual(parseMarkdown(undefined), []);
  assert.deepEqual(parseMarkdown(null), []);
  assert.equal(md(/** @type {any} */ (42)), '<p>42</p>');
});

test('hostile documents do not freeze the page', () => {
  const documents = {
    stars: '*a '.repeat(80_000), bold: '**a'.repeat(80_000), closers: 'a* '.repeat(80_000), brackets: '['.repeat(200_000),
    nested: '['.repeat(50_000) + ']('.repeat(50_000), ticks: '`a``b'.repeat(40_000), quotes: '>'.repeat(200_000),
    lists: Array.from({ length: 2000 }, (_, i) => `${' '.repeat(i % 200)}- x`).join('\n'), pipes: '|'.repeat(100_000) + '\n' + '|-'.repeat(50_000),
    urls: 'https://'.repeat(30_000), links: '[a](https://e.com/'.repeat(15_000), underscores: '_'.repeat(200_000), angle: '<https://a'.repeat(30_000),
    backticks: Array.from({ length: 600 }, (_, i) => '`'.repeat(i)).join(' '), rows: '| a '.repeat(3000) + '|\n' + '|-'.repeat(3000) + '|\n' + '| b `'.repeat(20_000),
    rules: '- '.repeat(100_000) + 'x', spaces: `${' '.repeat(150_000)}x`, hashes: `# ${'#'.repeat(150_000)} x`, blanks: '- a\n' + '\n'.repeat(150_000),
  };
  for (const [name, text] of Object.entries(documents)) {
    const started = performance.now();
    parseMarkdown(text);
    const ms = performance.now() - started;
    assert.ok(ms < 1500, `${name} took ${Math.round(ms)} ms`);
  }
});
