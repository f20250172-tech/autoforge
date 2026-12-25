// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ConflictError, NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { createWorkflowStore, importBuiltinWorkflows } from '../../../src/workflows/store.js';
import { START, createWorld } from './helpers.js';

const steps = [{ id: 'a', type: 'wait', ms: 0 }];

test('save inserts, replaces and keeps what is not given', (t) => {
  const { workflows, clock, define } = createWorld(t);
  const first = workflows.save(define(steps), { origin: { builtIn: true }, enabled: false });
  assert.deepEqual(first, {
    id: 'flow', name: 'Flow', definition: define(steps), enabled: false, origin: { builtIn: true }, createdAt: START, updatedAt: START,
  });
  clock.advance(10);
  const second = workflows.save({ ...define(steps), name: 'Renamed' });
  assert.deepEqual([second.name, second.enabled, second.origin, second.createdAt, second.updatedAt], ['Renamed', false, { builtIn: true }, START, START + 10]);
  assert.equal(workflows.save(define(steps), { enabled: true }).enabled, true);
  workflows.save({ ...define(steps), id: 'another', name: 'a' });
  assert.deepEqual(workflows.list().map((r) => r.id), ['another', 'flow']);
  workflows.remove('flow');
  assert.equal(workflows.get('flow'), undefined);
  assert.throws(() => workflows.remove('flow'), NotFoundError);
  assert.throws(() => workflows.setEnabled('flow', true), NotFoundError);
});

test('save refuses an invalid definition and leaves the stored one alone', (t) => {
  const { workflows, define } = createWorld(t);
  workflows.save(define(steps));
  assert.throws(() => workflows.save(define([{ id: 'a', type: 'llm' }])), (err) => {
    assert.ok(err instanceof ValidationError);
    assert.match(err.message, /steps\.0\.prompt/);
    assert.equal(err.errors[0].path, 'steps.0.prompt');
    return true;
  });
  assert.deepEqual(workflows.get('flow')?.definition.steps, steps);
});

test('tool names are checked against the current registry or list', (t) => {
  const { db, clock, engine, tools, tool, define } = createWorld(t);
  const definition = define([{ id: 'a', type: 'tool', tool: 't.new' }]);
  const store = createWorkflowStore({ db, clock, engine, getTools: () => tools });
  assert.equal(store.validate(definition).errors[0].path, 'steps.0.tool');
  tool('t.new', () => 1);
  assert.equal(store.validate(definition).ok, true);
  for (const list of [['t.new'], tools.list()]) {
    assert.equal(createWorkflowStore({ db, clock, engine, getTools: () => list }).validate(definition).ok, true);
  }
});

test('start checks the input, fills in defaults and creates the run', (t) => {
  const { workflows, define } = createWorld(t);
  workflows.save(define(steps, { inputs: { type: 'object', required: ['q'], properties: { q: { type: 'string' }, n: { type: 'number', default: 3 } } } }));
  const run = workflows.start('flow', { q: 'x' }, { trigger: 'cli', ignoreWindow: true, priority: 7 });
  assert.deepEqual(
    [run.kind, run.title, run.status, run.input, run.workflowId, run.trigger, run.ignoreWindow, run.priority],
    ['workflow', 'Flow', 'queued', { workflowId: 'flow', input: { q: 'x', n: 3 } }, 'flow', 'cli', true, 7],
  );
  assert.throws(() => workflows.start('flow'), ValidationError);
  assert.throws(() => workflows.start('flow', { q: 1 }), /q: expected string/);
  assert.throws(() => workflows.start('nope'), NotFoundError);
  workflows.setEnabled('flow', false);
  assert.throws(() => workflows.start('flow', { q: 'x' }), ConflictError);
  workflows.save(define(steps), { enabled: true });
  assert.equal(workflows.start('flow').trigger, 'manual');
  for (const input of ['text', 5, [1]]) assert.throws(() => workflows.start('flow', input), /must be an object/);
});

test('a webhook without a secret cannot start powerful steps', (t) => {
  const { workflows, define } = createWorld(t);
  const hook = { type: 'webhook', path: 'go' };
  const shell = { id: 's', type: 'shell', cmd: 'node' };
  /** @type {any[][]} */
  const powerful = [
    [shell], [{ id: 't', type: 'tool', tool: 'fs.list' }], [{ id: 'a', type: 'agent', goal: 'x' }],
    [{ id: 'b', type: 'build', request: 'x' }], [{ id: 'w', type: 'workflow', workflow: 'other' }],
    [{ id: 'f', type: 'foreach', items: [1], steps: [...steps, { id: 'i', type: 'branch', condition: { eq: [1, 1] }, then: steps.map((s) => ({ ...s, id: 'n' })), else: [shell] }] }],
  ];
  for (const list of powerful) {
    const open = define(list, { triggers: [{ type: 'manual' }, { ...hook, path: 'safe', secretRef: 'k' }, hook] });
    assert.equal(workflows.validate(open).ok, true, JSON.stringify(workflows.validate(open).errors));
    for (const options of [undefined, { enabled: true }]) {
      assert.throws(() => workflows.save(open, options), (err) => {
        assert.ok(err instanceof ValidationError);
        assert.match(err.message, /cannot be switched on.*webhook "go" has no secret/);
        assert.equal(err.errors[0].path, 'triggers.2.secretRef');
        return true;
      });
    }
    assert.equal(workflows.get('flow'), undefined);
    assert.equal(workflows.save(open, { enabled: false }).enabled, false);
    assert.throws(() => workflows.setEnabled('flow', true), ValidationError);
    assert.equal(workflows.get('flow')?.enabled, false);
    workflows.save(define(list, { triggers: [{ ...hook, secretRef: 'k' }] }));
    workflows.setEnabled('flow', true);
    assert.throws(() => workflows.save(open), ValidationError, 'an edit cannot remove the secret of a live webhook');
    workflows.remove('flow');
  }
  assert.equal(workflows.save(define(steps, { triggers: [hook] })).enabled, true, 'harmless steps need no secret');
});

test('importing built-ins never overwrites, disables automatic ones and survives bad files', (t) => {
  const { workflows, define, dir } = createWorld(t);
  const source = path.join(dir, 'defs');
  assert.deepEqual(importBuiltinWorkflows(workflows, source), { imported: [], skipped: [], failed: [] });
  fs.mkdirSync(source);
  /** @param {string} file @param {unknown} value */
  const write = (file, value) => fs.writeFileSync(path.join(source, file), typeof value === 'string' ? value : JSON.stringify(value));
  write('a.json', `\uFEFF${JSON.stringify({ ...define(steps), id: 'manual-one', triggers: [{ type: 'manual' }] })}`);
  write('b.json', { ...define(steps), id: 'timed-one', triggers: [{ type: 'schedule', cron: '0 9 * * *' }] });
  write('c.json', '{ broken');
  write('d.json', { ...define([]), id: 'invalid-one' });
  write('e.json', 'null');
  write('readme.txt', 'ignored');
  workflows.save({ ...define(steps), id: 'manual-one', name: 'Edited by a person' });
  const report = importBuiltinWorkflows(workflows, source);
  assert.deepEqual([report.imported, report.skipped], [['timed-one'], ['manual-one']]);
  assert.deepEqual(report.failed.map((f) => f.file), ['c.json', 'd.json', 'e.json']);
  assert.equal(workflows.get('manual-one')?.name, 'Edited by a person');
  assert.deepEqual([workflows.get('timed-one')?.enabled, workflows.get('timed-one')?.origin], [false, { builtIn: true }]);
  workflows.setEnabled('timed-one', true);
  importBuiltinWorkflows(workflows, source);
  assert.equal(workflows.get('timed-one')?.enabled, true, 'the decision of a person is kept');
});
