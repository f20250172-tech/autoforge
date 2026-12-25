// @ts-check
/** What the dashboard says about going back, with the real server and the real registry behind it. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { describeRollback, groupCapabilities } from '../../../ui/views/capabilities.js';
import { restingModels } from '../../../ui/views/settings-providers.js';
import { startWorld } from './helpers.js';

/** @param {string} dir @param {string} version @param {Record<string, any[]>} triggers by workflow */
function writeJobs(dir, version, triggers) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({
    name: 'jobs', version, kind: 'workflow', description: 'd', workflows: Object.keys(triggers).map((id) => `${id}.json`),
  }));
  for (const [id, list] of Object.entries(triggers)) {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
      id, name: id, triggers: list, steps: [{ id: 's', type: 'shell', cmd: 'node' }],
    }));
  }
  return dir;
}

test('the button names the version that the rollback really brings, and the message the one that is in use then', async (t) => {
  const { api, services, home } = await startWorld(t);
  for (const version of ['1.0.0', '1.1.0', '1.2.0']) {
    await services.capabilities.installFromDir(writeJobs(path.join(home, version), version, { job: [] }));
  }
  const shown = async () => groupCapabilities((await api('GET', '/api/capabilities')).json.capabilities)
    .find((g) => g.current.name === 'jobs');
  for (let i = 0; i < 4; i++) {
    const before = await shown();
    assert.ok(before?.older.every((/** @type {any} */ c) => c.rollbackTo === null));
    const reply = await api('POST', '/api/capabilities/jobs/rollback');
    assert.equal(before?.current.rollbackTo, reply.json.capability.version);
    assert.equal(describeRollback(reply.json.capability).text, `jobs ${services.capabilities.get('jobs')?.version} is in use again.`);
  }
  for (const version of ['1.1.0', '1.0.0']) fs.rmSync(path.join(home, version), { recursive: true });
  services.capabilities.remove('jobs');
  await services.capabilities.installFromDir(writeJobs(path.join(home, 'only'), '1.0.0', { job: [] }));
  assert.equal((await shown())?.current.rollbackTo, null, 'no button when there is nothing to go back to');
});

test('the answer of a rollback has the workflows back and names what stays off', async (t) => {
  const { api, services, home } = await startWorld(t);
  const { capabilities, workflows } = services;
  const cron = [{ type: 'schedule', cron: '0 3 * * *' }];
  const A = { origin: { projectId: 'A' } };
  await capabilities.installFromDir(writeJobs(path.join(home, 'a'), '1.1.0', { nightly: cron, weekly: cron, report: [] }), A);
  workflows.setEnabled('nightly', true);
  workflows.setEnabled('report', false);
  await capabilities.installFromDir(writeJobs(path.join(home, 'b'), '1.0.0', { other: [] }), { origin: { projectId: 'B' }, replace: true });
  const states = () => workflows.list().filter((w) => w.origin.capability === 'jobs').map((w) => [w.id, w.enabled]).sort();
  const back = (await api('POST', '/api/capabilities/jobs/rollback')).json.capability;
  assert.deepEqual(states(), [['nightly', true], ['report', false], ['weekly', false]]);
  assert.deepEqual(describeRollback(back), { text: 'jobs 1.1.0 is in use again.', notes: '' });

  await capabilities.installFromDir(writeJobs(path.join(home, 'a2'), '1.2.0', { nightly: cron }), A);
  workflows.setEnabled('nightly', false);
  const again = (await api('POST', '/api/capabilities/jobs/rollback')).json.capability;
  assert.match(describeRollback(again).notes, /"nightly" was on when this version was last in use/);
});

test('a provider lists each of its resting models once, with what happens next', () => {
  const note = { state: 'missing', until: 1, text: 'not installed on the server; asking again from 14:05' };
  const routes = [
    { role: 'code', provider: 'o', model: 'q', note, lastError: 'Run: ollama pull q' },
    { role: 'plan', provider: 'o', model: 'q', note, lastError: 'Run: ollama pull q' },
    { role: 'plan', provider: 'o', model: 'fine', lastError: null }, { role: 'plan', provider: 'x', model: 'q', note, lastError: null },
  ];
  assert.deepEqual(restingModels({ llm: { routes } }, 'o'), ['q: not installed on the server; asking again from 14:05 (Run: ollama pull q)']);
  assert.deepEqual(restingModels(null, 'o'), []);
});
