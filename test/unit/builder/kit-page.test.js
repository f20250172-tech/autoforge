// @ts-check
/** The parts of the shared base for tools that read the dates of a web page. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dayInAddress, dayOf, onlyDay } from '../../../roadmaps/deep-research/base/lib/day.js';
import { dayInData, isThisPage, readPage } from '../../../roadmaps/deep-research/base/lib/page.js';
import { checkedResult } from '../../../roadmaps/deep-research/base/lib/result.js';

const NOW = Date.parse('2024-06-10T12:00:00Z');
const ld = (/** @type {string} */ json) => `<script type="application/ld+json">${json}</script>`;

test('dayOf: the day as the page writes it, in the forms that occur', () => {
  for (const [text, day] of [
    ['2024-05-17', '2024-05-17'], ['2024-05-17T23:30:00-07:00', '2024-05-17'],
    ['2024-05-17T00:20:00+09:00', '2024-05-17'],
    [' 2024/5/7 20:59:53', '2024-05-07'], ['2020-08-25|00h23', '2020-08-25'], ['20200414T00:38:07Z', '2020-04-14'],
    ['20201123', '2020-11-23'], ['20201123050235', '2020-11-23'], ['Updated: 2024-05-17', '2024-05-17'],
    ['Fri, 17 May 2024 08:30:00 GMT', '2024-05-17'], ['17-May-2024', '2024-05-17'], ['3rd Sept. 2019', '2019-09-03'],
    ['Mon Jan 20 09:49:32 UTC 2020', '2020-01-20'], ['Thu Nov 09 2023 07:08:17 GMT+0000 (UTC)', '2023-11-09'],
    ['May 17, 2024', '2024-05-17'], ['Thursday, August 6, 2020 9:09:24 AM', '2020-08-06'],
    ['Di., 25.01.2022 - 14:45', '2022-01-25'], ['17/05/2024', '2024-05-17'], ['05/17/2024', '2024-05-17'],
    ['04/04/2021', '2021-04-04'], ['2024-05', '2024-05'], ['2017/1', '2017-01'], ['1999', '1999'],
  ]) assert.equal(dayOf(text, NOW), day, text);
});

test('dayOf: "" for what is no day, can be read in two ways, lies in the future or before the web', () => {
  for (const text of [
    '', 'soon', '03/04/2021', '3-4-2021', '2024-02-31', '2024-13-01', '2024-00-10', '1970-01-01T00:00:00Z', '1989',
    '0001-01-01T00:00:00Z', '2024-06-12', '2025', '2024-07', '1589455043', '1589455043000', '12 Foo 2020',
    'mardi 12 mai', '2020041', undefined, null, 20240517, {}, ['2024-05-17'],
  ]) assert.equal(dayOf(text, NOW), '', String(text));
  assert.equal(dayOf('2024-06-11', NOW), '2024-06-11', 'the day has begun in the east');
});

test('dayOf: the moment at which the page was put together for us is no day of the page', () => {
  for (const text of ['2024-06-10T11:59:30Z', '2024-06-10T13:59:30+02:00', '2024-06-10T12:00:20.123Z']) {
    assert.equal(dayOf(text, NOW), '', text);
  }
  for (const text of ['2024-06-10T11:50:00Z', '2024-06-10', '2024-06-10T12:00:00']) {
    assert.equal(dayOf(text, NOW), '2024-06-10', text);
  }
});

test('dayInAddress: only what is a day there', () => {
  for (const [path, day] of [
    ['/2024/05/17/tides', '2024-05-17'], ['/2024/5/7', '2024-05-07'], ['/a/2024-05-17-tides.html', '2024-05-17'],
    ['/a/tides-2024_05_17/', '2024-05-17'], ['/news/20240517/tides', '2024-05-17'],
    ['/uk/2024/may/17/tides', '2024-05-17'],
    ['/2024/05/tides', '2024-05'], ['/2023/10/3-questions-about-tides', '2023-10'], ['/2024/05/', ''],
    ['/2024/tides', ''], ['/a/12345678', ''], ['/a/2024051712345', ''], ['/2030/01/01/tides', ''], ['/', ''],
    ['/a?day=2024-05-17', ''], ['/2024/13/40/tides', ''], ['/chapter/1984/12/11/x', ''],
  ]) assert.equal(dayInAddress(`https://a.example${path}`, NOW), day, path);
  for (const url of ['', 'no address', undefined]) assert.equal(dayInAddress(url, NOW), '');
});

test('onlyDay: the day that all name who name one', () => {
  for (const [values, day] of /** @type {[unknown[], string][]} */ ([
    [['2024-05-17T08:00:00Z', undefined, 'soon', 'May 17, 2024'], '2024-05-17'], [['2024-05-17', '2024-05-16'], ''],
    [['2024-05-17', '2024-05'], ''], [['2030-01-01', '2024-05'], '2024-05'], [[undefined, ''], ''], [[], ''],
  ])) assert.equal(onlyDay(values, NOW), day, JSON.stringify(values));
});

test('readPage: the data of all blocks, also broken ones that search engines read', () => {
  const { data } = readPage([
    ld('{"@type":"A"}'), ld('[{"@type":"B"},[{"@type":"C"}]]'),
    ld('{"@context":"x","@graph":[{"@type":"D","image":{"@type":"no"}},{"@graph":[{"@type":"E"}]}]}'),
    ld('{"@type":"F","text":"two\nlines",}'), ld('{ broken'), ld(''), ld('"text"'), ld('null'), ld('7'),
    '<!-- ', ld('{"@type":"no"}'), ' -->', '<script>{"@type":"no"}</script>',
    "<SCRIPT data-x='>' TYPE='application/ld+json; charset=utf-8'>{\"@type\":\"G\"}</SCRIPT>",
    '<script type="application/ld+json">{"@type":"cut o',
  ].join('\n'));
  assert.deepEqual(data.map((thing) => thing['@type']).filter(Boolean), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
});

test('readPage: meta tags by every kind of name', () => {
  const { meta } = readPage('<META NAME=DC.Date CONTENT=2006-12-16><meta content=\'a "b" > c\' property="Og:X"/>'
    + '<meta name="date" content="1"><meta name="date" content="2"><meta http-equiv="Last-Modified" content="x&#43;y">'
    + '<meta name="empty"><meta charset="utf-8"><title><meta name="no" content="1"></title>'
    // The works in a list of references have days too.
    + '<meta itemprop="datePublished" content="2003"><meta itemprop="datePublished" content="2014">'
    + '<meta itemprop="dateModified" content="2015"><meta itemprop="dateModified" content="2015">');
  assert.deepEqual({ ...meta }, {
    'dc.date': '2006-12-16', 'og:x': 'a "b" > c', date: '1', 'last-modified': 'x+y', empty: '',
    datepublished: '', datemodified: '2015',
  });
});

test('readPage: the times of the page, without those of comments and of other articles', () => {
  const time = (/** @type {string} */ value, rest = '') => `<time datetime="${value}"${rest}>x</time>`;
  const { times } = readPage([
    '<div class="content has-sidebar no-comments">',
    time('1', ' itemprop="datePublished"'), time('2', ' class="updated"'),
    time('3', ' class="entry-date"'), time('4', ' class="entry-date updated"'), time('5', ' pubdate'), time('6'),
    '<time>May <b>17</b>, 2024</time>',
    '<div id="comments"><div>', time('no'), '</div>', time('no'), '</div>', time('7'),
    '<aside>', time('no'), '</aside><ul class="related-posts"><li>', time('no'), '</li></ul>',
    '<li class="wp-block-latest-posts__item">', time('no'), '</li>', time('no', ' class="comment-time"'),
    time('8', ' class="dt-updated"'), '</div><footer>', time('9'), '</footer>',
  ].join(''));
  assert.deepEqual(times.map(({ value, means }) => `${value} ${means}`.trim()), [
    '1 published', '2 changed', '3 published', '4 changed', '5 published', '6', 'May 17, 2024', '7', '8 changed', '9',
  ]);
});

test('readPage: what is no page gives nothing', () => {
  for (const html of ['', '<', '<a', '<meta name="date', '< meta name="date" content="1">', undefined, null, 5]) {
    const { data, meta, times } = readPage(html);
    assert.deepEqual([data, { ...meta }, times], [[], {}, []], String(html));
  }
});

test('isThisPage: every way in which a thing names its page', () => {
  const url = 'https://www.a.example/News/tides/?from=x#top';
  for (const thing of [
    { url: 'http://a.example/news/tides' }, { '@id': 'https://a.example/news/tides/#article' }, { '@id': '#article' },
    { mainEntityOfPage: 'https://a.example/news/tides' }, { mainEntityOfPage: { '@id': '/news/tides' } },
    { mainEntityOfPage: [{ url: 'https://a.example/news/tides' }] },
  ]) assert.equal(isThisPage(thing, url), true, JSON.stringify(thing));
  for (const thing of [
    {}, { url: 'https://a.example/news/' }, { url: '' }, { url: null, mainEntityOfPage: true },
    { url: 'https://b.example/news/tides' },
    { mainEntityOfPage: { '@type': 'WebPage' } }, { url: ['https://a.example/news/tides'] },
  ]) assert.equal(isThisPage(thing, url), false, JSON.stringify(thing));
});

test('isThisPage: a page that an archive has stored is the page it was', () => {
  const stored = 'https://web.archive.org/web/20240517083000id_/https://www.a.example/news/tides';
  assert.equal(isThisPage({ url: 'https://a.example/news/tides/' }, stored), true);
  assert.equal(isThisPage({ '@id': '/news/tides#article' }, stored), true);
  assert.equal(isThisPage({ url: stored.replace('id_', '') }, 'https://a.example/news/tides'), true);
  assert.equal(isThisPage({ url: 'https://a.example/news/moon' }, stored), false);
});

test('dayInData: the day of the page, and not that of a picture, a comment or another article', () => {
  const url = 'https://a.example/tides';
  const day = '2020-03-01';
  const other = '2019-01-01';
  for (const [data, expected] of /** @type {[Record<string, any>[], string][]} */ ([
    ...['Article', 'NewsArticle', 'https://schema.org/BlogPosting', ['Thing', 'WebPage'], 'HowTo ']
      .map((type) => [[{ '@type': type, datePublished: day }], day]),
    ...['ImageObject', 'Comment', 'ArticleList', undefined, null, 7, []]
      .map((type) => [[{ '@type': type, datePublished: day }], '']),
    // A thing without a day says nothing against the others.
    [[{ '@type': 'WebPage' }, { '@type': 'Article', datePublished: `${day}T09:00:00Z` }], day],
    [[{ '@type': 'WebPage', datePublished: day }, { '@type': 'Article', datePublished: day }], day],
    [[{ '@type': 'Article', datePublished: other }, { '@type': 'Article', datePublished: day, url }], day],
    [[{ '@type': 'Article', datePublished: other }, { '@type': 'Article', datePublished: day }], ''],
    [[{ '@type': 'Article', datePublished: other, url }, { '@type': 'Article', datePublished: day, url }], ''],
    [[{ '@type': 'ImageObject', datePublished: other, url }, { '@type': 'Article', datePublished: day }], day],
    [[], ''],
  ])) assert.equal(dayInData(data, 'datePublished', url), expected, JSON.stringify(data));
  assert.equal(dayInData([{ '@type': 'Article', datePublished: other, dateModified: day }], 'dateModified', url), day);
});

test('a page of 2 MB that was made to be slow takes about as long as any other', { timeout: 60_000 }, () => {
  const SIZE = 2_000_000;
  const full = (/** @type {string} */ text) => text.repeat(Math.ceil(SIZE / text.length));
  for (const html of [
    full('<'), full('<a '), `<a ${full('b ')}`, `<a ${full('b="')}`, `<a b${full(' ')}`, `<a ${full('b =    ')}`,
    full('<!--'), full('<script>'), full('<title></titl'), full('<script type="application/ld+json">'),
    full(ld('{')), full('<time>'),
    ld(full('[')), ld(`${'['.repeat(SIZE / 2)}${']'.repeat(SIZE / 2)}`), ld(`[,${full(' ')}x`),
    ld(`[${full(', ')}`),
    ld(`${'{"@graph":['.repeat(SIZE / 14)}${']}'.repeat(SIZE / 14)}`), full('<div class="related">'),
    `<div class="${full('has-')}">`, `<time datetime="${full('1')}">`, `<a b="${full('&a')}">`,
    full('<meta name=a content=1>'),
    ld(`[${full('{"@type":"Article","datePublished":"2020-01-01","url":"/a"},')}{"@type":"Page"}]`),
  ]) {
    const start = performance.now();
    const { data, times, meta } = readPage(html);
    dayInData(data, 'datePublished', 'https://a.example/tides');
    for (const value of [...times.map((time) => time.value), ...Object.values(meta), html]) dayOf(value);
    // Each takes less than a second. What reads a place again and again takes minutes.
    assert.ok(performance.now() - start < 10_000, `${html.slice(0, 40)} took too long`);
  }
});

test('the result of a tool that finds the day of a page', () => {
  const role = 'research.date';
  const checked = (/** @type {unknown} */ result) => checkedResult(role, result, {});
  assert.deepEqual(checked({ date: '2024-05-17', from: ' its address ' }), { date: '2024-05-17', from: 'its address' });
  assert.deepEqual(checked({ date: '2024' }), { date: '2024' });
  for (const none of [{ date: null }, { date: '' }, {}, { date: null, from: 'nowhere' }]) {
    assert.deepEqual(checked(none), { date: null });
  }
  for (const wrong of [
    null, undefined, '2024-05-17', { date: '17.05.2024' }, { date: '2024-05-17', day: 1 }, { date: '2024', from: 7 },
  ]) assert.throws(() => checked(wrong), TypeError, JSON.stringify(wrong));
});
