// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePaths } from '../../../src/core/paths.js';
import { importBuiltinWorkflows } from '../../../src/workflows/store.js';
import { validateWorkflow } from '../../../src/workflows/validate.js';
import { createWorld } from './helpers.js';

const DIR = resolvePaths({ env: {} }).builtinWorkflowsDir;
const files = fs.readdirSync(DIR).filter((file) => file.endsWith('.json'));

for (const file of files) {
  test(`${file} is valid`, () => {
    const definition = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
    assert.deepEqual(validateWorkflow(definition, { knownTools: ['kb.add'] }).errors, []);
    assert.equal(`${definition.id}.json`, file);
  });
}

/** @param {import('node:test').TestContext} t @param {Parameters<typeof createWorld>[1]} [deps] */
function setup(t, deps) {
  const world = createWorld(t, deps);
  const report = importBuiltinWorkflows(world.workflows, DIR);
  assert.deepEqual(report.failed, []);
  return world;
}

test('all built-ins are imported; only those without automatic triggers are enabled', (t) => {
  const { workflows } = setup(t);
  assert.deepEqual(workflows.list().map((w) => [w.id, w.enabled]).sort(), [
    ['daily-research-digest', false], ['idea-to-backlog', true], ['project-health-check', true],
  ]);
});

for (const approved of [true, false]) {
  test(`daily-research-digest, ${approved ? 'approved' : 'rejected'}`, async (t) => {
    const w = setup(t);
    /** @type {any[]} */
    const notes = [];
    w.tool('kb.add', (input) => (notes.push(input), { sourceId: 'src_1' }));
    w.engine.registerKind('research', async (_ctx, input) => ({ answerMd: `About: ${input.question}` }));
    w.workflows.setEnabled('daily-research-digest', true);
    const run = await w.engine.runToCompletion(w.workflows.start('daily-research-digest', { topic: 'heat pumps' }).id);
    assert.equal(run.status, 'waiting_human', JSON.stringify(run.error));
    assert.match(w.engine.listHumanTasks({ runId: run.id })[0].body ?? '', /^About: What is new and noteworthy about heat pumps/);
    const done = await w.answer(run.id, { approved });
    const output = /** @type {any} */ (done.output);
    assert.equal(output.approved, approved);
    assert.equal(output.sourceId, approved ? 'src_1' : undefined);
    assert.equal(notes.length, approved ? 1 : 0);
    if (approved) assert.equal(notes[0].text, output.digest);
  });
}

test('project-health-check runs the real test runner and reports a failure as data', async (t) => {
  const w = setup(t);
  w.llm.on({ purpose: 'workflow.summary' }, 'One test failed.');
  fs.writeFileSync(path.join(w.dir, 'sum.test.js'), "require('node:test')('adds up', () => { throw new Error('off by one'); });\n");
  const run = await w.engine.runToCompletion(w.workflows.start('project-health-check', { projectSlug: 'demo' }).id);
  assert.deepEqual(run.output, { project: 'demo', exitCode: 1, summary: 'One test failed.' });
  assert.match(w.llm.calls[0].messages[1].content, /off by one/);
  const missing = await w.engine.runToCompletion(w.workflows.start('project-health-check', { projectSlug: 'nope' }).id);
  assert.equal(/** @type {any} */ (missing.output).error, 'Not found: project nope');
});

test('idea-to-backlog returns the request text of the chosen idea', async (t) => {
  const w = setup(t);
  const ideas = [1, 2, 3].map((n) => ({ title: `Idea ${n}`, request: `Build useful thing number ${n}.` }));
  w.llm.on({ purpose: 'workflow.propose' }, JSON.stringify({ ideas }));
  const run = await w.engine.runToCompletion(w.workflows.start('idea-to-backlog', { theme: 'gardening' }).id);
  const [task] = w.engine.listHumanTasks({ runId: run.id });
  assert.deepEqual(task.options?.map((o) => o.label), ['Idea 1', 'Idea 2', 'Idea 3']);
  const done = await w.answer(run.id, { value: ideas[1].request });
  assert.equal(done.output, 'Build useful thing number 2.');
});
