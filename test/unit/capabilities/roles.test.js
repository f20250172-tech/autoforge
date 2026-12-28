// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESEARCH_FIELDS, ROLES, formProblems } from '../../../src/capabilities/roles.js';
import { patternProblem } from '../../../src/core/safe-pattern.js';
import { validate } from '../../../src/core/schema-validate.js';
import { FIELDS } from '../../../src/research/deep/shapes.js';

/** @typedef {import('../../../src/types.js').ResearchRole} ResearchRole */
const GOOD = { title: 'A title', url: 'https://a.example/1', snippet: '' };
/** @param {ResearchRole} role @param {unknown} output @param {Record<string, unknown>} [input] */
const said = (role, output, input = {}) => formProblems(role, input, output).map((p) => `${p.at} ${p.rule}${p.got && ` | ${p.got}`}`);

test('the fields are the ones the research bot asks for', () => {
  assert.deepEqual([...RESEARCH_FIELDS], [...FIELDS]);
});

test('every role allows only asking the network or nothing, and at most 30 seconds', () => {
  for (const { risks, maxTimeoutMs } of Object.values(ROLES)) assert.deepEqual([risks, maxTimeoutMs], [['network', 'safe'], 30_000]);
});

test('every pattern in the forms can be checked quickly', () => {
  JSON.stringify(ROLES, (key, value) => {
    if (key === 'pattern') assert.equal(patternProblem(value) ?? '', '', value);
    return value;
  });
});

test('questions: what each role is asked with', () => {
  /** @type {Array<[ResearchRole, unknown, boolean]>} */
  const cases = [
    ['research.search', { query: 'tea' }, true],
    ['research.search', { query: 'tea', limit: 5, since: '2020-01', language: 'de' }, true],
    ['research.search', { query: ' ' }, false],
    ['research.search', { query: 'tea', limit: 0 }, false],
    ['research.search', { query: 'tea', since: 'last year' }, false],
    ['research.read', { url: 'https://a.example/' }, true],
    ['research.read', { url: '/a' }, false],
    ['research.check', { title: 'A title' }, true],
    ['research.check', { id: '10.1/x', url: 'https://a.example/' }, true],
    ['research.check', {}, false],
    ['research.date', { url: 'https://a.example/', html: '' }, true],
    ['research.date', { url: 'https://a.example/' }, false],
  ];
  for (const [role, input, ok] of cases) assert.equal(validate(ROLES[role].input, input).ok, ok, JSON.stringify([role, input]));
});

test('answers in the right form', () => {
  const full = {
    ...GOOD, snippet: 'a < b, 3 <4 and x > y; write to <me@a.example>', date: '2024-02-29', kind: 'paper', id: '10.1/x', authors: 'A. B', text: 'Long.',
    warning: 'withdrawn',
  };
  assert.deepEqual(said('research.search', { results: [] }), []);
  assert.deepEqual(said('research.search', { results: [GOOD, full, { ...full, date: '2024' }, { ...full, date: '2024-12' }] }, { limit: 4 }), []);
  assert.deepEqual(said('research.read', { url: 'http://a.example', title: 'T', text: 'x', date: '2024' }), []);
  assert.deepEqual(said('research.check', { state: 'missing' }), []);
  assert.deepEqual(said('research.date', { date: null }), []);
  assert.deepEqual(said('research.date', { date: '2024-05', from: 'the head of the page' }), []);
});

test('links must be complete, and dates must be dates', () => {
  for (const url of ['/wiki/Tea', 'a.example/x', 'javascript:alert(1)', 'https://', 'https:///x', 'https://a.example/a b', '//a.example/', 'ftp://a.example/']) {
    assert.deepEqual(said('research.search', { results: [GOOD, { ...GOOD, url }] }),
      [`results[1].url must be a complete link that starts with https:// or http:// | ${JSON.stringify(url)}`]);
  }
  for (const date of ['May 2024', '2024-13', '2024-00-01', '2024-05-32', '2024-5-1', '05/01/2024', '2024-05-17T10:00:00Z', '']) {
    assert.deepEqual(said('research.read', { url: 'https://a.example/', title: 'T', text: 'x', date }),
      [`date must be a date such as 2024, 2024-05 or 2024-05-17 | ${JSON.stringify(date)}`]);
  }
  assert.match(said('research.date', { date: 'today' })[0], /^date must be a date/);
});

test('titles and texts: not empty, not too long, no HTML', () => {
  assert.deepEqual(said('research.search', { results: [{ ...GOOD, title: ' ' }] }), ['results[0].title must not be empty | " "']);
  assert.deepEqual(said('research.search', { results: [{ ...GOOD, title: 'x'.repeat(501) }] }),
    ['results[0].title must have at most 500 characters | 501']);
  for (const [value, tag] of [['<b>Tea</b>', '<b>'], ['Tea</p>', '</p>'], ['<jats:p>Tea', '<jats:p>'], ['Tea<br/>x', '<br/>'], ['<a href="x">y', '<a href="x">']]) {
    assert.deepEqual(said('research.search', { results: [{ ...GOOD, snippet: value }] }),
      [`results[0].snippet must be plain text without HTML tags | ${tag}`]);
  }
  assert.deepEqual(said('research.check', { state: 'found', note: '<i>x</i>' }), ['note must be plain text without HTML tags | <i>']);
});

test('the wrong shape is named by its place', () => {
  assert.deepEqual(said('research.search', []), ['the result expected object | array']);
  assert.deepEqual(said('research.search', { results: [{ title: 'T', link: 'x', snippet: null, url: GOOD.url }] }), [
    'results[0].snippet expected string | null', 'results[0].link unexpected property (allowed: title, url, snippet, date, kind, id, authors, text, warning)',
  ]);
  assert.match(said('research.check', { state: 'ok' })[0], /^state must be one of "found", "missing", "withdrawn", "unclear" \| "ok"$/);
  assert.match(said('research.read', { url: GOOD.url, title: 'T' })[0], /^text required property is missing/);
});

test('no more results than asked for', () => {
  const results = [GOOD, GOOD, GOOD];
  assert.deepEqual(said('research.search', { results }, { query: 'x', limit: 2 }), ['results must not have more entries than "limit" asks for | 3 entries']);
  assert.deepEqual(said('research.search', { results }, { query: 'x', limit: 3 }), []);
  assert.deepEqual(said('research.search', { results }, { query: 'x' }), []);
});
