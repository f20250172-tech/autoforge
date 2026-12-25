// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, getAttribute, htmlToText } from '../../../src/research/html.js';

const text = (/** @type {string} */ html) => htmlToText(html).text;

test('a normal page becomes readable text', () => {
  const page = `<!DOCTYPE html><html><head><title> My &amp; page
    title </title><style>p { color: red }</style><script>var a = "<p>no</p>";</script></head>
    <body><!-- hidden <p>comment</p> --><nav><ul><li>Home</li></ul></nav>
    <h1>Main   heading</h1><p>First <b>bold</b>text
    continues.</p><p>Second<br>line</p>
    <h2>List</h2><ul><li>One</li><li><p>Two</p><ul><li>Nested</li></ul></li></ul>
    <table><tr><th>Name</th><th>Age</th></tr><tr><td><div>Ann</div></td><td>41</td></tr>
    <tr><td></td><td></td></tr></table>
    <pre><code>function a() {

    return 1 &lt; 2;
}
</code></pre>
    <p>After <code>npm test</code></p>
    <form><label>Mail</label><input></form><svg><title>icon</title><text>svg</text></svg>
    <iframe src="x">frame</iframe><noscript>enable js</noscript><footer>Imprint</footer></body></html>`;
  assert.deepEqual(htmlToText(page), {
    title: 'My & page title',
    text: [
      '# Main heading', '', 'First boldtext continues.', '', 'Second', 'line', '', '## List', '', '- One', '- Two',
      '  - Nested', '', 'Name | Age', 'Ann | 41', '', 'function a() {', '', '    return 1 < 2;', '}', '',
      'After npm test',
    ].join('\n'),
  });
});

test('links show absolute addresses that the text does not already show', () => {
  assert.equal(text('<a href="https://a.example/x?a=1&amp;b=2">Docs</a>.'), 'Docs (https://a.example/x?a=1&b=2).');
  assert.equal(text('<a href="https://a.example/">https://a.example</a>'), 'https://a.example');
  assert.equal(text('<a href="/rel">Rel</a> <a href="javascript:alert(1)">JS</a> <a name=x>N</a>'), 'Rel JS N');
  assert.equal(text('<a href="https://a.example"><img src=x></a>text'), 'text');
  assert.equal(
    text('<a href=https://a.example/p>One <a href=\'https://b.example\'>Two</a>!'),
    'One (https://a.example/p) Two (https://b.example)!',
  );
  assert.equal(
    text('<a href="https://a.example/p"><h3>Card</h3><p>Body</p></a>'),
    '### Card (https://a.example/p)\n\nBody',
  );
});

test('attributes are parsed, not searched for', () => {
  assert.equal(getAttribute(' data-x=" href=no " HREF = "yes&amp;" ', 'href'), 'yes&');
  assert.equal(getAttribute(' a b=1 c', 'c'), '');
  assert.equal(getAttribute(' = == x=\'1\'', 'x'), '1');
  assert.equal(getAttribute(' a', 'x'), undefined);
  assert.equal(getAttribute(' href=http://e.example/a/b', 'href'), 'http://e.example/a/b');
});

test('entities are decoded once', () => {
  assert.equal(decodeEntities('&lt;&#60;&#x3C;&#X3c; &eacute;&euro;&hellip; &amp;lt;'), '<<<< é€… &lt;');
  assert.equal(decodeEntities('&#128;&#8217;'), '€’');
  assert.equal(decodeEntities('&unknown; & &; &#; &constructor;'), '&unknown; & &; &#; &constructor;');
  assert.equal(decodeEntities('&#0; &#xD800; &#99999999999;'), '\ufffd \ufffd \ufffd');
  assert.equal(decodeEntities('AT&ampT &copy 2024 &alpha'), 'AT&ampT © 2024 &alpha');
  assert.equal(decodeEntities('?a=1&copy=2&amp;b', true), '?a=1&copy=2&b');
  assert.equal(decodeEntities('&nbsp;&yuml;&Agrave;&divide;'), '\u00a0ÿÀ÷');
  assert.equal(text('a&nbsp;&nbsp;b &lt;script&gt;x&lt;/script&gt;'), 'a b <script>x</script>');
});

test('broken HTML loses as little as possible', () => {
  assert.equal(text('1 < 2 and 3 <4 <b>bold'), '1 < 2 and 3 <4 bold');
  assert.equal(text('<nav>menu<p>Body text'), 'menu\n\nBody text');
  assert.equal(text('<nav>a<nav>b</nav>Body'), 'Body');
  assert.equal(text('</div></li></ul></pre></td><p>ok</p></a>'), 'ok');
  assert.equal(text('<p it\'s>stray</p><p title="a > b">quoted</p>'), 'stray\n\nquoted');
  assert.equal(text('<p>keep</p><p title="never closed>lost?</p><p>next</p>'), 'keep\n\nlost?\n\nnext');
  assert.equal(text('<pre>unclosed\n  x<p>after'), 'unclosed x\n\nafter');
  assert.equal(text('text <script>var x = 1;'), 'text');
  assert.equal(text('text <a href="cut'), 'text');
  assert.equal(text('a<!-->b<!--->c<!-- x --!>d<!-- open'), 'abcd');
  assert.equal(text('<svg class="i"/>icon text<svg></svg>'), 'icon text');
  assert.deepEqual(htmlToText('<title>Oops<h1>Head</h1><p>Body'), { title: 'Head', text: 'Oops\n\n# Head\n\nBody' });
  assert.deepEqual(htmlToText(''), { title: '', text: '' });
  assert.deepEqual(htmlToText(/** @type {any} */ (undefined)), { title: '', text: '' });
});

test('code split into one element per line keeps its lines', () => {
  assert.equal(text('<pre><div>a</div><div>  b</div></pre>'), 'a\n  b');
  assert.equal(text('<pre>\r\nx<br>y\r\n</pre>z'), 'x\ny\n\nz');
});

test('a page wrapped in one form is still read', () => {
  const body = '<p>Paragraph with content.</p>'.repeat(20);
  assert.ok(text(`<body><form id="aspnetForm">${body}</form></body>`).length > 200);
  assert.equal(text('<form>Search <input></form>'), '');
});

test('hostile input is processed in linear time', () => {
  const MB2 = 2 * 1024 * 1024;
  const fill = (/** @type {string} */ unit) => unit.repeat(Math.ceil(MB2 / unit.length));
  const nested = 200_000;
  /** @type {Record<string, string>} */
  const cases = {
    'less-than': fill('<'),
    'nested div': '<div>'.repeat(nested) + 'deep' + '</div>'.repeat(nested),
    'nested list': `${'<ul><li>x'.repeat(nested)}${'</li></ul>'.repeat(nested)}`,
    'unclosed names': fill('<a'),
    'unclosed quotes': fill('<a title=">'),
    'quotes hiding every >': fill('<a t=">" '),
    'mixed quotes': fill('<a t=\'"> <b t="\'>'),
    'unclosed titles': fill('<title>'),
    'comments': fill('<!--'),
    'declarations': fill('<!x'),
    'unclosed links': fill('<a href="http://x.example">y'),
    'links around blocks': fill('<a href=http://x.example><p>'),
    'open nav': fill('<nav>'),
    'nested nav': '<nav>'.repeat(nested) + '</nav>'.repeat(nested),
    'nested pre': '<pre>'.repeat(nested) + '</pre>'.repeat(nested),
    'ampersands': fill('&'),
    'entity names': fill('&aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    'spaces': `<p>${fill(' ')}x`,
    'blank lines in pre': `<pre>${fill(' \n')}x</pre>`,
    'attribute soup': `<a ${fill('= "\' ')}>x</a>`,
    'attribute spaces': `<a href${fill(' ')}>x</a>`,
    'cells': `<table><tr>${fill('<td>')}`,
    'closing tags': fill('</form'),
  };
  for (const [name, html] of Object.entries(cases)) {
    const started = performance.now();
    htmlToText(html);
    const ms = performance.now() - started;
    if (process.env.SHOW_TIMES) console.log(name, Math.round(ms));
    // The required cases have the tight limit; the others only have to exclude quadratic behaviour.
    assert.ok(ms < (name === 'less-than' || name === 'nested div' ? 1000 : 4000), `${name} took ${Math.round(ms)} ms`);
  }
  assert.equal(text(cases['less-than']).length, MB2);
  assert.equal(text(cases['nested div']), 'deep');
});
