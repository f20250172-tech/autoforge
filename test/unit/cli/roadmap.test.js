// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../../src/app.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { installCapability, writeRoadmap } from '../../helpers/roadmap.js';
import { useCli } from './helpers.js';

const TIMEOUT = { timeout: 60_000 };

/**
 * An app whose builder is a stand-in: the real one does not matter here, only what a build answers.
 * @param {(app: import('../../../src/app.js').App, input: any) => unknown} build
 * @returns {import('../../../src/cli/context.js').CliDeps}
 */
function withBuilder(build) {
  return {
    async createApp(options) {
      const app = await createApp({ ...options, llm: createMockLlm() });
      app.services.engine.registerKind('build', async (_ctx, input) => build(app, input));
      return app;
    },
  };
}

test('list and status say how far a roadmap is', TIMEOUT, async (t) => {
  const cli = useCli(t);
  assert.match((await cli.forge(['roadmap', 'list'])).out, /no roadmap/i);
  writeRoadmap(cli.root);
  await cli.withApp(({ services }) => installCapability(services.db, 'two-tool'));
  const { out } = await cli.forge(['roadmap', 'list']);
  assert.match(out, /tools +Tools of tools +1 of 3/);
  const status = await cli.forge(['roadmap', 'status', 'tools']);
  assert.equal(status.code, 0);
  assert.match(
    status.out,
    /^Tools of tools: 1 of 3 tools installed\n\n {2}one +not started\n {2}two +installed\n {2}three +not started\n/,
  );
  assert.match(status.out, /forge roadmap start tools/);
  const { json } = await cli.forgeJson(['roadmap', 'status', 'tools']);
  assert.deepEqual([json.roadmap.installed, json.roadmap.items[1].state], [1, 'installed']);
  assert.equal((await cli.forgeJson(['roadmap', 'list'])).json.roadmaps[0].name, 'tools');
});

test('every state is one line that a person understands', TIMEOUT, async (t) => {
  const cli = useCli(t);
  writeRoadmap(cli.root, { items: ['a', 'b', 'c', 'd', 'e'] });
  await cli.forge(['roadmap', 'start', 'tools']);
  const at = new Date(2099, 0, 5, 4, 12).getTime();
  await cli.withApp(({ services: { backlog, engine } }) => {
    const update = /** @type {import('../../../src/scheduler/backlog.js').Backlog['update']} */ (backlog.update);
    const [a, b, c, d] = backlog.list();
    update(a.id, { attempts: 1, notBefore: at, note: 'A check did not pass: shows the date.' });
    update(b.id, { attempts: 3, status: 'failed', note: 'No model answered.' });
    update(c.id, { attempts: 1, status: 'skipped', note: 'A person cancelled its build.' });
    update(d.id, { attempts: 1, status: 'started', runId: engine.createRun({ kind: 'build', title: 'd' }).id });
  });
  const { out } = await cli.forge(['roadmap', 'status', 'tools']);
  assert.match(
    out,
    /^ {2}a +waiting until 2099-01-05 04:12 \(attempt 2 of 3\)\. Last time: A check did not pass: shows the date\.$/m,
  );
  assert.match(out, /^ {2}b +given up: No model answered\.$/m);
  assert.match(out, /^ {2}c +skipped: A person cancelled its build\.$/m);
  assert.match(out, /^ {2}d +building \(attempt 1 of 3\)$/m);
  assert.match(out, /^ {2}e +waiting for its turn \(attempt 1 of 3\)$/m);
  assert.match(out, /forge roadmap retry tools b/);
  assert.match(out, /forge roadmap start tools/, 'c was skipped and can be put back');
  assert.match(out, /forge start/, 'nobody works on it');
});

test('start, stop and retry change what waits, and show the result', TIMEOUT, async (t) => {
  const cli = useCli(t);
  writeRoadmap(cli.root, { items: ['one', 'two'] });
  assert.match(
    (await cli.forge(['roadmap', 'start', 'tools'])).out,
    /one +waiting for its turn[\s\S]*two +waiting for its turn/,
  );
  const stopped = (await cli.forge(['roadmap', 'stop', 'tools'])).out;
  assert.match(stopped, /one +skipped[\s\S]*two +skipped/);
  assert.doesNotMatch(stopped, /roadmap retry|forge start/, 'nothing was given up, and nothing waits');
  const { json } = await cli.forgeJson(['roadmap', 'retry', 'tools', 'two']);
  assert.deepEqual(
    json.roadmap.items.map((/** @type {any} */ i) => i.state),
    ['skipped', 'waiting'],
  );
});

test('names that do not exist are answered with the closest one', TIMEOUT, async (t) => {
  const cli = useCli(t);
  writeRoadmap(cli.root);
  for (const [argv, message] of /** @type {Array<[string[], RegExp]>} */ ([
    [['status', 'tool'], /roadmap "tool"\. Did you mean "tools"\?/],
    [['retry', 'tools', 'tow'], /item "tow"\. Did you mean "two"\?/],
    [['build', 'tools', '../one'], /item "\.\.\/one"/],
  ])) {
    const { code, err } = await cli.forge(['roadmap', ...argv]);
    assert.equal(code, 1, argv.join(' '));
    assert.match(err, message);
  }
  await cli.withApp(({ services }) => installCapability(services.db, 'two-tool'));
  assert.match((await cli.forge(['roadmap', 'build', 'tools', 'two'])).err, /installed already/);
});

test('build queues one item at once, or waits and succeeds only with an installed tool', TIMEOUT, async (t) => {
  const cli = useCli(t);
  writeRoadmap(cli.root);
  const queued = await cli.forgeJson(['roadmap', 'build', 'tools', 'one']);
  assert.equal(queued.code, 0);
  assert.deepEqual(
    [queued.json.run.ignoreWindow, queued.json.run.trigger, queued.json.run.input.kit],
    [true, 'cli', 'tools/one'],
  );
  assert.match((await cli.forge(['roadmap', 'build', 'tools', 'one'])).err, /being built right now/);

  const works = withBuilder((app, input) => {
    installCapability(app.services.db, input.name);
    return { status: 'verified', capability: { name: input.name, version: '1.0.0', installed: true } };
  });
  const good = await cli.forge(['roadmap', 'build', 'tools', 'two', '--wait'], { deps: works });
  assert.equal(good.code, 0);
  assert.match(good.out, /Installed as the capability "two-tool"/);

  const fails = withBuilder(() => ({
    status: 'unverified',
    verify: { failures: [{ check: 'tests', title: 'shows the date' }] },
  }));
  const bad = await cli.forge(['roadmap', 'build', 'tools', 'three', '--wait'], { deps: fails });
  assert.equal(bad.code, 1, 'a build without a tool is no success for a script');
  assert.match(
    bad.out,
    /three +waiting until .* \(attempt 2 of 3\)\. Last time: A check did not pass: shows the date\./,
  );
});
