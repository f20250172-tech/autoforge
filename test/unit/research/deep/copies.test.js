import assert from 'node:assert/strict';
import test from 'node:test';
import { groupCopies, independentOrigins } from '../../../../src/research/deep/copies.js';

/** A repeatable text of made-up words. @param {number} count @param {number} seed @param {number} [vocabulary] */
function words(count, seed, vocabulary = 900) {
  const out = [];
  for (let i = 0, state = Math.imul(seed, 0x9e3779b1); i < count; i++) {
    state = (state + 0x6d2b79f5) | 0;
    const mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    out.push(`w${((mixed ^ (mixed >>> 13)) >>> 0) % vocabulary}`);
  }
  return out;
}
/** @param {number} count @param {number} seed */
const text = (count, seed) => words(count, seed).join(' ');
/** @param {string} id @param {string} body @param {string} [date] @param {string} [url] */
const doc = (id, body, date, url = `https://${id}.example/story`) => ({ id, url, text: body, ...(date ? { date } : {}) });

const STORY = text(600, 7);

test('a reprint with another menu and footer is a copy', () => {
  const groups = groupCopies([doc('a', `${text(80, 1)} ${STORY}`), doc('b', `${text(80, 2)} ${STORY}`), doc('c', text(600, 3))]);
  assert.equal(groups.a, groups.b);
  assert.equal(groups.c, 'c');
});

test('an extract is a copy of the whole text, although the two are not alike', () => {
  const extract = words(600, 7).slice(100, 220).join(' ');
  assert.deepEqual(groupCopies([doc('short', extract), doc('whole', STORY)]), { short: 'whole', whole: 'whole' });
});

test('a few words in common make no copy: a short text needs 40 words to be an extract', () => {
  const few = words(600, 7).slice(0, 30).join(' ');
  assert.deepEqual(groupCopies([doc('few', few), doc('whole', STORY)]), { few: 'few', whole: 'whole' });
});

test('texts about the same thing, in part with the same words, stay apart', () => {
  const half = `${words(600, 7).slice(0, 300).join(' ')} ${text(300, 5)}`;
  assert.deepEqual(groupCopies([doc('a', STORY), doc('b', half)]), { a: 'a', b: 'b' });
});

test('empty and very short texts are nobody\'s copies', () => {
  assert.deepEqual(groupCopies([doc('a', ''), doc('b', ''), doc('c', 'Not found')]), { a: 'a', b: 'b', c: 'c' });
  assert.deepEqual(groupCopies([]), {});
});

test('the same address in another spelling is one document, also when the text differs', () => {
  const same = [
    'https://www.example.org/a/', 'http://example.org/a', 'https://EXAMPLE.org/a#part', 'https://example.org/a?utm_source=x&fbclid=1',
  ];
  const groups = groupCopies(same.map((url, i) => doc(`d${i}`, text(50, i + 1), undefined, url)));
  assert.equal(new Set(Object.values(groups)).size, 1);
});

test('documents without an address are told apart by their text', () => {
  assert.deepEqual(groupCopies([doc('a', text(50, 1), undefined, ''), doc('b', text(50, 2), undefined, '')]), { a: 'a', b: 'b' });
});

test('another query or path is another document', () => {
  const urls = ['https://example.org/a?id=1', 'https://example.org/a?id=2', 'https://example.org/A', 'https://example.org/a/b'];
  const groups = groupCopies(urls.map((url, i) => doc(`d${i}`, text(50, i + 1), undefined, url)));
  assert.equal(new Set(Object.values(groups)).size, 4);
});

test('the same DOI is one work, wherever it is read', () => {
  const urls = [
    'https://doi.org/10.1234/ABC.5', 'https://publisher.example/doi/full/10.1234/abc.5', 'https://doi.org/10.1234/abc.56',
    'https://arxiv.org/abs/2401.00001v2', 'https://arxiv.org/pdf/2401.00001', 'https://doi.org/10.48550/arXiv.2401.00001',
    'https://www.biorxiv.org/content/10.1101/2024.01.01.573000v1.full', 'https://doi.org/10.1101/2024.01.01.573000',
  ];
  const groups = groupCopies(urls.map((url, i) => doc(`d${i}`, text(50, i + 1), undefined, url)));
  assert.equal(groups.d0, groups.d1);
  assert.notEqual(groups.d0, groups.d2);
  assert.deepEqual(new Set([groups.d3, groups.d4, groups.d5]).size, 1);
  assert.equal(groups.d6, groups.d7);
});

test('of texts of about the same length the oldest stands for the group', () => {
  const groups = groupCopies([doc('new', `${STORY} ${text(40, 1)}`, '2024-05-02'), doc('old', STORY, '2024-05-01'), doc('undated', STORY)]);
  assert.deepEqual(groups, { new: 'old', old: 'old', undated: 'old' });
});

test('an old extract does not stand for the whole text', () => {
  const extract = words(600, 7).slice(0, 120).join(' ');
  assert.deepEqual(groupCopies([doc('extract', extract, '2020-01-01'), doc('whole', STORY, '2024-01-01')]), {
    extract: 'whole', whole: 'whole',
  });
});

test('two texts are not joined because one page has them both', () => {
  const [a, b] = [text(300, 11), text(300, 12)];
  const groups = groupCopies([doc('a', a), doc('b', b), doc('both', `${a} ${b}`)]);
  // Nothing is lost: the page that is read has both.
  assert.deepEqual(groups, { a: 'both', b: 'both', both: 'both' });
  const without = groupCopies([doc('a', a), doc('b', b), doc('almost', `${a} ${b.slice(0, 900)} ${text(400, 13)}`)]);
  assert.notEqual(without.a, without.b);
});

test('60 documents of 200,000 characters take a few seconds at most', () => {
  const documents = Array.from({ length: 60 }, (_, i) => doc(`d${i}`, words(50_000, i + 1, 20_000).join(' ').slice(0, 200_000)));
  documents.push(doc('copy', documents[5].text.slice(1000)));
  const started = performance.now();
  const groups = groupCopies(documents);
  assert.ok(performance.now() - started < 10_000);
  assert.equal(new Set(Object.values(groups)).size, 60);
  assert.equal(groups.copy, 'd5');
});

/** @param {Partial<import('../../../../src/research/deep/shapes.js').Page>} page */
const page = (page) => /** @type {any} */ ({ class: 'press', origin: page.id ?? page.url, ...page });

test('independent are texts of different origin from different publishers', () => {
  const [a, b, c] = ['https://www.daily.example/1', 'https://news.daily.example/2', 'https://other.example/3'].map((url) => page({ url }));
  assert.equal(independentOrigins([]), 0);
  assert.equal(independentOrigins([a, a]), 1);
  assert.equal(independentOrigins([a, b]), 1, 'one newspaper');
  assert.equal(independentOrigins([a, c]), 2);
  assert.equal(independentOrigins([{ ...a, origin: 'P1' }, { ...c, origin: 'P1' }]), 1, 'copies');
  assert.equal(independentOrigins([{ ...a, origin: 'P1' }, { ...c, origin: 'P1' }, b]), 1, 'connected in two ways');
});

test('two studies in one journal are two, two pages of one project are one', () => {
  const study = (/** @type {string} */ url) => page({ url, class: 'study' });
  assert.equal(independentOrigins([study('https://doi.org/10.1/a'), study('https://doi.org/10.1/b')]), 2);
  const post = (/** @type {string} */ url) => page({ url, class: 'community' });
  assert.equal(independentOrigins([post('https://forum.example/t/1'), post('https://forum.example/t/2')]), 2);
  const repo = (/** @type {string} */ url) => page({ url, class: 'maker' });
  assert.equal(independentOrigins([repo('https://github.com/ab/one'), repo('https://raw.githubusercontent.com/ab/one/main/README.md')]), 1);
  assert.equal(independentOrigins([repo('https://github.com/ab/one'), repo('https://github.com/cd/two')]), 2);
  assert.equal(independentOrigins([page({ url: 'https://a.co.uk/1' }), page({ url: 'https://b.co.uk/1' })]), 2);
  assert.equal(independentOrigins([page({ url: 'no address' }), page({ url: 'https://b.co.uk/1' })]), 2);
});

test('a stored copy is the work of the site that it was taken from, not of the archive', () => {
  const stored = (url) => `https://web.archive.org/web/20240102030405/${url}`;
  const page = (url, origin) => ({ url, origin, class: /** @type {const} */ ('unknown') });
  assert.equal(independentOrigins([
    page(stored('https://harbour.example/tides'), 'a'), page(stored('http://lighthouse.example/lamps'), 'b'),
  ]), 2);
  assert.equal(independentOrigins([
    page(stored('https://harbour.example/tides'), 'a'), page('https://www.harbour.example/boats', 'b'),
  ]), 1);
  const groups = groupCopies([
    { id: 'live', url: 'https://harbour.example/tides', text: 'New words.' },
    { id: 'old', url: stored('https://harbour.example/tides'), text: 'Quite another text.' },
  ]);
  assert.equal(groups.live, groups.old);
});

test('the entry of a package and the repository that it names are one source', () => {
  const page = (/** @type {string} */ url, /** @type {object} */ more = {}) => /** @type {any} */ ({ url, origin: url, class: 'maker', ...more });
  const entry = page('https://www.npmjs.com/package/mossy', { class: 'data', home: 'anna/mossy' });
  const code = page('https://github.com/Anna/mossy');
  assert.equal(independentOrigins([entry, code]), 1);
  assert.equal(independentOrigins([entry, page('https://codeberg.org/anna/mossy')]), 1);
  assert.equal(independentOrigins([entry, page('https://github.com/bert/ferny')]), 2, 'another project');
  assert.equal(independentOrigins([entry, page('https://github.com/anna/mossy/issues/7', { class: 'community' })]), 2,
    'whoever reports a problem there is somebody else');
});
