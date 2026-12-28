import assert from 'node:assert/strict';
import test from 'node:test';
import { safeHeading, safeLink, safeText, shorten } from '../../../../src/research/deep/safe-text.js';
import { parseMarkdown } from '../../../../ui/markdown.js';

/** What the dashboard makes of it. @param {any[]} nodes @returns {{ tags: string[], text: string, links: string[] }} */
function look(nodes) {
  const seen = { tags: /** @type {string[]} */ ([]), text: '', links: /** @type {string[]} */ ([]) };
  const walk = (/** @type {any[]} */ some) => {
    for (const node of some) {
      if (typeof node === 'string') { seen.text += node; continue; }
      seen.tags.push(node.tag);
      if (node.attrs?.href) seen.links.push(node.attrs.href);
      walk(node.children);
    }
  };
  walk(nodes);
  return seen;
}
const show = (/** @type {string} */ markdown) => look(parseMarkdown(markdown));

const HOSTILE = [
  '# Heading', '## a', '> quoted', '- item', '+ item', '* item', '1. first', '12) twelfth', '---', '- - -', '***', '___', '===', '```js', '~~~',
  '| a | b |', '**bold** and *em* and __bold__ and _em_ and ~~gone~~', '[click](https://evil.example)', '![x](https://evil.example/p.png)',
  '[...](https://evil.example)', '<https://evil.example>', 'go to https://evil.example now', 'HTTP://EVIL.EXAMPLE', 'www.evil.example',
  '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '&lt;b&gt; &amp; &#39;', 'back\\slash \\[x\\](https://evil.example)', 'a stray ` tick',
  '[ ] todo', '[1]: https://evil.example', '``a`b``', '`a``b` [x](https://evil.example)', '\\`[x](https://evil.example)`',
];

test('text from a page is shown as it is and starts nothing', () => {
  for (const text of HOSTILE) {
    for (const [around, tags] of /** @type {Array<[(t: string) => string, string[]]>} */ ([
      [(t) => t, ['p']], [(t) => `- ${t}`, ['ul', 'li']], [(t) => `| a |\n|---|\n| ${t} |`, ['table', 'thead', 'tr', 'th', 'tbody', 'tr', 'td']],
    ])) {
      const seen = show(around(safeText(text)));
      assert.deepEqual(seen.tags.filter((tag) => tag !== 'code'), tags, `${text} → ${safeText(text)}`);
      assert.deepEqual(seen.links, []);
      const visible = (/** @type {string} */ t) => t.replace(/[`']/g, '').replace(/^a/, '');
      assert.equal(visible(seen.text), visible(tags[0] === 'table' ? `a${text}` : text), text);
    }
  }
});

test('code between back quotes stays code, and nothing in it counts', () => {
  assert.deepEqual(show(safeText('Set `highWaterMark` to `a*b*`')), { tags: ['p', 'code', 'code'], text: 'Set highWaterMark to a*b*', links: [] });
  assert.equal(show(safeText('either `a|b`')).text, "either 'a|b'");
});

test('no text changes the number of cells in its row', () => {
  for (const text of [...HOSTILE, '`', '``', '`a|b', '\\`', 'x|y|z', '\\|']) {
    for (const other of ['plain', 'with `code`', '`']) {
      const { tags } = show(`| a | b | c |\n|---|---|---|\n| ${safeText(text)} | ${safeText(other)} | end |`);
      const row = parseMarkdown(`| a | b | c |\n|---|---|---|\n| ${safeText(text)} | ${safeText(other)} | end |`)[0].children[1].children[0];
      assert.equal(tags.filter((tag) => tag === 'td').length, 3);
      assert.deepEqual(row.children[2].children, ['end'], `${text} and ${other}`);
    }
  }
});

test('ordinary text has no signs added, because it is also read in a terminal', () => {
  for (const text of ['The rate rose by 5 % (2019–2021), "not" 6.', 'snake_case_name', '3 < 4 and a & b', '-5 °C', '2024 was dry.', 'It says [...] here.', 'C# and F#']) {
    assert.equal(safeText(text), text);
  }
});

test('lines are joined, and signs that turn or hide text are taken out', () => {
  assert.equal(safeText(' a\n\n# b\t c '), 'a # b c');
  assert.equal(safeText('abc\u202egnp.exe\u2066x\u200b\u0007'), 'abcgnp.exex');
});

test('a link leads to a web address or is none', () => {
  assert.deepEqual(show(safeLink('A *title* [x]', 'https://a.example/x_(y)?q=a|b')), {
    tags: ['p', 'a'], text: 'A *title* [x]', links: ['https://a.example/x_%28y%29?q=a%7Cb'],
  });
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'https://bank.example@evil.example/', '/etc/passwd', '']) {
    assert.deepEqual(show(safeLink('title', url)), { tags: ['p'], text: 'title', links: [] }, url);
  }
  assert.deepEqual(show(safeLink('https://bank.example', 'https://a.example/')).links, ['https://a.example/']);
  assert.equal(show(safeLink('', 'https://www.a.example/b')).text, 'a.example');
  assert.deepEqual(show(`| a |\n|---|\n| ${safeLink('x|y', 'https://a.example/`|`')} |`).links, ['https://a.example/%60%7C%60']);
});

test('a heading stays one heading', () => {
  assert.deepEqual(show(safeHeading('What # is\n# it #')), { tags: ['h2'], text: 'What # is # it #', links: [] });
});

test('a long title is cut between words', () => {
  assert.equal(shorten('one two three', 9), 'one two…');
  assert.equal(shorten('one two', 9), 'one two');
  assert.equal(shorten('x'.repeat(20), 9), `${'x'.repeat(8)}…`);
});
