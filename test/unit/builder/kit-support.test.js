// @ts-check
/** The part of the shared base that says until when a version gets support: what is meant, and what is said of it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { SourceError } from '../../../roadmaps/deep-research/base/lib/http.js';
import { findRelease, productAsked, supportResult } from '../../../roadmaps/deep-research/base/lib/support.js';

/** @typedef {import('../../../roadmaps/deep-research/base/lib/support.js').Release} Release */

const KNOWN = {
  source: 'tides.example', product: 'Harbour Tide', changed: '2026-04-30T09:00:00+00:00',
  url: 'https://tides.example/tide',
};
const PRODUCTS = [
  { id: 'tide', names: ['Harbour Tide'] },
  { id: 'tide-server', names: ['Microsoft Tide Server', 'tideserver'] },
  { id: 'lamp', names: ['Google Lamp', 'lamp-light', 'l8p'] },
  { id: 'lamp.js', names: ['Lamp.js'] },
  { id: 'c', names: ['C'] },
  { id: 'cplusplus', names: ['C++'] },
  { id: 'net', names: ['Microsoft .NET'] },
];

test('productAsked: the longest name at the beginning, however it is written, and what stands behind it', () => {
  for (const [query, id, version] of [
    ['Tide 4', 'tide', '4'], ['TIDE', 'tide', ''], ['harbour tide 4 end of life', 'tide', '4 end of life'],
    ['tide server 2019', 'tide-server', '2019'], ['Microsoft Tide Server v3', 'tide-server', '3'],
    ['tide-server 2019', 'tide-server', '2019'], ['"Tide" version 4.1', 'tide', '4.1'],
    ['tide versions 4', 'tide', '4'],
    ['Lamp 2', 'lamp', '2'], ['lamp.js 2', 'lamp.js', '2'], ['lampjs', 'lamp.js', ''], ['l8p 2', 'lamp', '2'],
    ['c 17', 'c', '17'], ['C++ 17', 'cplusplus', '17'], ['.NET 8', 'net', '8'], ['tide vulcan', 'tide', 'vulcan'],
    // Written in one word, as people do.
    ['tide4.2', 'tide', '4.2'], ['tide@4', 'tide', '4'], ['lamp-2.0 lts', 'lamp', '2.0 lts'],
    ['tide==4', 'tide', '4'],
  ]) assert.deepEqual(productAsked(query, PRODUCTS), { id, version }, query);
  for (const query of ['milk 3', 'the tide 4', 'tides', '', ' ', '42', '"']) {
    assert.equal(productAsked(query, PRODUCTS), null, query);
  }
});

test('productAsked: the own name of a product comes before the short form of another', () => {
  const products = [{ id: 'x-lamp', names: ['Google Lamp'] }, { id: 'lamp', names: ['Lamp'] }];
  assert.equal(productAsked('lamp 2', products)?.id, 'lamp');
  assert.equal(productAsked('google lamp 2', products)?.id, 'x-lamp');
});

/** @param {string} version @param {string} released @param {Partial<Release>} [more] @returns {Release} */
const release = (version, released, more) => ({ version, label: version, released, ...more });

test('findRelease: the version, one of its corrections, its codename, or the newest that begins so', () => {
  const releases = [
    release('9', '2020-01-01'), release('10', '2021-01-01', { codename: 'Ebb Tide', isLts: true }),
    release('10-2h', '2021-06-01', { label: '10 2H (W)' }), release('11-1h', '2022-01-01', { label: '11 1H (E)' }),
    release('11-2h', '2022-06-01', { label: '11 2H (LTS)', isLts: true }), release('3.1', '2015-01-01'),
    release('3.10', '2019-01-01'), release('3', '2014-01-01'), release('pro-max', '2018-01-01', { label: 'Pro Max' }),
  ];
  for (const [wanted, version] of [
    ['9', '9'], ['9.4.1', '9'], ['10', '10'], ['10 2H', '10-2h'], ['10 2h end of life', '10-2h'], ['11', '11-2h'],
    ['11 1H (E)', '11-1h'], ['3', '3'], ['3.1', '3.1'], ['3.1.7', '3.1'], ['3.10.2', '3.10'], ['3.2', '3'],
    ['ebb tide', '10'], ['EBB', undefined], ['Pro Max', 'pro-max'], ['LTS', '11-2h'], ['lts version', '11-2h'],
    // Words before the number, and more than one word that names the version.
    ['X 9.4', '9'], ['SE 3.10', '3.10'], ['for a boat 9', undefined], ['11 1H', '11-1h'], ['11 1h support', '11-1h'],
    ['10-2h', '10-2h'], ['1', undefined], ['1.0', undefined], ['31', undefined], ['99', undefined],
    ['', undefined], ['end of life', undefined], ['110', undefined],
  ]) assert.equal(findRelease(releases, wanted ?? '')?.version, version, `"${wanted}"`);
  const named = [release('12', '2023-01-01', { codename: 'Spring Tide' })];
  assert.equal(findRelease(named, 'spring')?.version, '12', 'the first word of a codename is enough when it is long');
  assert.equal(findRelease([], '4'), undefined);
});

test('findRelease: editions of one version', () => {
  const day = '2024-10-01';
  const until = (/** @type {string} */ last) => ({ life: { isOver: false, day: last } });
  const releases = [
    release('11-2h-e-lts', day, { label: '11 2H (E) (LTS)', isLts: true, ...until('2034-10-10') }),
    release('11-2h-e', day, { label: '11 2H (E)', ...until('2027-10-12') }),
    release('11-2h-w', day, { label: '11 2H (W)', ...until('2026-10-13') }),
    release('11-1h-w', '2024-03-01', { label: '11 1H (W)', ...until('2025-03-01') }),
  ];
  assert.equal(findRelease(releases, '11 2H (E)')?.version, '11-2h-e', 'what the source writes comes first');
  const one = findRelease(releases, '11 2h');
  assert.equal(one?.version, '11-2h-w', 'of two that came out together, the one whose support ends first');
  const { text } = supportResult({ ...KNOWN, wanted: '11 2h', release: one, releases });
  assert.ok(text.includes(
    'begin like this: 11 2H (E) (end of life 2027-10-12), 11 2H (E) (LTS, end of life 2034-10-10).'));
});

test('supportResult: every end is told by what the source says about it, and what it does not say is left out', () => {
  const one = release('4', '2024-02-01', {
    label: "4 'Ebb' (LTS)", codename: 'Ebb', isLts: true, ltsFrom: '2024-08-01', newest: '4.7', newestDay: '2026-04-28',
    active: { isOver: true, day: '2025-02-01' }, life: { isOver: false, day: '2027-02-01' },
    extended: { isOver: false, day: null }, sale: { isOver: true, day: null },
  });
  const releases = [release('5', '2026-02-01', { life: { isOver: false, day: null } }), one,
    release('3', '2022-02-01', { life: { isOver: true, day: '2024-02-01' } })];
  assert.deepEqual(supportResult({
    ...KNOWN, wanted: '4', release: one, releases, activeName: 'Full Care', extendedName: 'Extended Support',
  }), {
    title: 'Harbour Tide 4: support and end of life', id: 'Harbour Tide 4', kind: 'data', date: '2026-04-30',
    url: KNOWN.url,
    text: 'Harbour Tide 4 reaches its end of life on 2027-02-01. The extended support of Harbour Tide 4 goes on. '
      + 'Harbour Tide 4 still gets support. The active support of Harbour Tide 4 ("Full Care") ended on 2025-02-01. '
      + 'Harbour Tide 4 was released on 2024-02-01. Harbour Tide 4 is also called "Ebb". '
      + 'Harbour Tide 4 is a version with long-term support (LTS) since 2024-08-01. '
      + 'Harbour Tide 4 has been discontinued. The newest release of Harbour Tide 4 is 4.7, published on 2026-04-28. '
      + 'The newest version of Harbour Tide is 5, released on 2026-02-01. '
      + 'Versions of Harbour Tide that have not reached their end of life: 5, 4 (LTS, end of life 2027-02-01).',
  });
  const bare = supportResult({ ...KNOWN, changed: null, wanted: '', releases: [{ version: '1' }] });
  assert.deepEqual([bare.text, bare.date], ['', undefined]);
});

test('supportResult: over, over without a day, and over for all who do not pay', () => {
  /** @param {Partial<Release>} more @param {string} [wanted] */
  const said = (more, wanted = '4') => {
    const one = release('4', '2024-02-01', more);
    return supportResult({ ...KNOWN, wanted, release: wanted === '4' ? one : undefined, releases: [one] }).text;
  };
  const past = { isOver: true, day: '2025-01-01' };
  assert.match(said({ life: past }), /^Harbour Tide 4 reached its end of life on 2025-01-01\. .* gets no support any /);
  assert.match(said({ life: { isOver: true } }), /^Harbour Tide 4 has reached its end of life\./);
  const paid = said({ life: past, extended: { isOver: false, day: '2030-01-01' } });
  assert.match(paid, /ends on 2030-01-01\. After its end of life Harbour Tide 4 only gets the extended support\./);
  assert.doesNotMatch(paid, /still gets support|not reached their end/);
  assert.match(said({ life: past, extended: { isOver: null, day: null } }), /gets no support any more/);
  assert.match(said({}, '9.7 end'), /^There is no version 9\.7 of Harbour Tide on tides\.example\./);
  assert.doesNotMatch(said({}, 'end of life'), /no version/);
  assert.match(said({ isLts: false, ltsFrom: '2027-08-01' }), /becomes a version with long-term support .* 2027-08-01/);
});

test('supportResult: a name is not told twice, and long lists end', () => {
  for (const [product, label, name] of [
    ['Google Lamp', 'Lamp 6a', 'Google Lamp 6a'],
    ['Microsoft Tide Server', 'Tide Server 2019', 'Microsoft Tide Server 2019'],
    ['Nokia Mobile', 'Nokia X20', 'Nokia X20'], ['Apple iPhone', '15 Plus', 'Apple iPhone 15 Plus'],
  ]) {
    const one = release('x', '2024-02-01', { label });
    const { title } = supportResult({ ...KNOWN, product, wanted: '', release: one, releases: [one] });
    assert.equal(title, `${name}: support and end of life`);
  }
  const many = Array.from({ length: 30 }, (_, i) =>
    release(`4.${i}`, `2024-01-${10 + i}`, { life: { isOver: false } }));
  const { text } = supportResult({ ...KNOWN, wanted: '4', release: many[29], releases: many });
  assert.match(text, /that begin like this: 4\.28, .* and 17 more\. .*end of life: 4\.29, .* and 18 more\.$/);
  assert.throws(() => supportResult({ ...KNOWN, wanted: '', releases: [] }), SourceError);
});

test('a query of any form is read quickly', { timeout: 20_000 }, () => {
  for (const part of ['a', '1', 'a1', ' ', '-', 'a-', '.', '"', 'v ', 'version ', 'tide ']) {
    const start = performance.now();
    const query = part.repeat(200 / part.length); // the manifest allows 200 characters
    productAsked(query, PRODUCTS);
    findRelease([release('4', '2024-01-01')], query);
    assert.ok(performance.now() - start < 1_000, `${JSON.stringify(part)} took too long`);
  }
});
