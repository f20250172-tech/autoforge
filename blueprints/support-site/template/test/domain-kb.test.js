// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { install } from '../src/kb.js';
import { minimalConfig, startTestApp } from './helpers.js';

const faq = [
  { q: 'What are your prices?', a: 'Tables start at 450 USD.' },
  { q: 'How long does delivery take?', a: 'About three weeks.' },
  { q: 'Can I pay by card?', a: 'Yes, every common card. The price does not change.' },
  { q: 'Öffnungszeiten im Café?', a: 'Täglich ab neun.' },
];

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  const site = await startTestApp({ config: minimalConfig({ faq }), clock: true });
  t.after(site.close);
  /** Install the module again, as a restart with another configuration would. @param {any[]} next */
  const restart = (next) => {
    const app = { ...site.app, publicUrl: '', config: { ...site.app.config, faq: next } };
    install(app);
    return app.services.kb;
  };
  return { site, kb: site.app.services.kb, restart };
}

/** @param {number} status @param {string[]} [fields] */
const fails = (status, fields) => (/** @type {any} */ err) => {
  assert.equal(err.status, status);
  if (fields) assert.deepEqual(Object.keys(err.fields), fields);
  return true;
};

test('the FAQ is synced on install; later syncs change only what changed', async (t) => {
  const { kb, restart } = await setUp(t);
  const before = kb.list();
  assert.deepEqual(before.map((/** @type {any} */ a) => [a.question, a.source, a.enabled]),
    faq.map((f) => [f.q, 'config', 1]));
  assert.deepEqual(kb.syncFromConfig(), { added: 0, updated: 0, removed: 0 });
  assert.deepEqual(kb.list(), before);

  const own = kb.create({ question: 'Do you repair?', answer: 'Yes', tags: ['fix', ' mend '] });
  assert.deepEqual([own.source, own.tags, own.enabled], ['admin', 'fix, mend', 1]);
  kb.update(before[1].id, { enabled: false, tags: 'shipping' });

  const next = restart([{ q: 'how long does delivery take', a: 'Two weeks.' }, { q: 'New?', a: 'Yes.' }]);
  const after = next.list();
  assert.deepEqual(after.map((/** @type {any} */ a) => a.answer).sort(), ['Two weeks.', 'Yes', 'Yes.']);
  const kept = after.find((/** @type {any} */ a) => a.id === before[1].id);
  assert.deepEqual([kept.enabled, kept.tags, kept.source], [0, 'shipping', 'config']);
  assert.deepEqual(after.find((/** @type {any} */ a) => a.id === own.id), own);
});

test('an admin answer replaces the one from the file until it is removed', async (t) => {
  const { kb, restart } = await setUp(t);
  const [price] = kb.list();
  const edited = kb.update(price.id, { question: price.question, answer: 'Ask us.' });
  assert.equal(edited.source, 'admin');
  assert.equal(restart(faq).list().filter((/** @type {any} */ a) => /prices/.test(a.question)).length, 1);
  kb.remove(price.id);
  assert.equal(kb.search('prices')[0].answer, faq[0].a);

  const card = kb.list().find((/** @type {any} */ a) => /card/.test(a.question));
  assert.throws(() => kb.remove(card.id), fails(409));
  assert.throws(() => kb.update(card.id, { question: 'Other?' }), fails(409));
  assert.throws(() => kb.create({ question: ' ', answer: 5 }), fails(400, ['question', 'answer']));
  assert.throws(() => kb.update(card.id, { enabled: 'maybe' }), fails(400, ['enabled']));
  assert.throws(() => kb.update(999, {}), fails(404));
  assert.throws(() => kb.remove(999), fails(404));
});

test('search finds the right article for short, long, inflected and accented queries', async (t) => {
  const { kb } = await setUp(t);
  const best = (/** @type {string} */ q) => kb.search(q, 3)[0]?.question;
  for (const q of ['price?', 'PRICES', 'pricing', 'whats the price of a table please']) assert.equal(best(q), faq[0].q,
    q);
  for (const q of ['deliver?', 'delivery', 'hello, how long will the delivery take?']) assert.equal(best(q), faq[1].q,
    q);
  assert.equal(best('cards'), faq[2].q);
  assert.equal(best('offnungszeiten cafe'), faq[3].q);
  for (const { q } of faq) {
    const [hit] = kb.search(q);
    assert.deepEqual([hit.question, hit.score], [q, 1]);
    assert.deepEqual(Object.keys(hit), ['id', 'question', 'answer', 'score']);
  }
  assert.ok(kb.search('do you sell spaceships to alien delivery companies')[0].score < 0.5);
  assert.deepEqual(kb.search('zebra'), []);
});

test('search survives query syntax, respects limit and order, and skips disabled articles', async (t) => {
  const { site, kb } = await setUp(t);
  for (const q of ['', '   ', '?!', '"', 'price"', '* OR price NOT card', 'NEAR(price card)', 'question:price',
    '-price', '(((', '\0price',
    '^price*', 'price '.repeat(5000), "'; DROP TABLE kb_articles", '\ud800', null, undefined, 7, '価格はいくらですか',
      'क़ीमत क्या है']) {
    for (const hit of kb.search(/** @type {any} */ (q), 10)) assert.ok(hit.score > 0 && hit.score <= 1);
  }
  const hits = kb.search('price card delivery', 10);
  assert.equal(hits.length, 3);
  assert.ok(hits.every((/** @type {any} */ h, /** @type {number} */ i) => i === 0 || hits[i - 1].score >= h.score));
  assert.equal(kb.search('price card delivery', 2).length, 2);
  kb.create({ question: 'क़ीमत क्या है', answer: 'x' });
  assert.equal(kb.search('क़ीमत')[0]?.answer, 'x');
  kb.update(hits[0].id, { enabled: false });
  assert.ok(!kb.search('price card delivery', 10).some((/** @type {any} */ h) => h.id === hits[0].id));
  assert.deepEqual(site.errors(), []);
});
