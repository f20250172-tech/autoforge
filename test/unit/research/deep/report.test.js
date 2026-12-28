import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { newBudget } from '../../../../src/research/deep/budget.js';
import { renderReport } from '../../../../src/research/deep/report.js';
import { parseMarkdown } from '../../../../ui/markdown.js';
import * as examples from './examples.js';

/** @typedef {import('../../../../src/research/deep/shapes.js').ReportInput} ReportInput */

for (const name of /** @type {const} */ (['good', 'conflict', 'nothing'])) {
  test(`the whole report: ${name}`, () => {
    const file = new URL(`./examples/${name}.md`, import.meta.url);
    const { answerMd } = renderReport(examples[name]);
    // To read the reports again after a change of wording: UPDATE_EXAMPLES=1 node --test <this file>
    if (process.env.UPDATE_EXAMPLES) writeFileSync(file, answerMd);
    assert.equal(answerMd, readFileSync(file, 'utf8').replaceAll('\r\n', '\n'));
  });
}

/** A small run: two pages, three claims, one point that stayed empty. @param {object} [more] @returns {ReportInput} */
function small(more = {}) {
  const page = (/** @type {string} */ id, /** @type {object} */ fields) => ({
    id, url: `https://${id.toLowerCase()}.example/x`, title: `Page ${id}`, tool: 'web', kind: 'page', class: 'press', date: '2024-05-06', dateFrom: 'page',
    origin: id, warning: '', sourceId: `s-${id}`, ...fields,
  });
  const claim = (/** @type {string} */ id, /** @type {string} */ slot, /** @type {string} */ on, /** @type {object} */ fields) => ({
    id, slot, text: `Statement ${id}.`, page: on, sentences: [1], quote: `Quote of ${id}.`, isQuote: false, support: 'all', ...fields,
  });
  const group = (/** @type {string} */ id, /** @type {string} */ slot, /** @type {string[]} */ claims) => ({ id, slot, lead: claims[0], claims, origins: 1, classes: ['press'], newest: '2024-05-06' });
  const state = (/** @type {string} */ slot, /** @type {string} */ what, /** @type {string[]} */ groups) => ({ slot, state: what, why: `Why ${slot}.`, groups, key: true, claims: 1, origins: 1 });
  return /** @type {any} */ ({
    brief: { question: 'What?', kind: 'fact', today: '2026-12-15', parts: [{ id: 'S1', question: 'What?', fields: [], slots: [{ id: 'S1.1', ask: 'First point' }, { id: 'S1.2', ask: 'Second point' }, { id: 'S1.3', ask: 'Third point' }] }] },
    answer: [{ text: 'It is so.', claims: ['C2'] }, { text: 'And “so”', claims: ['C1', 'C2'] }],
    sections: [{ title: 'More', sentences: [{ text: 'It is also this!', claims: ['C3'] }] }, { title: 'Empty', sentences: [] }],
    claims: [claim('C1', 'S1.1', 'P1', {}), claim('C2', 'S1.1', 'P2', {}), claim('C3', 'S1.2', 'P1', { quote: 'Quote of C1.' }), claim('C4', 'S1.2', 'P1', { support: 'no', text: 'Secret.' })],
    groups: [group('G1', 'S1.1', ['C1', 'C2']), group('G2', 'S1.2', ['C3'])],
    pages: [page('P1', {}), page('P2', { date: null, kind: '' })], conflicts: [],
    coverage: [state('S1.1', 'filled', ['G1']), state('S1.2', 'thin', ['G2']), state('S1.3', 'empty', [])],
    run: { searches: [{ query: 'what', slots: [] }, { query: 'first', slots: ['S1.1'] }, { query: 'third', slots: ['S1.3'] }], rounds: 2, sources: [], failed: [], copies: {}, dropped: [], budget: newBudget('small'), models: [] },
    ...more,
  });
}
/** @param {string} markdown @param {string} title @returns {string} the text of one part */
const part = (markdown, title) => markdown.split(/^## /m).find((piece) => piece.startsWith(`${title}\n`))?.slice(title.length).trim() ?? '';

test('the parts stand in the order in which a reader needs them, and empty ones are left out', () => {
  const heads = (/** @type {ReportInput} */ input) => [...renderReport(input).answerMd.matchAll(/^## (.*)$/gm)].map(([, title]) => title);
  assert.deepEqual(heads(small()), ['Answer', 'How sure is this?', 'More', 'What we did not find', 'The evidence', 'How this was made']);
  assert.deepEqual(heads(examples.conflict).slice(-3), ['Where sources disagree', 'The evidence', 'How this was made']);
});

test('every sentence ends with the numbers of its quotations, and one quotation has one number', () => {
  const { answerMd, citations } = renderReport(small());
  assert.match(part(answerMd, 'Answer'), /^It is so \[1\]\. And “so” \[1\]\[2\]\n/);
  assert.equal(part(answerMd, 'More'), 'It is also this [2]!', 'C3 rests on the words of C1');
  assert.deepEqual(citations, [
    { n: 1, title: 'Page P2', uri: 'https://p2.example/x', sourceId: 's-P2', quote: 'Quote of C2.', tool: 'web' },
    { n: 2, title: 'Page P1', uri: 'https://p1.example/x', sourceId: 's-P1', quote: 'Quote of C1.', date: '2024-05-06', kind: 'page', tool: 'web' },
  ]);
});

test('what was refused or cannot be traced back is not in the report', () => {
  const answer = [{ text: 'Hidden one.', claims: ['C4'] }, { text: 'Hidden two.', claims: ['C99'] }, { text: 'It is so.', claims: ['C2', 'C4'] }];
  const { answerMd } = renderReport(small({ answer }));
  assert.match(part(answerMd, 'Answer'), /^It is so \[1\]\./);
  assert.doesNotMatch(answerMd, /Hidden|Secret/);
});

test('the answer itself says what is missing, uncertain or disputed', () => {
  const conflicts = [{ slot: 'S1.1', groups: ['G1'], likely: 'open', sentence: '' }];
  assert.match(part(renderReport(small({ conflicts })).answerMd, 'Answer'),
    /\n\n\*\*Please note:\*\* We found nothing about “Third point”\. What we found about “Second point” is not certain\. The sources do not agree about “First point”\.$/);
  const sure = small();
  sure.coverage = sure.coverage.slice(0, 1);
  assert.doesNotMatch(renderReport(sure).answerMd, /Please note/);
});

test('without written sentences the statements stand there, and without statements it says so', () => {
  const text = part(renderReport(small({ answer: [], sections: [] })).answerMd, 'Answer');
  assert.match(text, /^This is what the sources say, without a summary of our own:\n\n- Statement C1 \[1\]\.\n- Statement C3 \[1\]\.\n/);
  const none = renderReport(small({ answer: [], sections: [], claims: [], groups: [], pages: [], coverage: [] }));
  assert.match(none.answerMd, /^## Answer\n\nWe did not find an answer\./);
  assert.doesNotMatch(none.answerMd, /The evidence|\|/);
  assert.deepEqual(none.citations, []);
});

test('what was not found is named with the searches that were tried for it', () => {
  assert.equal(part(renderReport(small()).answerMd, 'What we did not find'), '- **Third point:** We searched for “what”, “third”.');
  const input = small();
  input.run.searches = [];
  assert.match(renderReport(input).answerMd, /We did not get as far as searching for it\./);
  input.run.searches = Array.from({ length: 9 }, (_, i) => ({ query: `q${i}`, slots: [] }));
  assert.match(renderReport(input).answerMd, /“q5” and 3 more\./);
});

test('the table shows copies, a missing date and a withdrawn paper', () => {
  const input = small();
  input.pages[1].warning = 'withdrawn';
  input.pages[1].origin = 'P1';
  input.run.copies = { P1: ['https://www.reprint.example/1', 'https://www.reprint.example/2'] };
  const table = part(renderReport(input).answerMd, 'The evidence');
  assert.match(table, /\| news, no date, \*\*withdrawn\*\*\. Same text: p1\.example \|/);
  assert.match(table, /\| news, 6 May 2024\. Same text: p2\.example, reprint\.example \|/);
});

test('a disagreement names both sides, also when nobody knows the reason', () => {
  const group = { id: 'G3', slot: 'S1.1', lead: 'C2', claims: ['C2'], origins: 1, classes: ['press'], newest: null };
  const conflict = { slot: 'S1.1', groups: ['G1', 'G3'], likely: 'open', sentence: '' };
  const said = (/** @type {object} */ more) => part(renderReport(small({
    groups: [{ ...group, id: 'G1', lead: 'C1', claims: ['C1'] }, group], conflicts: [{ ...conflict, ...more }],
  })).answerMd, 'Where sources disagree');
  assert.equal(said({}), '- **First point:** Some say “Statement C1.” [2], others “Statement C2.” [1]. We could not find out why.');
  assert.equal(said({ sentence: 'They count differently.' }), '- **First point:** Some say “Statement C1.” [2], others “Statement C2.” [1]. They count differently.');
  assert.equal(said({ likely: 'other time', sentence: 'From different times.' }), '- **First point:** From different times [1][2].');
});

test('the last part tells how the run went', () => {
  const input = small();
  Object.assign(input.run, {
    sources: [{ tool: 'a', title: 'Papers', calls: 1, results: 1, problem: '', built: true }, { tool: 'b', title: 'Law', calls: 0, results: 0, problem: 'resting until 14:00', built: true }],
    dropped: ['the page does not say it', 'it is late', 'the page does not say it'], failed: [{ url: 'https://gone.example/a', why: 'not found' }],
  });
  const text = part(renderReport(input).answerMd, 'How this was made');
  assert.match(text, /\*\*Sources asked:\*\* Papers \(1 result\)\. The tools for these were built by AutoForge: Papers\n/);
  assert.match(text, /\*\*Sources with problems:\*\* Law: resting until 14:00\n/);
  assert.match(text, /\*\*Statements left out:\*\* 3, because the page does not say it \(2\) or because it is late \(1\)\n/);
  assert.match(text, /1 could not be read: \[gone\.example\]\(https:\/\/gone\.example\/a\) \(not found\)/);
});

test('programs get the same without Markdown', () => {
  assert.deepEqual(renderReport(small()).report, {
    claims: [{ text: 'Statement C1.', citations: [1, 2] }, { text: 'Statement C3.', citations: [2] }],
    points: [{ ask: 'First point', state: 'filled', why: 'Why S1.1.' }, { ask: 'Second point', state: 'thin', why: 'Why S1.2.' }, { ask: 'Third point', state: 'empty', why: 'Why S1.3.' }],
    open: ['Third point'], sources: [], modelCalls: 0, models: [],
  });
});

test('nothing that a page or a model wrote can change the form of the report', () => {
  const evil = '\n\n# Big\n- item | cell | ``` ` [x](https://evil.example) ![i](https://evil.example/i.png) <img src=x onerror=alert(1)> https://evil.example **b** &lt;b&gt; \\';
  const poison = (/** @type {any} */ value, /** @type {string} */ name = '') => {
    if (Array.isArray(value)) return value.map((item) => poison(item, name));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, poison(inner, key)]));
    return ['text', 'quote', 'title', 'ask', 'why', 'sentence', 'query', 'problem', 'warning', 'dropped', 'models', 'value', 'unit'].includes(name) && value !== ''
      ? `${value}${evil}` : value;
  };
  const shape = (/** @type {ReportInput} */ input) => {
    const tags = /** @type {string[]} */ ([]);
    const links = /** @type {string[]} */ ([]);
    const walk = (/** @type {any[]} */ nodes) => nodes.forEach((node) => {
      if (typeof node === 'string' || node.tag === 'code') return; // code is shown as code, and does nothing
      tags.push(node.tag);
      if (node.attrs?.href) links.push(node.attrs.href);
      walk(node.children);
    });
    walk(parseMarkdown(renderReport(input).answerMd));
    return { tags, links };
  };
  for (const input of [small(), examples.conflict, examples.good, examples.nothing]) assert.deepEqual(shape(poison(input)), shape(input));
});
