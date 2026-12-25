// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeClock } from '../../../src/core/clock.js';
import { ConfigError, NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { chunkText, createResearchBase, toFtsQuery } from '../../../src/research/kb.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @param {import('node:test').TestContext} t @param {any} [web] */
function setup(t, web) {
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => db.close());
  return { clock, db, kb: createResearchBase({ db, clock, web }) };
}

/** Both chunk tables hold the same rows. @param {import('../../../src/types.js').Db} db */
function assertInSync(db) {
  assert.deepEqual(
    db.all('SELECT rowid AS id, source_id, text FROM kb_fts ORDER BY rowid'),
    db.all('SELECT id, source_id, text FROM kb_chunks ORDER BY id'),
  );
}

const sentences = (/** @type {number} */ n) =>
  Array.from({ length: n }, (_, i) => `Sentence number ${i} talks about topic ${i % 7}.`).join(' ');

test('chunks stay within the limit, overlap and end at natural boundaries', () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}: ${sentences(8)}`);
  const text = paragraphs.join('\n\n');
  const chunks = chunkText(text);
  assert.ok(chunks.length > 3);
  for (const [i, chunk] of chunks.entries()) {
    assert.ok(chunk.length <= 1200 && chunk.length > 0);
    assert.ok(text.includes(chunk), 'exact slice');
    if (i === chunks.length - 1) break;
    assert.ok(chunk.endsWith('\n\n'), 'cut between paragraphs');
    const next = chunks[i + 1];
    const shared = [...Array(151).keys()].reverse().find((n) => chunk.endsWith(next.slice(0, n)));
    assert.ok(Number(shared) > 20, `chunk ${i + 1} overlaps its predecessor`);
  }
  for (const chunk of chunkText(sentences(200)).slice(0, -1)) assert.match(chunk, /\.\s$/);
  assert.deepEqual(chunkText('short'), ['short']);
  assert.deepEqual(chunkText(''), []);
});

test('text without boundaries is hard-split without breaking surrogate pairs', () => {
  for (const text of ['😀'.repeat(5000), `x${'😀'.repeat(5000)}`, 'a'.repeat(10_000)]) {
    const chunks = chunkText(text);
    assert.ok(chunks.length > 5);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 1200);
      assert.equal(/** @type {any} */ (chunk).isWellFormed(), true);
    }
  }
});

test('getSource returns exactly the stored text, also for repetitive and unbroken text', (t) => {
  const { kb } = setup(t);
  const code = `code\n${'  x\n\n\n'.repeat(900)}end`;
  for (const text of ['ab '.repeat(3000).trim(), '😀'.repeat(3000), 'z'.repeat(5000), code]) {
    const source = kb.addText({ title: 'T', text });
    assert.ok(Number(source.chunkCount) > 1);
    assert.deepEqual(source.meta, {}, 'bookkeeping stays private');
    assert.equal(kb.getSource(source.id)?.text, text);
  }
  assert.equal(kb.getSource('src_none'), undefined);
});

test('search ranks by relevance and weights the title', (t) => {
  const { kb } = setup(t);
  const filler = 'General remarks about cooking, gardening and travel. ';
  kb.addText({ title: 'Misc', text: `${filler.repeat(8)} One mention of sqlite here.` });
  const best = kb.addText({ title: 'Notes', text: 'SQLite supports indexes. SQLite transactions are atomic.' });
  kb.addText({ title: 'Garden', text: filler });
  const hits = kb.search('sqlite transactions');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].sourceId, best.id);
  assert.ok(hits[0].score > hits[1].score);
  assert.match(hits[1].snippet, /\[sqlite\]/);
  assert.equal(hits[0].text, 'SQLite supports indexes. SQLite transactions are atomic.');

  const inText = kb.addText({ title: 'Something', text: 'kubernetes is mentioned in this body text only' });
  const inTitle = kb.addText({ title: 'Kubernetes', text: 'this body text is about running many containers' });
  assert.deepEqual(kb.search('kubernetes').map((h) => h.sourceId), [inTitle.id, inText.id]);
});

test('search limits: default 8, at most 50, bad values tolerated; collections filter', (t) => {
  const { kb } = setup(t);
  for (let i = 0; i < 60; i++) {
    kb.addText({ title: `Doc ${i}`, text: `apple number ${i}`, collection: i < 3 ? 'small' : 'big' });
  }
  assert.equal(kb.search('apple').length, 8);
  assert.equal(kb.search('apple', { limit: 1000 }).length, 50);
  assert.equal(kb.search('apple', { limit: 0 }).length, 1);
  assert.equal(kb.search('apple', { limit: NaN }).length, 8);
  const small = kb.search('apple', { collection: 'small' });
  assert.equal(small.length, 3);
  assert.ok(small.every((h) => h.collection === 'small'));
  assert.deepEqual(kb.search('apple', { collection: 'none' }), []);
  assert.equal(kb.listSources({ limit: 2, offset: 1 }).length, 2);
  assert.equal(kb.listSources({ collection: 'small' }).length, 3);
});

test('query syntax in user input is neutralised', (t) => {
  const { kb } = setup(t);
  const source = kb.addText({ title: 'Größe', text: 'Die Größe des Café-Menüs: node.js, C++ and 東京 near title' });
  for (const query of [
    '', '   ', '"', '""""', 'AND', 'OR NOT NEAR AND', '()*^:-+{}', '\u0301', '\0', '\ud800', 'NEAR()',
  ]) {
    assert.deepEqual(kb.search(query), [], JSON.stringify(query));
  }
  for (const query of [
    '"größe', 'NEAR(größe café, 2)', '(café OR', 'text:größe', 'größe*', '^node', "node.js' OR 1=1 --", '{title}: café',
    'CAFE', '東京', '-node AND AND', '"a" "b" NOT node', `${'x '.repeat(5000)}node`.split(' ').reverse().join(' '),
  ]) {
    assert.equal(kb.search(query)[0]?.sourceId, source.id, query.slice(0, 50));
  }
  assert.equal(toFtsQuery('Say "hello" OR hello AND (wörld)'), '"say" OR "hello" OR "wörld"');
  assert.deepEqual(kb.search(/** @type {any} */ (undefined)), []);
});

test('identical content is stored once per collection', (t) => {
  const { kb, db } = setup(t);
  const first = kb.addText({ title: 'A', text: 'same\r\ncontent', meta: { a: 1 } });
  const again = kb.addText({ title: 'B', text: '  same\ncontent\n', meta: { b: 1 } });
  assert.deepEqual(again, first);
  assert.notEqual(kb.addText({ title: 'A', text: 'same\ncontent', collection: 'other' }).id, first.id);
  assert.deepEqual(kb.stats(), { sources: 2, chunks: 2, notes: 0, lessons: 0, collections: ['general', 'other'] });
  assertInSync(db);
});

test('removing a source removes its chunks and index rows only', (t) => {
  const { kb, db } = setup(t);
  const a = kb.addText({ title: 'A', text: `${sentences(100)} zebra` });
  const b = kb.addText({ title: 'B', text: 'zebra crossing' });
  assert.equal(kb.search('zebra').length, 2);
  assert.equal(kb.removeSource(a.id), true);
  assert.equal(kb.removeSource(a.id), false);
  assert.deepEqual(kb.search('zebra').map((h) => h.sourceId), [b.id]);
  assert.equal(kb.stats().chunks, 1);
  assertInSync(db);
  assert.equal(kb.addText({ title: 'A', text: `${sentences(100)} zebra` }).title, 'A');
  assert.equal(kb.search('zebra').length, 2);
  assertInSync(db);
});

test('a failure while indexing leaves nothing behind', (t) => {
  const { kb, db } = setup(t);
  kb.addText({ title: 'Keep', text: 'keep me' });
  const failing = createResearchBase({
    clock: createFakeClock(),
    db: {
      ...db,
      run(sql, params) {
        const text = Array.isArray(params) ? String(params[2]) : '';
        if (sql.includes('INTO kb_fts') && text.includes('LAST')) throw new Error('disk');
        return db.run(sql, params);
      },
    },
  });
  assert.throws(() => failing.addText({ title: 'Broken', text: `${sentences(100)} LAST` }), /disk/);
  assert.deepEqual(kb.stats(), { sources: 1, chunks: 1, notes: 0, lessons: 0, collections: ['general'] });
  assertInSync(db);
});

test('bad input is rejected', (t) => {
  const { kb } = setup(t);
  assert.throws(() => kb.addText({ title: 'x', text: ' \n\0 ' }), ValidationError);
  assert.throws(() => kb.addText(/** @type {any} */ ({ title: 'x' })), ValidationError);
  assert.throws(() => kb.addText(/** @type {any} */ ({ title: 'x', text: 'y', kind: 'video' })), ValidationError);
  /** @type {any} */
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => kb.addText({ title: 'x', text: 'y', meta: cyclic }), ValidationError);
  assert.equal(kb.addText({ title: '  ', text: 'lone \ud800 surrogate', uri: 'u' }).title, 'u');
  assert.equal(kb.stats().sources, 1);
});

test('addFile reads UTF-8 text and refuses everything else', (t) => {
  const { kb } = setup(t);
  const dir = useTempDir(t);
  const write = (/** @type {string} */ name, /** @type {string | Buffer} */ data) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, data);
    return file;
  };
  const file = write('guide.md', '\ufeff# Guide\r\nHällo');
  const source = kb.addFile(file, { collection: 'docs' });
  assert.deepEqual([source.kind, source.uri, source.title, source.collection], ['file', file, 'guide.md', 'docs']);
  assert.equal(kb.getSource(source.id)?.text, '# Guide\nHällo');
  assert.throws(() => kb.addFile(write('a.bin', Buffer.from([0, 1, 2, 3]))), ValidationError);
  assert.throws(() => kb.addFile(write('late.bin', `${'text '.repeat(3000)}\0`)), ValidationError);
  assert.throws(() => kb.addFile(write('latin1.txt', Buffer.from('caf\xe9 au lait and more', 'latin1'))), /UTF-8/);
  assert.throws(() => kb.addFile(write('big.txt', 'a'.repeat(2 * 1024 * 1024 + 1))), /too large/);
  assert.throws(() => kb.addFile(dir), ValidationError);
  assert.throws(() => kb.addFile(path.join(dir, 'missing.txt')), NotFoundError);
  assert.ok(Number(kb.addFile(write('max.txt', 'word '.repeat(419_430))).chunkCount) > 1000);
});

test('addUrl stores the fetched page under its final address', async (t) => {
  const page = { url: 'https://example.com/final', title: 'Page', text: 'Body', contentType: 'text/html', bytes: 9 };
  const { kb } = setup(t, {
    fetchPage: async (/** @type {string} */ url) => (url.endsWith('empty') ? { ...page, text: ' ' } : page),
  });
  const source = await kb.addUrl('https://example.com/start', { collection: 'web' });
  assert.deepEqual([source.kind, source.uri, source.collection], ['url', page.url, 'web']);
  assert.deepEqual(source.meta, { contentType: 'text/html' });
  await assert.rejects(kb.addUrl('https://example.com/empty'), ValidationError);
  await assert.rejects(setup(t).kb.addUrl('https://example.com'), ConfigError);
});

test('copies of lessons never take the place of what a person saved: search, list and count', (t) => {
  const { kb } = setup(t);
  const own = ['Opening hours for customers', 'House style for customers', 'Delivery to customers'].map((title) =>
    kb.addText({ title, text: `${title}: customers read this once.` }));
  const inSameCollection = kb.addText({ title: 'My own advice', text: 'What customers told me.', collection: 'lessons' });
  for (let i = 0; i < 300; i++) {
    kb.addText({ title: `Lesson ${i} customers`, text: `customers customers customers order ${i}`, uri: `lesson:l-${i}`, collection: 'lessons' });
  }
  const mine = [...own, inSameCollection].map((source) => source.id).sort();
  for (const limit of [4, 8, 50]) {
    assert.deepEqual(kb.search('customers', { limit }).map((hit) => hit.sourceId).sort(), mine, `limit ${limit}`);
  }
  assert.deepEqual(kb.listSources().map((source) => source.id).sort(), mine);
  assert.deepEqual(kb.listSources({ limit: 2, offset: 2 }).length, 2);
  assert.deepEqual([kb.stats().sources, kb.stats().chunks, kb.stats().lessons], [4, 4, 300]);
  // Whoever names the collection gets the lessons.
  assert.equal(kb.search('customers', { collection: 'lessons', limit: 50 }).length, 50);
  assert.equal(kb.listSources({ collection: 'lessons', limit: 500 }).length, 301);
  assert.equal(kb.search('customers', { collection: 'general', limit: 50 }).length, 3);
});

test('the order of the own passages is the same with and without lessons, also after an update from the common index', (t) => {
  const { kb, db } = setup(t);
  const query = 'a website where customers choose a number and the salon answers';
  const texts = ['House style: green buttons on the website', 'Opening hours: the salon is closed on Monday', 'Notes about tulips number one', 'Prices: customers pay the salon in cash'];
  for (const text of texts) kb.addText({ title: text.split(':')[0], text });
  const ranked = () => kb.search(query, { limit: 50 }).map(({ title, score }) => [title, score]);
  const before = ranked();
  assert.equal(before.length, 4);
  for (let i = 0; i < 300; i++) {
    kb.addText({ title: `Customers of a website ${i}`, text: `the website where customers of the salon choose ${i}`, uri: `lesson:l-${i}`, collection: 'lessons' });
  }
  assert.deepEqual(ranked(), before);

  // What the version before left behind: every copy in the common index.
  db.exec('INSERT INTO kb_fts (rowid, title, text, source_id, collection) SELECT rowid, title, text, source_id, collection FROM kb_lesson_fts');
  db.exec('DROP TABLE kb_lesson_fts');
  const updated = createResearchBase({ db, clock: createFakeClock() });
  assert.deepEqual(updated.search(query, { limit: 50 }).map(({ title, score }) => [title, score]), before);
  assert.equal(updated.search(query, { limit: 50, collection: 'lessons' }).length, 50);
  const [{ sourceId }] = updated.search('customers', { limit: 1, collection: 'lessons' });
  updated.removeSource(sourceId);
  assert.ok(updated.search('customers', { limit: 50, collection: 'lessons' }).every((hit) => hit.sourceId !== sourceId));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM kb_lesson_fts')?.n, 299);
});

test('notes are saved and listed newest first', (t) => {
  const { kb, clock } = setup(t);
  const citations = [{ n: 1, title: 'S', uri: 'u' }];
  const note = { topic: 'T', question: 'Q?', answerMd: 'A [1]', citations, runId: null };
  const first = kb.saveNote({ ...note, collection: 'a' });
  clock.advance(5);
  const second = kb.saveNote({ ...note, collection: 'b', runId: 'run_1' });
  assert.deepEqual(kb.listNotes(), [second, first]);
  assert.deepEqual(kb.listNotes({ collection: 'a' }), [first]);
  assert.equal(kb.listNotes({ limit: 1 }).length, 1);
  assert.deepEqual(kb.stats().collections, ['a', 'b']);
});
