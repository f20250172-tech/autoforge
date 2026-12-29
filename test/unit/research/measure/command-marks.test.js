// @ts-check
/** What the command says when a judge was chosen and gives no marks: reports alone are not what was asked for. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { researchCommands } from '../../../../src/cli/commands-research.js';
import { createMeasureCommand } from '../../../../src/research/measure/command.js';
import { goodRun, makeSet, modelOf, perfectJudge } from './made-up.js';

/** What the command finds outside; each test sets its own. @type {{ worldOf: any }} */
const parts = { worldOf: null };
const NAME = 'research measure-marks';
researchCommands.push({
  ...createMeasureCommand({ readSet: makeSet, worldOf: (app, folder) => parts.worldOf(app, folder) }), name: NAME,
});
// The list of commands is read when the command line is loaded, so this import has to come after the line above.
const { useCli } = await import('../../cli/helpers.js');

/**
 * A person whose judge passes the test before the measurement, and then answers only as often as `answers` allows.
 * @param {import('node:test').TestContext} t @param {{ answers: number }} judging is read at each call
 */
async function usePerson(t, judging) {
  const cli = useCli(t);
  await cli.withApp(({ services: { db } }) => db.run(`INSERT INTO llm_providers
    (id, kind, label, base_url, options, enabled, created_at, updated_at)
    VALUES ('made', 'openai', 'Made', 'http://127.0.0.1:9/v1', '{}', 1, 0, 0)`));
  const model = modelOf(perfectJudge);
  const seen = { researches: 0 };
  parts.worldOf = (/** @type {import('../../../../src/app.js').App} */ { services }) => ({
    clock: services.clock, readLiveValues: async () => null,
    askJudge: () => ({
      async complete(/** @type {any} */ request) {
        if (seen.researches > 0 && judging.answers <= 0) return { text: 'I like it.', model: 'made-up' };
        if (seen.researches > 0) judging.answers -= 1;
        return model.complete(request);
      },
    }),
    startResearch: (/** @type {{ question: string }} */ { question }) => question,
    async finishResearch() {
      seen.researches += 1;
      return { output: goodRun() };
    },
  });
  const folder = path.join(cli.dir, 'measured');
  const forge = (/** @type {string[]} */ ...args) => cli.forge([...NAME.split(' '), ...args, '--folder', folder]);
  return { forge, seen, folder };
}

test('a judge that was chosen and gives no marks is no success, and it is said how to go on', async (t) => {
  const judging = { answers: 0 };
  const { forge, seen, folder } = await usePerson(t, judging);
  const first = await forge('--smoke', '--judge', 'made/judge');
  assert.equal(first.code, 1);
  assert.match(first.out, /Points +none yet\n/);
  assert.match(first.out, /Completely right +not known yet\n/);
  assert.match(first.out, /2 reports have no marks and are not in the points, because a judge gave no answer/);
  assert.match(`${first.out}${first.err}`, /Marks are missing\. The reports are kept/);
  assert.ok(`${first.out}${first.err}`.includes(`research measure --folder "${folder}"`));

  judging.answers = Infinity;
  const second = await forge();
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /Points +75 of 100\n/);
  assert.doesNotMatch(`${second.out}${second.err}`, /Marks are missing/);
  assert.equal(seen.researches, 2, 'no research is done again');
});

test('some marks are a success, and the missing ones are named', async (t) => {
  const { forge } = await usePerson(t, { answers: 1 });
  const { code, out, err } = await forge('--smoke', '--judge', 'made/judge');
  assert.equal(code, 0, err);
  assert.match(out, /1 report has no marks and is not in the points/);
  assert.match(`${out}${err}`, /Marks are missing/);
});

test('without a judge nothing is said about missing marks of a judge', async (t) => {
  const { forge } = await usePerson(t, { answers: 0 });
  const { code, out, err } = await forge('--smoke');
  assert.equal(code, 0, err);
  assert.match(out, /Completely right +not known without a judge\n/);
  assert.doesNotMatch(`${out}${err}`, /because a judge gave no answer|Marks are missing/);
});
