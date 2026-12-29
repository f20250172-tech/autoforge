// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { describeCondition, describeCron, describeSteps, describeTriggers, startsByItself } from '../../../ui/workflow-text.js';

test('explains common schedules and never guesses the rest', () => {
  const cases = {
    '0 9 * * *': 'Every day at 09:00', '30 8 * * 1-5': 'Mon–Fri at 08:30', '0 9 * * mon,wed': 'Mon, Wed at 09:00',
    '0 9,17 * * *': 'Every day at 09:00 and 17:00', '*/15 * * * *': 'Every 15 minutes', '0 * * * *': 'Every hour',
    '5 */6 * * *': 'Every 6 hours', '0 7 1 * *': 'Every month on day 1 at 07:00', '0 9 * * 7': 'Sun at 09:00',
    '0 9 1 1 *': 'On the schedule "0 9 1 1 *"', '0 9 13 * 5': 'On the schedule "0 9 13 * 5"', nonsense: 'On the schedule "nonsense"',
    '1-5 * * * *': 'On the schedule "1-5 * * * *"', '0 9 * * 1-3-5': 'On the schedule "0 9 * * 1-3-5"',
  };
  for (const [cron, words] of Object.entries(cases)) assert.equal(describeCron(cron), words);
});

test('explains triggers', () => {
  assert.equal(describeTriggers({}), 'When you press Run');
  assert.equal(describeTriggers({ triggers: [{ type: 'manual' }, { type: 'schedule', cron: '0 9 * * *' }] }), 'Every day at 09:00');
  assert.equal(startsByItself({ triggers: [{ type: 'manual' }] }), false);
  assert.equal(startsByItself({ triggers: [{ type: 'webhook', path: 'x' }] }), true);
});

test('explains conditions without template syntax', () => {
  assert.equal(describeCondition({ eq: ['{{ steps.review.output.approved }}', true] }), 'review › approved is yes');
  assert.equal(describeCondition({ and: [{ exists: '{{ inputs.a }}' }, { not: { gt: ['{{ vars.n }}', 3] } }] }), 'a exists and not (n is greater than 3)');
});

test('explains the workflows that ship with AutoForge', () => {
  const dir = new URL('../../../workflows/', import.meta.url);
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const definition = JSON.parse(fs.readFileSync(new URL(file, dir), 'utf8'));
    const steps = describeSteps(definition);
    assert.equal(steps.length, definition.steps.length);
    for (const step of steps) assert.ok(step.title && step.text && !/Unknown|undefined/.test(step.text), JSON.stringify(step));
  }
});

test('placeholders are shown as names', () => {
  const [step] = describeSteps({ steps: [{ id: 'a', type: 'research', question: 'News on {{ inputs.topic }}, {{ now }}?' }] });
  assert.equal(step.text, 'Researches: News on ‹topic›, ‹now›?');
});

test('a deep research says so and how much work it may be, before somebody switches the workflow on', () => {
  const texts = describeSteps({ steps: ['small', undefined].map((size, i) => ({ id: `a${i}`, type: 'research', question: 'Moss?', depth: 'deep', size })) }).map(({ text }) => text);
  assert.deepEqual(texts, ['Researches deeply (size small): Moss?', 'Researches deeply (size medium): Moss?']);
});

test('nested steps are kept, and damaged definitions do not throw', () => {
  const [branch] = describeSteps({ steps: [{ id: 'b', type: 'branch', condition: { truthy: 'x' }, then: [{ id: 't', type: 'wait', ms: 60_000 }], else: [{ id: 'e', type: 'set', values: { a: 1 } }] }] });
  assert.deepEqual(branch.groups.map((g) => [g.label, g.steps[0].text]), [['Then', 'Waits 1 min'], ['Otherwise', 'Remembers a']]);
  for (const bad of [null, {}, { steps: 4 }, { steps: [null, 1, {}, { type: 'human' }, { type: 'foreach' }, { type: 'branch' }, { type: 'constructor' }] }]) {
    assert.ok(Array.isArray(describeSteps(bad)));
  }
  let deep = /** @type {any} */ ({ id: 'x', type: 'wait', ms: 1 });
  for (let i = 0; i < 5000; i++) deep = { id: 'x', type: 'foreach', items: [], steps: [deep] };
  assert.equal(describeSteps({ steps: [deep] }).length, 1);
});
