// @ts-check
/** What happens to a plan that cannot be carried out. Only the model is scripted. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COUNTER_TEST, PLAN, fileAnswer, script, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 180_000 };
const REQUEST = 'Build a click counter web app with a JSON API over HTTP.';
/** @param {ReturnType<typeof setup>} world */
const start = ({ engine }) => engine.createRun({ kind: 'build', title: 'Counter', input: { request: REQUEST, mode: 'scratch' } }).id;

test('a plan that made the build crash is not kept: the retry asks for a new one and starts with a clean folder', TIMEOUT, async (t) => {
  const world = setup(t);
  const { llm, engine } = world;
  // The first test makes a folder where the plan has a file, so that this file cannot be written.
  const inTheWay = `${COUNTER_TEST}\nimport fs from 'node:fs';\nfs.mkdirSync(new URL('../src/app.js/', import.meta.url), { recursive: true });`;
  llm.on({ purpose: 'build.test', match: /path: test\/counter\.test\.js/ }, () => fileAnswer('test/counter.test.js', inTheWay), 1);
  llm.on({ purpose: 'build.plan' }, () => JSON.stringify({ ...PLAN, overview: `The first plan. ${PLAN.overview}` }), 1);
  script(llm);
  const id = start(world);
  const failed = await engine.runToCompletion(id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error?.message ?? '', /could not be written as they were planned \(EISDIR.*Retry the build: it then asks for a new plan/s);

  engine.retryRun(id);
  const done = await engine.runToCompletion(id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.equal(fs.statSync(path.join(output.projectDir, 'src/app.js')).isFile(), true);
  const plans = llm.callsMatching({ purpose: 'build.plan' });
  assert.equal(plans.length, 2);
  assert.match(plans[1].messages[1].content, /<problems_in_your_previous_plan>\n- The plan was accepted, but it could not be carried out: EISDIR/);
  assert.equal(llm.callsMatching({ purpose: 'build.spec' }).length, 1, 'what does not rest on the plan is kept');
  assert.equal(world.services.projects.list().length, 1);
});

test('a build that failed for another reason keeps its plan and what is written', TIMEOUT, async (t) => {
  const world = setup(t);
  const { llm, engine } = world;
  llm.fail({ purpose: 'build.source', match: /path: src\/app\.js/ }, Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }), 1);
  script(llm);
  const id = start(world);
  assert.equal((await engine.runToCompletion(id)).status, 'failed');
  engine.retryRun(id);
  const done = await engine.runToCompletion(id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.equal(llm.callsMatching({ purpose: 'build.plan' }).length, 1);
  assert.equal(llm.callsMatching({ purpose: 'build.source', match: /path: src\/counter\.js/ }).length, 1);
});
