// @ts-check
/** The shared base of the research tools: what a model relies on when it writes the rest. */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { findDoi } from '../../../roadmaps/deep-research/base/lib/doi.js';
import { textOf } from '../../../roadmaps/deep-research/base/lib/html.js';
import { RateLimited, SourceError, getJson, getText, listIn, postJson } from '../../../roadmaps/deep-research/base/lib/http.js';
import { kindOfWork } from '../../../roadmaps/deep-research/base/lib/kind.js';
import { checkedResult } from '../../../roadmaps/deep-research/base/lib/result.js';
import { all, parseXml, textIn } from '../../../roadmaps/deep-research/base/lib/xml.js';
import { ROLES, formProblems } from '../../../src/capabilities/roles.js';

/** @param {import('node:test').TestContext} t @param {http.RequestListener} answer */
async function serve(t, answer) {
  const server = http.createServer(answer);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  t.after(() => server.close());
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/`;
}

test('a server that fails twice is asked three times, and learns nothing about who asks', async (t) => {
  /** @type {string[]} */
  const agents = [];
  const url = await serve(t, (req, res) => {
    agents.push(String(req.headers['user-agent']));
    res.statusCode = agents.length < 3 ? 503 : 200;
    res.end('{"ok":true}');
  });
  assert.deepEqual(await getJson(url), { ok: true });
  assert.deepEqual(agents, Array(3).fill('research-tool/1.0'));
});

test('a server that fails every time is an error with its status', async (t) => {
  let asked = 0;
  const url = await serve(t, (_req, res) => { asked++; res.statusCode = 500; res.end('broken'); });
  await assert.rejects(getText(url), (err) => err instanceof SourceError && !(err instanceof RateLimited) && err.status === 500);
  assert.equal(asked, 3);
});

test('a source that asks for a pause gets one, whatever it calls that', async (t) => {
  for (const [status, headers, body, ms] of /** @type {[number, Record<string, string>, string, number][]} */ ([
    [429, { 'retry-after': '7' }, '', 7_000],
    [429, {}, 'slow down', 60_000],
    [403, { 'x-ratelimit-remaining': '0' }, '{}', 60_000],
    [503, { 'retry-after': '3' }, '', 3_000],
    [200, {}, 'Rate exceeded.', 60_000], // arXiv
    [502, {}, '{"error_id":502,"error_name":"throttle_violation"}', 60_000], // Stack Exchange
    [200, {}, '{"error":{"code":"ratelimited","info":"wait"}}', 60_000], // Wikipedia
  ])) {
    let asked = 0;
    const url = await serve(t, (_req, res) => { asked++; res.writeHead(status, headers); res.end(body); });
    await assert.rejects(getJson(url), (/** @type {any} */ err) => err.name === 'RateLimited' && err.retryAfterMs === ms, `${status} ${body}`);
    assert.equal(asked, 1, 'nobody asks again');
  }
});

test('no JSON, a refusal, too much and nobody there are errors of the source', async (t) => {
  const url = await serve(t, (req, res) => {
    if (req.url === '/page') return res.end('<html></html>');
    if (req.url === '/null') return res.end('null');
    if (req.url === '/refused') return res.writeHead(400).end(`{"message":"${'x'.repeat(5_000)}"}`);
    return res.end('x'.repeat(121_000_000));
  });
  await assert.rejects(getJson(`${url}page`), /SourceError: the source did not answer with JSON/);
  await assert.rejects(getJson(`${url}null`), /SourceError: the source answered without any data/, 'answer.error must be safe to read');
  await assert.rejects(getJson(`${url}refused`), (/** @type {any} */ err) => err.name === 'SourceError' && err.status === 400 && err.message.length < 300);
  await assert.rejects(getText(`${url}large`), /larger than 120 MB/);
  await assert.rejects(getText('http://127.0.0.1:9/'), /could not be reached/);
});

test('a source that cannot be reached gives a reason that a person can read', async (t) => {
  /** @type {any} */
  let cause = {};
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed', { cause }); });
  const said = async (/** @type {unknown} */ next) => {
    cause = next;
    return getText('https://example.org/').then(() => '', (/** @type {Error} */ { message }) => message);
  };
  assert.match(await said({ code: 'ENOTFOUND', message: 'getaddrinfo' }), /could not be reached: ENOTFOUND$/);
  assert.match(await said({ code: 0, message: 'Request was cancelled.' }), /could not be reached: Request was cancelled\.$/);
  assert.match(await said(undefined), /could not be reached: fetch failed$/);
});

test('postJson sends JSON', async (t) => {
  const url = await serve(t, async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    res.end(JSON.stringify({ method: req.method, type: req.headers['content-type'], body: JSON.parse(body) }));
  });
  assert.deepEqual(await postJson(url, { a: 'ü' }), { method: 'POST', type: 'application/json', body: { a: 'ü' } });
});

test('listIn: an empty list is "nothing found", and no list is an error with the words of the source', () => {
  assert.deepEqual(listIn({ query: { search: [] } }, 'query.search'), []);
  assert.deepEqual(listIn([1], ''), [1]);
  for (const [answer, said] of /** @type {[unknown, RegExp][]} */ ([
    [{ error: { code: 'x', info: 'the index is away' } }, /without the list query\.search: the index is away$/],
    [{ error: 'in short', message: 'a sentence' }, /: in short$/],
    [{ message: 'a sentence' }, /: a sentence$/],
    [{ query: { search: null } }, /without the list query\.search$/],
    [{ query: { search: { 0: 'x' } } }, /without the list/],
    [null, /without the list/], ['text', /without the list/],
  ])) assert.throws(() => listIn(answer, 'query.search'), (/** @type {any} */ err) => err.name === 'SourceError' && said.test(err.message), JSON.stringify(answer));
  assert.throws(() => listIn({}, ''), /without the list that was asked for$/);
});

test('kindOfWork: only kinds that the research bot knows, and nothing for a type without one', () => {
  for (const [type, kind] of [
    ['article', 'paper'], ['journal-article', 'paper'], ['dissertation', 'paper'], ['Systematic Review', 'review'], ['review_article', 'review'],
    ['peer-review', 'comment'], ['letter', 'article'], ['retraction', 'article'], ['posted-content', 'preprint'], ['book-chapter', 'book'],
    ['dataset', 'data'], ['reference-entry', 'encyclopaedia'], ['paratext', ''], ['constructor', ''], ['', ''], [null, ''], [undefined, ''],
  ]) {
    assert.equal(kindOfWork(type), kind, String(type));
    const result = { results: [{ title: 'T', url: 'https://e.example/', snippet: '', ...(kind ? { kind } : {}) }] };
    assert.deepEqual(formProblems('research.search', { query: 'x' }, result), []);
  }
});

test('textOf: tags out, entities decoded once, one line, and never something that looks like a tag', () => {
  for (const [html, text] of [
    ['CO<sub>2</sub> &amp; <i>E. coli</i>', 'CO2 & E. coli'], ['<p>One</p><p>two</p>', 'One two'], ['a<br/>b', 'a b'],
    ['1 < 2 and n<5, p>3', '1 < 2 and n<5, p>3'], ['R&#039;n&#x27;D &quot;x&quot;', 'R\'n\'D "x"'], ['&amp;lt;b&amp;gt;', '&lt;b&gt;'],
    ['<a title="a > b" href=\'x\'>link</a>', 'link'], ['x<script>alert("<p>")</script>y', 'x y'],
    ['&unknown; &#0; AT&T', '&unknown; &#0; AT&T'], ['  a\n\tb  ', 'a b'], ['use &lt;b&gt;x&lt;/b&gt;', 'use < b>x< /b>'],
  ]) assert.equal(textOf(html), text);
  for (const nothing of [null, undefined, 5, {}]) assert.equal(textOf(nothing), '');
});

test('parseXml: a feed with attributes, CDATA and elements inside a text', () => {
  const feed = parseXml('<?xml version="1.0"?><!-- x --><feed xmlns="a"><entry><title>A &amp; <b>B</b></title>'
    + '<link href="https://e.example/?a=1&amp;b=2" rel=\'alternate\'/></entry><entry><title><![CDATA[1 < 2]]></title></entry></feed>');
  assert.deepEqual(all(feed, 'entry').map((entry) => textIn(entry, 'title')), ['A & B', '1 < 2']);
  assert.deepEqual(all(feed, 'link')[0].attributes, { href: 'https://e.example/?a=1&b=2', rel: 'alternate' });
  assert.equal(textIn(feed, 'nothing'), '');
  const formula = textIn(parseXml('<a><b>for a&lt;b\n and c&gt;d</b></a>'), 'b');
  assert.equal(formula, 'for a< b and c>d');
  const { results } = /** @type {any} */ (checkedResult('research.search', { results: [{ title: formula, url: 'https://e.example/' }] }, {}));
  assert.equal(results[0].title, formula, 'mathematics is no tag, so nothing of it is removed');
  for (const broken of ['', 'Rate exceeded.', '<feed><entry></feed>', '<feed>', '</feed>']) assert.throws(() => parseXml(broken), SourceError);
});

test('a result: its form is checked, empty fields go, and never more than the limit comes out', () => {
  const one = { title: 'T', url: 'https://e.example/', date: null, authors: [], warning: '', text: 'word '.repeat(100) };
  const search = (/** @type {object} */ change) => checkedResult('research.search', { results: [{ ...one, ...change }] }, {});
  const { results } = /** @type {{ results: any[] }} */ (checkedResult('research.search', { results: [one, one, one] }, { limit: 2 }));
  assert.equal(results.length, 2);
  assert.deepEqual(Object.keys(results[0]).sort(), ['snippet', 'text', 'title', 'url']);
  assert.match(results[0].snippet, /^(word )+\.\.\.$/);
  for (const [change, message] of /** @type {[object, RegExp][]} */ ([
    [{ url: '/wiki/x' }, /results\[0\]\.url must be a complete address/], [{ title: ' ' }, /title must be text that is not empty/],
    [{ date: '2026-1-2' }, /date must be text of the form/], [{ abstract: 'x' }, /abstract is a field that does not exist/],
    [{ id: 5 }, /id must be text, not 5/], [{ kind: 'encyclopedia' }, /kind must be one of "paper"/],
  ])) assert.throws(() => search(change), message);
  assert.throws(() => checkedResult('research.search', [], {}), /the result must be \{ results/);
  const [tagged] = /** @type {any} */ (search({ title: '<i>T</i> &lt;b>', text: '<jats:p>CO<sub>2</sub></jats:p>', snippet: 'a <b>b</b>' })).results;
  assert.deepEqual([tagged.title, tagged.text, tagged.snippet], ['T &lt;b>', 'CO2', 'a b'], 'one text with a tag may not make all the others useless');
  assert.deepEqual(checkedResult('research.check', { state: 'missing', note: 'n', title: '' }, {}), { state: 'missing', note: 'n' });
  assert.throws(() => checkedResult('research.check', { state: 'gone' }, {}), /state must be one of "found"/);
  assert.throws(() => checkedResult('research.other', {}, {}), /knows no form for the role/);
});

test('a result that is right for the base is right for the role, however long its texts are', () => {
  const long = 'long '.repeat(20_000);
  const entry = { title: long, url: 'https://e.example/a "\\b', snippet: long, text: long, id: long, warning: long, authors: Array(500).fill('A. Name') };
  const result = checkedResult('research.search', { results: [entry] }, { query: 'x' });
  assert.deepEqual(formProblems('research.search', { query: 'x' }, result), []);
  assert.deepEqual(/** @type {any} */ (result).results[0].url, 'https://e.example/a%20%22%5Cb');
  const checked = checkedResult('research.check', { state: 'found', title: long, note: long }, {});
  assert.deepEqual(formProblems('research.check', { id: 'x' }, checked), []);
  for (const kind of /** @type {any} */ (ROLES['research.search'].output).properties.results.items.properties.kind.enum) {
    assert.doesNotThrow(() => checkedResult('research.search', { results: [{ title: 'T', url: 'https://e.example/', kind }] }, {}), kind);
  }
});

test('findDoi: the DOI in a text or an address, whole and decoded', () => {
  for (const [text, doi] of /** @type {[unknown, string][]} */ ([
    ['10.1000/182', '10.1000/182'],
    ['doi:10.1000/182', '10.1000/182'],
    ['DOI: 10.1000/182 (seen in May)', '10.1000/182'],
    ['10.1061/(ASCE)0733-9410(2004)130:6(622)', '10.1061/(ASCE)0733-9410(2004)130:6(622)'],
    ['10.1000/50%_loss', '10.1000/50%_loss'],
    ['https://doi.org/10.1000/50%_loss', '10.1000/50%_loss'],
    ['https://doi.org/10.1002%2F%28SICI%291097%3C693%3A%3AAID%3E3.0.CO%3B2-O', '10.1002/(SICI)1097<693::AID>3.0.CO;2-O'],
    ['http://dx.doi.org/10.1000/182?from=mail', '10.1000/182'],
    ['doi.org/10.1000/182', '10.1000/182'],
    ['https://publisher.example/doi/10.1002/anie.201915678/full', ''],
    ['https://example.org/10-ways-to-save-energy', ''],
    ['(10.1061/(ASCE)0733(2004)130:6(622))', '10.1061/(ASCE)0733(2004)130:6(622)'],
    ['<https://doi.org/10.1000/182>', '10.1000/182'],
    ['PMID 26017442', ''],
    [undefined, ''],
  ])) assert.equal(findDoi(text), doi, String(text));
});
