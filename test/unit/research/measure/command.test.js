// @ts-check
/** The command as a person calls it, with a real home for the measurement, made-up questions and a made-up bot. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { researchCommands } from '../../../../src/cli/commands-research.js';
import { openDatabase } from '../../../../src/core/db.js';
import { getSetting } from '../../../../src/core/settings.js';
import { createMeasureCommand } from '../../../../src/research/measure/command.js';
import { makeOwnFolder } from '../../../../src/research/measure/folder.js';
import { createApp } from '../../../../src/app.js';
import { VIADUCT } from '../deep/stories.js';
import { alwaysYes, goodRun, makeSet, modelOf, perfectJudge } from './made-up.js';

/** What the command finds outside; each test sets its own. @type {{ worldOf: any }} */
const parts = { worldOf: null };
const NAME = 'research measure-made-up';
researchCommands.push({
  ...createMeasureCommand({ readSet: makeSet, worldOf: (app, folder) => parts.worldOf(app, folder) }), name: NAME,
});
researchCommands.push({ ...createMeasureCommand({ readSet: makeSet }), name: `${NAME}-real` });
// The list of commands is read when the command line is loaded, so this import has to come after the line above.
const { useCli } = await import('../../cli/helpers.js');

const MEASURE = NAME.split(' ');
const TABLES = [
  'llm_providers', 'secrets', 'settings', 'kb_notes', 'kb_sources', 'research_sources', 'capabilities', 'runs',
];
const KEY = 'not-a-real-key';

/**
 * A person with a model, a key, a note in the research base and an own setting.
 * @param {import('node:test').TestContext} t
 * @param {{ judge?: import('./made-up.js').Judge,
 *   research?: (question: string, services: import('../../../../src/types.js').Services) => any }} [options]
 */
async function usePerson(t, { judge = perfectJudge, research = () => undefined } = {}) {
  const cli = useCli(t);
  await cli.withApp(({ services: { db, secrets, settings, research: base } }) => {
    db.run(`INSERT INTO llm_providers (id, kind, label, base_url, secret_name, options, enabled, created_at, updated_at)
      VALUES ('made', 'openai', 'Made', 'http://127.0.0.1:9/v1', 'llm.made.key', '{}', 1, 0, 0)`);
    secrets.set('llm.made.key', KEY);
    secrets.set('shop.password', 'not-a-real-password');
    settings.set('llm.routes', { plan: [{ provider: 'made', model: 'm' }], code: [], review: [], fast: [], chat: [] });
    base.saveNote({ topic: 'Old', question: 'Old question', answerMd: 'Old answer', citations: [] });
  });
  const seen = { asked: /** @type {string[]} */ ([]), homes: /** @type {any[]} */ ([]), model: modelOf(judge) };
  parts.worldOf = (/** @type {import('../../../../src/app.js').App} */ { services }) => {
    seen.homes.push({
      home: services.paths.home, key: services.secrets.get('llm.made.key'),
      secrets: services.secrets.list().map(({ name }) => name),
      routes: getSetting(services.settings, 'llm.routes').plan,
      cache: getSetting(services.settings, 'llm.defaults').cacheEnabled,
      lessons: getSetting(services.settings, 'lessons.defaults').enabled,
      providers: services.db.all('SELECT id FROM llm_providers').map(({ id }) => id),
      notes: services.db.all('SELECT id FROM kb_notes').length,
      tools: services.db.all('SELECT dir FROM capabilities')
        .map((row) => [row.dir, fs.existsSync(path.join(String(row.dir), 'index.js'))]),
    });
    return {
      clock: services.clock, askJudge: () => seen.model, readLiveValues: async () => null,
      startResearch(/** @type {{ question: string }} */ { question }) {
        seen.asked.push(question);
        return question;
      },
      async finishResearch(/** @type {string} */ runId, /** @type {{ signal: AbortSignal }} */ { signal }) {
        services.db.run(`INSERT INTO llm_calls (ts, run_id, role, purpose, provider_id, model, status, latency_ms)
          VALUES (?, ?, 'plan', 'research.deep.plan', 'made', 'm', 'ok', ?)`,
        [services.clock.now(), runId, seen.asked.length]);
        const result = await research(runId, services);
        signal.throwIfAborted();
        return result ?? { output: goodRun() };
      },
    };
  };
  /** Everything that belongs to the person, to see that it stays as it is. */
  const own = () => cli.withApp(({ services: { db } }) => (
    TABLES.map((table) => [table, db.all(`SELECT * FROM ${table}`)])));
  const forge = (/** @type {string[]} */ args, /** @type {any} */ run) => cli.forge([...MEASURE, ...args], run);
  return { cli, seen, own, forge };
}

const measurementsIn = (/** @type {string} */ home) => fs.readdirSync(path.join(home, 'measurements'));

test('--plan names the number of calls and starts nothing', async (t) => {
  const { forge, seen, cli } = await usePerson(t);
  const { code, out } = await forge(['--plan', '--all', '--runs', '2', '--judge', 'made/a,made/b']);
  assert.equal(code, 0);
  assert.match(out, /all questions +6 +240 +12 +8 +260/);
  assert.match((await forge(['--plan'])).out, /short test +2 +80 +0 +0 +80\n *all questions +9 +360/);
  assert.deepEqual([seen.homes, fs.existsSync(path.join(cli.home, 'measurements'))], [[], false]);
});

test('what does not fit together is refused before anything runs', async (t) => {
  const { forge, seen } = await usePerson(t);
  for (const [args, expected] of /** @type {Array<[string[], RegExp]>} */ ([
    [[], /Say what to measure/], [['--smoke', '--all'], /either --smoke or --all/],
    [['--smoke', '--runs', '3'], /--runs belongs to --all/], [['--compare', 'a'], /needs two folders/],
    [['--smoke', 'a'], /Folders need --compare/], [['--compare', 'a', 'b', '--smoke'], /stands alone/],
    [['--judge', 'model'], /names no judge/],
  ])) {
    const { code, err } = await forge(args);
    assert.notEqual(code, 0, String(args));
    assert.match(err, expected);
  }
  assert.deepEqual(seen.homes, []);
});

test('the short test runs in a home of its own, and the data of the person stays as it is', async (t) => {
  const { forge, seen, own, cli } = await usePerson(t);
  const before = await own();
  const { code, out, err } = await forge(['--smoke', '--judge', 'made/judge']);
  assert.equal(code, 0, err);
  assert.equal(seen.asked.length, 2);
  assert.match(out, /made\/judge: may be a judge\. 14 of 14 decisions were right \(4 model calls\)/);
  assert.match(out, /2 questions, 1 run each, size "medium"/);
  assert.match(out, /This short test shows only whether something broke/);
  const said = out.search(/up to 86 model calls: 80 for the research, 2 for the judges.*, 4 to test/);
  const firstCall = out.search(/1 of 4 test reports marked/);
  assert.ok(said >= 0 && said < firstCall, 'the number of calls is said before the first one');

  const [folder] = measurementsIn(cli.home).map((name) => path.join(cli.home, 'measurements', name));
  assert.deepEqual(seen.homes, [{
    home: path.join(folder, 'measuring-home'), key: KEY, secrets: ['llm.made.key'],
    routes: [{ provider: 'made', model: 'm' }], cache: false, lessons: false, providers: ['made'], notes: 0,
    tools: [],
  }]);
  assert.ok(!fs.existsSync(path.join(folder, 'measuring-home')), 'the home is removed');
  const kept = fs.readFileSync(path.join(folder, 'result.txt'), 'utf8');
  assert.match(kept, /^2 questions.*\nExact versions: research not known, measuring not known\n$/s);
  assert.match(out, /^Measured +AutoForge [\d.]+$/m, 'the codes are only in the file');
  assert.deepEqual(await own(), before);
});

test('the installed tools of the person come along as copies, and the plan names them', async (t) => {
  const { forge, seen, cli } = await usePerson(t);
  const dir = path.join(cli.home, 'capabilities', 'tide-table', '1.2.0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.js'), 'export const tide = 1;');
  const tools = [{ name: 'ask', offers: { goodFor: [] } }];
  const manifest = { name: 'tide-table', version: '1.2.0', kind: 'tool', tools };
  await cli.withApp(({ services: { db } }) => db.run(`INSERT INTO capabilities
    (name, version, kind, dir, manifest, status, installed_at)
    VALUES ('tide-table', '1.2.0', 'tool', ?, ?, 'active', 0)`,
  [dir, JSON.stringify(manifest)]));
  const folder = path.join(cli.dir, 'measured');
  assert.equal((await forge(['--smoke', '--folder', folder])).code, 0);
  const own = path.join(folder, 'measuring-home', 'capabilities', 'tide-table', '1.2.0');
  assert.deepEqual(seen.homes[0].tools, [[own, true]]);
  assert.ok(fs.existsSync(path.join(dir, 'index.js')), 'the original stays');
  const { bot } = JSON.parse(fs.readFileSync(path.join(folder, 'measurement.json'), 'utf8'));
  assert.deepEqual(bot.tools, ['tide-table 1.2.0']);
});

test('a judge that says yes to everything is refused before any research', async (t) => {
  const { forge, seen } = await usePerson(t, { judge: alwaysYes });
  const { code, out } = await forge(['--smoke', '--judge', 'made/judge']);
  assert.equal(code, 1);
  assert.match(out, /must not be a judge/);
  assert.match(out, /Choose another model, or measure without --judge/);
  assert.deepEqual(seen.asked, []);
});

test('the result as JSON holds one object, and no points of a question that is kept back', async (t) => {
  const { cli } = await usePerson(t);
  const { code, json } = await cli.forgeJson([...MEASURE, '--all', '--runs', '1', '--judge', 'made/judge']);
  assert.equal(code, 0);
  assert.equal(json.result.reports.finished, 3);
  assert.equal(json.result.heldBack.questions, 1);
  assert.ok(!JSON.stringify(json).includes('ferry'));
});

test('--judge alone only tests the judge', async (t) => {
  const { forge, seen, cli } = await usePerson(t);
  const { code, out } = await forge(['--judge', 'made/judge']);
  assert.equal(code, 0);
  assert.match(out, /may be a judge/);
  assert.match(out, /up to 4 model calls: 4 to test the judges\.$/m);
  assert.deepEqual(seen.asked, []);
  assert.match(measurementsIn(cli.home)[0], /-judge$/);
});

test('Ctrl+C keeps what is done, and --folder goes on', async (t) => {
  const signals = new EventEmitter();
  let isFirst = true;
  const { forge, seen, cli } = await usePerson(t, {
    research(question) {
      if (question.includes('bakery') && isFirst) {
        isFirst = false;
        signals.emit('SIGINT');
      }
    },
  });
  const stopped = await forge(['--smoke'], { signals });
  assert.equal(stopped.code, 130);
  const folder = path.join(cli.home, 'measurements', measurementsIn(cli.home)[0]);
  assert.ok(`${stopped.out}${stopped.err}`.includes(`--folder "${folder}"`), 'it says how to go on');
  const home = path.join(folder, 'measuring-home');
  assert.ok(fs.existsSync(home), 'the half of a research is in there');
  assert.match((await forge(['--plan', '--folder', folder])).out, /short test +1 +40 +0 +0 +40\n/);
  const { code, out } = await forge(['--folder', folder]);
  assert.equal(code, 0);
  assert.match(out, /up to 40 model calls: 40 for the research\./, 'what is done is not counted');
  assert.equal(seen.asked.length, 2, 'no question is asked twice');
  assert.equal(seen.homes[1].key, KEY);
  assert.match(out, /A report came out +2 of 2/);
  assert.ok(!fs.existsSync(home));
});

test('the keys are never written into the measuring home, so nothing has to clean up after a crash', async (t) => {
  let looked = 0;
  const { forge, cli } = await usePerson(t, {
    research(_question, { db, paths, secrets }) {
      // This is what stays when the computer is switched off now.
      looked += 1;
      assert.equal(secrets.get('llm.made.key'), KEY);
      assert.equal(secrets.hint('llm.made.key')?.includes(KEY), false);
      assert.equal(db.get('SELECT COUNT(*) AS n FROM secrets')?.n, 0);
      assert.ok(!fs.existsSync(path.join(paths.home, 'secret.key')));
      for (const name of fs.readdirSync(paths.home, { recursive: true })) {
        const file = path.join(paths.home, String(name));
        if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file).includes(KEY), file);
      }
    },
  });
  const folder = path.join(cli.dir, 'measured');
  // An older version of AutoForge left its keys here when it was killed.
  assert.equal((await forge(['--smoke', '--folder', folder])).code, 0);
  const home = path.join(folder, 'measuring-home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.made-by-a-measurement'), '');
  fs.writeFileSync(path.join(home, 'secret.key'), Buffer.alloc(32, 1));
  const db = openDatabase(path.join(home, 'forge.db'));
  db.run(`INSERT INTO secrets (name, ciphertext, iv, tag, hint, updated_at)
    VALUES ('llm.made.key', x'01', x'01', x'01', '', 0)`);
  db.close();
  fs.rmSync(path.join(folder, 'reports'), { recursive: true });
  assert.equal((await forge(['--folder', folder])).code, 0);
  assert.equal(looked, 4);
});

test('the model calls of a measurement count for the limits of the person, each one once', async (t) => {
  const signals = new EventEmitter();
  let isFirst = true;
  /** @type {number[]} */
  const known = [];
  const { forge, cli } = await usePerson(t, {
    research(question, { db }) {
      known.push(Number(db.get('SELECT COUNT(*) AS n FROM llm_calls')?.n));
      if (question.includes('bakery') && isFirst) {
        isFirst = false;
        signals.emit('SIGINT');
      }
    },
  });
  const calls = () => cli.withApp(({ services: { db } }) => db.all('SELECT purpose, run_id FROM llm_calls'));
  assert.equal((await forge(['--smoke'], { signals })).code, 130);
  const [name] = measurementsIn(cli.home);
  assert.deepEqual((await calls()).map((call) => ({ ...call })),
    [1, 2].map(() => ({ purpose: 'measuring:research.deep.plan', run_id: null })));
  assert.equal((await forge(['--folder', path.join(cli.home, 'measurements', name)])).code, 0);
  assert.equal((await calls()).length, 3);
  assert.deepEqual(known, [1, 2, 3], 'what the person used is not counted twice either');
  await forge(['--smoke']);
  assert.equal(known[3], 4, 'the next measurement of the day knows them');
});

test('a second window changes nothing in a measurement that is going on', async (t) => {
  const folder = 'measured';
  /** @type {any} */
  let second = null;
  /** @type {string[]} */
  const plans = [];
  const { forge, cli } = await usePerson(t, {
    async research() {
      const plan = () => fs.readFileSync(path.join(cli.dir, folder, 'measurement.json'), 'utf8');
      plans.push(plan());
      second ??= await forge(['--folder', path.join(cli.dir, folder), '--judge', 'made/other']);
      plans.push(plan());
    },
  });
  const { code, out } = await forge(['--smoke', '--judge', 'made/judge', '--folder', path.join(cli.dir, folder)]);
  assert.notEqual(second.code, 0);
  assert.match(second.err, /Somebody is working on this measurement right now/);
  assert.equal(new Set(plans).size, 1, 'the plan stays as it is');
  assert.equal(code, 0);
  assert.match(out, /^Points +\d+ of 100$/m);
});

test('two measurements that start in the same minute get two folders', async (t) => {
  const { forge, cli } = await usePerson(t);
  const both = await Promise.all([forge(['--smoke']), forge(['--all', '--runs', '1', '--size', 'small'])]);
  assert.deepEqual(both.map(({ code }) => code), [0, 0], both.map(({ err }) => err).join());
  assert.match(both[0].out, /2 questions, 1 run each, size "medium"/);
  assert.match(both[1].out, /3 questions, 1 run each, size "small"/);
  assert.equal(measurementsIn(cli.home).length, 2);

  const parent = path.join(cli.dir, 'race');
  assert.deepEqual(['x', 'x', 'x'].map((name) => path.basename(makeOwnFolder(parent, name))), ['x', 'x-2', 'x-3']);
});

test('when the measurement gives up, the result of what is there is shown, at each start again', async (t) => {
  const NO_KEY = { problem: 'The key is not valid.', code: 'E_LLM_AUTH' };
  let count = 0;
  const { forge, cli, seen } = await usePerson(t, { research: () => ((count += 1) > 3 ? NO_KEY : undefined) });
  const { code, out, err } = await forge(['--all', '--runs', '2', '--judge', 'made/judge']);
  assert.equal(code, 1);
  assert.match(out, /A report came out +3 of 3/);
  assert.match(out, /3 reports are left out until the next try/);
  assert.match(err, /3 different questions in a row.*The key is not valid.*the internet.*forge doctor/);
  const folder = path.join(cli.home, 'measurements', measurementsIn(cli.home)[0]);
  assert.ok(out.includes(`Go on with:\n  `) && out.includes(`--folder "${folder}"`));
  const again = await cli.forgeJson([...MEASURE, '--folder', folder]);
  assert.deepEqual([again.code, seen.asked.length], [1, 7], 'one JSON object, and one more report is enough to stop');
  assert.match(JSON.stringify(again.json), /3 different questions in a row/);
  count = -99;
  const { json, code: atLast } = await cli.forgeJson([...MEASURE, '--folder', folder]);
  assert.deepEqual([atLast, json.result.reports.finished, json.result.reports.notMeasured], [0, 6, 0]);
});

test('a folder with something else in it is never used', async (t) => {
  const { forge, cli } = await usePerson(t);
  const dir = path.join(cli.dir, 'photos');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'cat.txt'), 'cat');
  assert.match((await forge(['--smoke', '--folder', dir])).err, /holds something else/);
  assert.match((await forge(['--folder', path.join(cli.dir, 'nothing')])).err, /no measurement in/);
  assert.deepEqual(fs.readdirSync(dir), ['cat.txt']);

  const measured = path.join(cli.dir, 'measured');
  assert.equal((await forge(['--smoke', '--folder', measured])).code, 0);
  fs.mkdirSync(path.join(measured, 'measuring-home'));
  fs.writeFileSync(path.join(measured, 'measuring-home', 'cat.txt'), 'cat');
  assert.match((await forge(['--folder', measured])).err, /was not made by a measurement/);
  assert.ok(fs.existsSync(path.join(measured, 'measuring-home', 'cat.txt')));
});

test('a measurement does not go on with another bot, other questions or another size', async (t) => {
  const { forge, cli } = await usePerson(t);
  const dir = path.join(cli.dir, 'measured');
  await forge(['--smoke', '--folder', dir]);
  const other = path.join(cli.dir, 'other');
  await forge(['--smoke', '--folder', other]);
  assert.match((await forge(['--all', '--folder', dir])).err, /holds a measurement with --smoke --size medium/);
  assert.match((await forge(['--smoke', '--size', 'small', '--folder', dir])).err, /cannot be changed/);
  const file = path.join(dir, 'measurement.json');
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...plan, bot: { ...plan.bot, tools: ['map 1.0.0'] } }));
  assert.match((await forge(['--folder', dir])).err, /no longer the one.*its installed tools/);
  fs.writeFileSync(file, JSON.stringify({ ...plan, set: 'other' }));
  assert.match((await forge(['--folder', dir])).err, /questions have changed/);
  for (const measuring of ['other', undefined]) {
    fs.writeFileSync(file, JSON.stringify({ ...plan, measuring }));
    assert.match((await forge(['--folder', dir])).err, /program that measures has changed.*Start a new measurement/);
    assert.match((await forge(['--compare', dir, other])).err, /different versions of the measuring program/);
  }
});

test('--compare tells what it can and refuses what cannot be compared', async (t) => {
  const { forge, cli } = await usePerson(t);
  const [a, b, c] = ['a', 'b', 'c'].map((name) => path.join(cli.dir, name));
  await forge(['--smoke', '--judge', 'made/judge', '--folder', a]);
  await forge(['--smoke', '--judge', 'made/judge', '--folder', b]);
  await forge(['--smoke', '--folder', c]);
  const { code, out } = await forge(['--compare', a, b]);
  assert.equal(code, 0);
  assert.match(out, /^Both are the same version, so this difference is chance\.\nNo difference seen\./);
  assert.match(out, /does not mean that there is none/);
  assert.ok(out.includes(`First                              ${a}\nSecond                             ${b}\n\nPoints`));
  assert.match(out, /The short test cannot tell which version is better/);
  assert.match((await forge(['--compare', a, c])).err, /not made in the same way.*the judges/);
  assert.match((await forge(['--compare', a, a])).err, /same folder/);
  assert.match((await forge(['--compare', a, cli.dir])).err, /no measurement in/);
});

test('without a model or without the web there is nothing to measure', async (t) => {
  const { forge, cli } = await usePerson(t);
  await cli.withApp(({ services: { settings } }) => {
    settings.set('research', { ...getSetting(settings, 'research'), webEnabled: false });
  });
  assert.match((await forge(['--smoke'])).err, /Web access is turned off/);
  await cli.withApp(({ services: { db } }) => db.run('DELETE FROM llm_providers'));
  assert.match((await forge(['--smoke'])).err, /No model is set up yet/);
});

test('with the real bot: a web that does not answer is named, and this is no success', async (t) => {
  const { cli } = await usePerson(t);
  cli.llm.on({ purpose: /^research\.deep\./ }, () => JSON.stringify({ ...VIADUCT.plan, queries: [] }));
  const refused = async () => { throw new TypeError('fetch failed'); };
  const { code, out, err } = await cli.forge(['research', 'measure-made-up-real', '--smoke', '--size', 'small'], {
    deps: { createApp: (options) => createApp({ ...options, llm: cli.llm, fetchImpl: /** @type {any} */ (refused) }) },
  });
  assert.equal(code, 1, err);
  assert.match(out, /^2 questions, 1 run each, size "small"\n\nNo report could be measured, .*\n\n- 2 reports could/m);
  assert.match(out, /the internet, and whether "forge doctor" finds a problem\. Then start a new measurement\.$/m);
  assert.match(out, /not be measured.*: lighthouse, run 1; bakery, run 1\. No source on the web answered: .*\.$/m);
  assert.ok(!out.includes('0 of 0'));
});
