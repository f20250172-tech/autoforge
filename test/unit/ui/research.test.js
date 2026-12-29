// @ts-check
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { EVIDENCE_HEAD, markNumbers, splitMarks } from '../../../ui/components/citations.js';
import { progressFacts, researchHref } from '../../../ui/components/research-run.js';
import { buildHint, sourceView } from '../../../ui/components/research-tools.js';
import { deepOutput, makeSource, restingTool, usedUpTool } from '../../helpers/deep-research-fixture.js';
import { makeRoadmapItem } from '../../helpers/mock-dashboard-api.js';

/** @param {string} markdown @param {...number} known */
const marks = (markdown, ...known) => splitMarks(markNumbers(markdown, new Set(known)));

test('only our own numbers become marks, not what stands on a page', () => {
  assert.deepEqual(marks('It is so [1][2]. And more [12].', 1, 2, 12), ['It is so ', 1, 2, '. And more ', 12, '.']);
  assert.deepEqual(marks('A page says \\[1\\] and `x`', 1), ['A page says \\[1\\] and `x`']);
  assert.deepEqual(marks('A backslash \\\\[1]', 1), ['A backslash \\\\', 1]);
  assert.deepEqual(marks('No source [3], a link [1](https://a.example), a list [1234]', 1), ['No source [3], a link [1](https://a.example), a list [1234]']);
  assert.deepEqual(marks('Planted \uE0001\uE001 here', 1), ['Planted 1 here'], 'the signs around a number cannot come from outside');
});

test('the page knows the table with the quotations as the report writes it', () => {
  const report = readFileSync(new URL('../research/deep/examples/good.md', import.meta.url), 'utf8');
  assert.ok(report.includes(`| ${EVIDENCE_HEAD.join(' | ')} |`), 'src/research/deep/report.js and ui/components/citations.js name the same columns');
});

test('the numbers of a research say what is known so far, and at the end what was answered', () => {
  const calls = { used: 4, most: 40 };
  assert.deepEqual(progressFacts(null), [], 'a research that is not deep has no plan');
  assert.deepEqual(progressFacts({ pagesRead: 0, points: null, calls }), [
    ['Pages read', '0'], ['Points with something found', 'Not planned yet'], ['Questions to the language model', '4 of at most 40'],
  ]);
  assert.deepEqual(progressFacts({ pagesRead: 2, points: { asked: 3, found: 1 }, calls })[1], ['Points with something found', '1 of 3']);
  assert.deepEqual(progressFacts({ pagesRead: 6, points: { asked: 3, found: 3 }, calls }, deepOutput('').report)[1], ['Points answered', '2 of 3 (1 not certain)'], 'the report knows better');
  assert.equal(researchHref('run 1'), '#/research?run=run+1');
});

test('a source says who made it, what it has done and why it rests', () => {
  const now = Date.now();
  assert.deepEqual(sourceView(makeSource('web', { calls: 55, callsToday: 1, results: 238, claims: 1 }), now), {
    badge: { label: 'Ready', tone: 'ok' }, about: 'Part of AutoForge, searches for pages', numbers: '1 request today · 238 results so far · 1 statement used in reports', rest: '',
  });
  assert.equal(sourceView(makeSource('page', { role: 'research.read', does: 'reads pages', calls: 1, results: 1 }), now).numbers, '0 requests today · 1 page so far');
  assert.equal(sourceView(makeSource('new'), now).numbers, 'Not used yet', 'and not three times nothing');
  const resting = sourceView(restingTool('It fell over.'), now);
  assert.deepEqual([resting.badge.label, resting.about], ['Resting', 'Built by AutoForge, searches for pages']);
  assert.match(resting.rest, /^Rests until .+\. It failed 3 times in a row\. Last problem: It fell over\.$/);
  assert.match(sourceView(usedUpTool(), now).numbers, /^20 of 20 requests today/);
});

test('the hint about tools that can be built fits what is there', () => {
  const roadmap = (/** @type {string[]} */ ...states) => ({ installed: states.filter((s) => s === 'installed').length, total: states.length, items: states.map((s, i) => makeRoadmapItem(`t${i}`, s)) });
  const own = [makeSource('web')];
  const built = [...own, restingTool('')];
  assert.equal(buildHint(own, undefined), null, 'this installation has no such roadmap');
  assert.equal(buildHint(own, roadmap('not started', 'not started'))?.title, 'AutoForge can build search tools for you.');
  assert.equal(buildHint(own, roadmap('building', 'waiting'))?.title, 'AutoForge is building search tools for you.');
  assert.deepEqual(buildHint(built, roadmap('installed', 'given up')), { title: 'AutoForge can build more search tools for you.', text: '1 of 2 tools installed.' });
  assert.equal(buildHint(built, roadmap('installed', 'installed')), null);
});
