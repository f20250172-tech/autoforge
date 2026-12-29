import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { newBudget } from '../../../../src/research/deep/budget.js';
import { LANGUAGES, phrasesOf } from '../../../../src/research/deep/phrases.js';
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

test('"as quoted" stands alone: beside another wording of the same quotation it says nothing', () => {
  const input = small();
  const [first, ...others] = input.claims;
  const rest = others.map((claim) => ({ ...claim, quote: `Quote of ${claim.id}.` }));
  const twin = { ...first, id: 'C9', text: 'It says so in other words.' };
  const groups = input.groups.map((group) =>
    (group.claims.includes('C1') ? { ...group, claims: ['C1', 'C9'] } : group));
  const same = { ...first, text: first.quote };
  const cells = (/** @type {any[]} */ claims) => renderReport({ ...input, groups, claims }).answerMd
    .split('\n').filter((line) => line.includes('“Quote of C1.”')).map((line) => line.split(' | ')[1]);
  assert.deepEqual(cells([same, ...rest]), ['(as quoted)']);
  assert.deepEqual(cells([same, ...rest, twin]), ['It says so in other words.']);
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

/** @param {string} tool @param {object} [more] */
const use = (tool, more = {}) =>
  ({ tool, title: `The ${tool}`, calls: 1, results: 0, problem: '', built: false, ...more });

test('when nothing could be asked, the report says "could not search" and not "found nothing"', () => {
  const nothing = (/** @type {any[]} */ sources) => {
    const empty = { slot: 'S1.1', state: 'empty', why: 'Nothing was found.', groups: [], key: true, claims: 0,
      origins: 0 };
    const input = small({ answer: [], sections: [], claims: [], groups: [], pages: [], coverage: [empty] });
    input.run.sources = sources;
    const { answerMd, report } = renderReport(input);
    return { answer: part(answerMd, 'Answer'), missing: part(answerMd, 'What we did not find'), report };
  };
  const down = use('web', { problem: 'could not be used: No search engine answered' });
  // The reader of pages and the own collection were not asked to search the web.
  const idle = [use('builtin.page'), use('builtin.base')];
  const all = nothing([down, use('code', { calls: 0, problem: 'rests until 06:32 UTC' }), ...idle]);
  assert.match(all.answer,
    /^We could not search: there was no answer from The web and The code\. So this does not mean/);
  assert.doesNotMatch(all.answer, /did not find/);
  assert.equal(all.missing, '- **First point:** We could not search for it, because no source answered.');
  assert.equal(all.report.points[0].why, 'We could not search for it, because no source answered.');

  const some = nothing([down, use('code'), ...idle]);
  assert.match(some.answer,
    /^We did not find an answer\..* We could not search everywhere: there was no answer from The web, so there may/);
  assert.equal(some.missing,
    '- **First point:** We searched for “what”, “first”. There was no answer from The web.');

  const none = nothing([use('web'), use('code'), ...idle]);
  assert.match(none.answer, /^We did not find an answer\./);
  assert.doesNotMatch(none.answer, /could not search/);
});

test('an answer with a gap says as well which source could not be asked', () => {
  const input = small();
  input.run.sources = [use('web', { problem: 'could not be used' }), use('code', { results: 3 })];
  assert.match(part(renderReport(input).answerMd, 'Answer'),
    /found nothing about “Third point”.*no answer from The web/);
  input.coverage = input.coverage.slice(0, 2);
  assert.doesNotMatch(part(renderReport(input).answerMd, 'Answer'), /The web/, 'nothing is missing');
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
    sources: [{ tool: 'a', title: 'Papers', calls: 1, results: 1, problem: '', built: true }, { tool: 'b', title: 'Law', calls: 0, results: 0, problem: 'could not be used: no key', built: true }],
    dropped: ['the page does not say it', 'it is late', 'the page does not say it'], failed: [{ url: 'https://gone.example/a', why: 'not found' }],
  });
  const text = part(renderReport(input).answerMd, 'How this was made');
  assert.match(text, /\*\*Sources asked:\*\* Papers \(1 result\)\. The tools for these were built by AutoForge: Papers\n/);
  assert.match(text, /\*\*Sources with problems:\*\* Law: could not be used: no key\n/);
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

test('the whole frame of a report exists in every language', () => {
  const shape = (/** @type {any} */ value) => {
    if (typeof value !== 'object') return typeof value;
    return Array.isArray(value) ? value.map(shape)
      : Object.fromEntries(Object.entries(value).map(([key, one]) => [key, shape(one)]));
  };
  for (const phrases of Object.values(LANGUAGES)) {
    // English is what is stored, so the other languages need words for more of it.
    const own = { stored: {}, tools: {}, problems: [] };
    assert.deepEqual({ ...shape(phrases), ...own }, { ...shape(phrasesOf('en')), ...own });
  }
  const conflicts = [{ slot: 'S1.1', groups: ['G1'], likely: 'open', sentence: '' }];
  const { answerMd } = renderReport(small({ conflicts }), phrasesOf('de'));
  assert.deepEqual([...answerMd.matchAll(/^## (.*)$/gm)].map(([, title]) => title), [
    'Antwort', 'Wie sicher ist das?', 'More', 'Wo die Quellen sich widersprechen', 'Was wir nicht gefunden haben',
    'Die Belege', 'Wie dieser Bericht entstand',
  ]);
  assert.match(answerMd, /\*\*Bitte beachten:\*\* Nichts gefunden haben wir zu “Third point”\./);
  assert.match(answerMd, /Neueste Quelle: 6\. Mai 2024\. \[1\]\[2\]/);
  assert.match(answerMd, /\| Nr\. \| Was es sagt \| Wort für Wort \| Quelle \| Art und Datum \|/);
  assert.match(answerMd, /\| Nachrichten, 6\. Mai 2024 \|/);
});

test('a quoted row is shown with the names of its columns, and programs get it as the page has it', () => {
  const input = small();
  Object.assign(input.claims[0], { quote: 'Town | People [...] Lohm | 3,677', shown: 'Town: Lohm; People: 3,677' });
  const { answerMd, citations } = renderReport(input);
  assert.match(part(answerMd, 'The evidence'), /\| “Town: Lohm; People: 3,677” \|/);
  assert.equal(citations[1].quote, 'Town | People [...] Lohm | 3,677');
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

test('a date in the form of a program is written as a person writes it, and nothing that only looks like one', () => {
  const said = (/** @type {string} */ question, /** @type {string} */ text) => {
    const input = small({ answer: [{ text, claims: ['C1'] }] });
    input.brief.question = question;
    return part(renderReport(input, phrasesOf('en')).answerMd, 'Answer').split(' [1]')[0];
  };
  assert.equal(said('Seit wann gibt es die neueste Version?', 'Die Version 2.2.0 gibt es seit dem 2026-11-24.'),
    'Die Version 2.2.0 gibt es seit dem 24. November 2026');
  assert.equal(said('When was moss changed?', 'It was changed on 2026-11-04.'), 'It was changed on 4 November 2026');
  assert.equal(said('When was moss changed?', 'Moss-4o-2024-08-06 and 2024-13-06 stay.'),
    'Moss-4o-2024-08-06 and 2024-13-06 stay');
  assert.equal(said('Quand la mousse a-t-elle été modifiée dans la ville ?', 'La mousse date du 2026-11-24.'),
    'La mousse date du 2026-11-24');
});

test('pages that could not be read are no "nothing found"', () => {
  const failed = ['a', 'b'].map((name) => ({ url: `https://${name}.example/`, why: 'the site did not answer' }));
  const run = { ...small().run, failed };
  const none = { answer: [], sections: [], claims: [], groups: [], coverage: small().coverage.slice(2) };
  const answer = (/** @type {object} */ more) => part(renderReport(small({ run, ...more })).answerMd, 'Answer');
  assert.match(answer({ ...none, pages: [] }),
    /^We could not read what we found: none of the 2 pages .* does not mean that there is no answer/);
  assert.match(answer(none), /^We did not find an answer\. .* 2 pages that the search gave us could not be read/);
  assert.match(answer({}), /We found nothing about “Third point”\. 2 pages that the search gave us could not be read/);
  assert.match(part(renderReport(small({ run })).answerMd, 'What we did not find'),
    /“third”\. 2 pages from these searches could not be read/);
  // Where nothing is missing it is of no interest, and it stands in the last part.
  assert.doesNotMatch(answer({ coverage: small().coverage.slice(0, 2) }), /could not be read/);
  // One that was read from another address in the end is not lost.
  const again = [{ url: 'https://p1.example/x', why: 'it has hardly any text' }];
  assert.doesNotMatch(answer({ run: { ...run, failed: again } }), /could not be read/);
});

test('a question for the better choice gets the facts, and is told that they are no judgement', () => {
  const question = 'Which is the better choice?';
  const brief = { ...small().brief, question };
  const answer = (/** @type {object} */ more = {}) => part(renderReport(small({ brief, ...more })).answerMd, 'Answer');
  assert.match(answer(),
    /\n\nThe sources we found do not decide which is the better choice\. [^\n]*\n\n\*\*Please note/);
  const claims = small().claims.map((claim) => ({ ...claim, text: 'The authors recommend the smaller one.' }));
  assert.match(answer({ claims }), /\n\nThis report makes no choice of its own/);
  assert.doesNotMatch(part(renderReport(small()).answerMd, 'Answer'), /choice/);
});

test('of a point with several parts the missing ones are named, and the rest is not called uncertain', () => {
  const [first, second, third] = small().coverage;
  const coverage = [first, { ...second, lacks: { parts: ['number of stars'], isSure: true } }, third];
  const { answerMd } = renderReport(small({ coverage }));
  assert.match(part(answerMd, 'Answer'), /We found nothing about “Third point” and “number of stars”\.$/);
  assert.match(part(answerMd, 'What we did not find'), /- \*\*number of stars:\*\* We searched for/);
});

test('two answers of one page are no disagreement of sources', () => {
  const conflicts = [{ slot: 'S1.1', groups: ['G1'], likely: 'one page', sentence: 'One page gives two answers.' }];
  const { answerMd } = renderReport(small({ conflicts }));
  assert.doesNotMatch(answerMd, /do not agree|Some say/);
  assert.match(part(answerMd, 'How sure is this?'),
    /First point:\*\* Why S1\.1\. But one page gives more than one answer, see below\./);
});

test('names that the language model suggested are listed with what became of them', () => {
  const suggested = [{ name: 'bull[x](y)', state: 'used' }, { name: 'kue', state: 'nothing found' }];
  const run = { ...small().run, suggested };
  const made = part(renderReport(small({ run })).answerMd, 'How this was made');
  assert.match(made,
    /\*\*Names that the language model suggested:\*\* bull.* \(its page was read\), kue \(nothing was found\)$/);
  assert.doesNotMatch(made, /\[x\]\(y\)/);
});

test('beside a statement without a short answer all sides are whole sentences', () => {
  const conflicts = [{ slot: 'S1.1', groups: ['G1', 'G2'], likely: 'open', sentence: '' }];
  const lines = (/** @type {object[]} */ values) => {
    const claims = small().claims.map((claim, i) => ({ ...claim, text: `Text ${claim.id}.`, ...values[i] }));
    return part(renderReport(small({ claims, conflicts })).answerMd, 'Where sources disagree');
  };
  assert.match(lines([{ value: 'yes' }, {}, { value: 'no' }]), /Some say yes \[\d\](?:\[\d\])?, others no \[\d\]\./);
  assert.match(lines([{ value: 'yes' }, {}, {}]), /Some say “Text C1\.” \[.*\], others “Text C3\.” \[/);
});

test('no tool has its English name anywhere in a German report', () => {
  const titles = Object.keys(LANGUAGES.de.tools);
  const { brief, run } = small();
  const sources = titles.map((title, i) => ({ tool: `t${i}`, title, calls: 1, results: i % 2, built: true, skipped: i % 3,
    problem: i % 4 === 0 ? 'did not answer in time' : '' }));
  const { answerMd } = renderReport(small({
    brief: { ...brief, question: 'Wie hoch ist der Turm, und wer hat ihn gebaut?' }, run: { ...run, sources } }));
  assert.match(answerMd, /Die Werkzeuge für diese hat AutoForge gebaut: /);
  assert.deepEqual(titles.filter((title) => answerMd.includes(title)), []);
});
