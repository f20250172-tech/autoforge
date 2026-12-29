import assert from 'node:assert/strict';
import test from 'node:test';
import { productIn, classOf } from '../../../../src/research/deep/source-class.js';

/** @type {Array<[import('../../../../src/research/deep/shapes.js').SourceClass, string[]]>} */
const BY_ADDRESS = [
  ['authority', [
    'https://www.cdc.gov/flu', 'https://www.gov.uk/tax', 'https://health.gov.au/x', 'https://www.service-public.gouv.fr/a',
    'https://www.who.int/news', 'https://eur-lex.europa.eu/eli/reg/2016/679', 'https://www.rfc-editor.org/rfc/rfc9110',
    'https://www.w3.org/TR/wai-aria/',
  ]],
  ['study', [
    'https://doi.org/10.1000/xyz', 'https://arxiv.org/abs/2401.00001', 'https://www.medrxiv.org/content/10.1101/1v1',
    'https://pubmed.ncbi.nlm.nih.gov/123/', 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1/', 'https://europepmc.org/article/MED/1',
    'https://journal.example/doi/full/10.1000/xyz',
  ]],
  ['data', [
    'https://www.npmjs.com/package/lodash', 'https://registry.npmjs.org/lodash', 'https://pypi.org/project/numpy/',
    'https://data.worldbank.org/indicator/SP.DYN.TFRT.IN', 'https://ourworldindata.org/grapher/x', 'https://clinicaltrials.gov/study/NCT1',
  ]],
  ['reference', ['https://en.wikipedia.org/wiki/Bee', 'https://www.britannica.com/animal/bee', 'https://developer.mozilla.org/en-US/docs/Web']],
  ['community', [
    'https://news.ycombinator.com/item?id=1', 'https://stackoverflow.com/questions/1', 'https://unix.stackexchange.com/q/1',
    'https://www.reddit.com/r/node/', 'https://forum.example.org/t/1', 'https://community.example.com/x',
    'https://github.com/nodejs/node/issues/1', 'https://github.com/a/b/discussions/7',
  ]],
  ['maker', [
    'https://github.com/nodejs/node', 'https://github.com/a/b/blob/main/README.md', 'https://github.com/a/b/releases/tag/v1',
    'https://raw.githubusercontent.com/nodejs/node/main/doc/api/stream.md', 'https://requests.readthedocs.io/en/latest/',
    'https://docs.python.org/3/library/sqlite3.html', 'https://nodejs.org/docs/latest/api/stream.html',
  ]],
  ['press', ['https://www.reuters.com/world/', 'https://www.bbc.co.uk/news/1', 'https://www.tagesschau.de/inland/']],
  ['shop', ['https://www.amazon.de/dp/B0', 'https://shop.example.com/pump', 'https://example.com/product/pump-3']],
  ['unknown', [
    'https://someone.example/blog/bees', 'https://notwikipedia.org.example/wiki/Bee', 'https://mygov.example/', 'https://evil-reuters.com/',
    'https://example.com/products-we-tested', 'https://example.com/?u=https://doi.org/10.1000/xyz', 'not an address', '',
  ]],
];

for (const [expected, urls] of BY_ADDRESS) {
  test(`by its address: ${expected}`, () => {
    for (const url of urls) assert.equal(classOf({ url }), expected, url);
  });
}

test('by its kind, when the address says nothing', () => {
  const url = 'https://site.example/1';
  const expected = { paper: 'study', preprint: 'study', review: 'study', data: 'data', package: 'data', law: 'authority',
    encyclopaedia: 'reference', book: 'reference', repository: 'maker', comment: 'community', question: 'community',
    article: 'unknown', page: 'unknown', '': 'unknown', constructor: 'unknown' };
  for (const [kind, want] of Object.entries(expected)) assert.equal(classOf({ url, kind }), want, kind);
});

test('a comment stays a comment, also at an office', () => {
  assert.equal(classOf({ url: 'https://www.regulations.gov/comment/1', kind: 'comment' }), 'community');
});

test('a site with the name of what the question is about writes about itself', () => {
  assert.equal(classOf({ url: 'https://www.sqlite.org/wal.html', question: 'Does WAL mode of SQLite work on a network share?' }), 'maker');
  assert.equal(classOf({ url: 'https://nodejs.org/en/blog/release', question: 'What is new in Node.js 24?' }), 'maker');
  assert.equal(classOf({ url: 'https://www.sqlite.org/wal.html', question: 'Which database is the fastest?' }), 'unknown');
  assert.equal(classOf({ url: 'https://insurance.example/', question: 'Which insurance is the best?' }), 'unknown', 'no name');
  assert.equal(classOf({ url: 'https://en.wikipedia.org/wiki/Wikipedia', question: 'Who runs Wikipedia?' }), 'reference', 'first the clear rules');
});

test('the name in an address makes a maker only where the question is about a product', () => {
  const about = (/** @type {string} */ question, /** @type {string[]} */ fields, more = {}) =>
    productIn(/** @type {any} */ ({ question, parts: [{ fields }], ...more }));
  assert.equal(classOf({ url: 'https://quarkbase.example/', question: about('Is Quarkbase free?', ['software']) }), 'maker');
  assert.equal(classOf({ url: 'https://ibuprofen.example/dose', question: about('How much Ibuprofen a day?', ['medicine']) }), 'unknown');
  assert.equal(classOf({ url: 'https://www.paris.example/', question: about('What is open in Paris?', ['general']) }), 'unknown');
  assert.equal(classOf({ url: 'https://quarkphone.example/', question: about('Is the Quarkphone waterproof?', ['general'], { isAboutProduct: true }) }), 'maker');
  assert.equal(classOf({ url: 'https://quarkphone.example/shop', question: 'Is the Quarkphone waterproof?' }), 'shop');
});
