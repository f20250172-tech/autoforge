// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { SECTIONS } from '../../../src/cli/main.js';
import { useCli, writeFile } from './helpers.js';

const TIMEOUT = { timeout: 60_000 };

test('help: general, for groups and for every command, with examples', async (t) => {
  const cli = useCli(t);
  const general = await cli.forge(['--help']);
  assert.equal(general.code, 0);
  assert.deepEqual((await cli.forge([])).out, general.out);
  for (const command of SECTIONS.flatMap((s) => s.commands)) {
    assert.match(general.out, new RegExp(`^ {2}${command.name} `, 'm'));
    const { code, out } = await cli.forge([...command.name.split(' '), '--help']);
    assert.equal(code, 0, command.name);
    assert.match(out, new RegExp(`Usage: forge ${command.name}`));
    assert.match(out, /Examples:\n {2}forge /);
    assert.ok(command.examples.length > 0 && command.examples.every((e) => e.startsWith(command.name)), command.name);
    assert.equal((await cli.forge(['help', ...command.name.split(' ')])).out, out);
  }
  assert.match((await cli.forge(['workflow', '--help'])).out, /workflow generate "<description>"/);
  assert.match(general.out, /Built projects +the folder "projects"[\s\S]*inside the folder given/);
  assert.equal(fs.existsSync(cli.home), false, 'help creates no data directory');
});

test('unknown commands suggest the closest one', async (t) => {
  const cli = useCli(t);
  /** @type {Array<[string[], RegExp]>} */
  const cases = [
    [['biuld', 'x'], /Did you mean "build"\?/],
    [['workflow'], /needs one of: list, show/],
    [['workflow', 'lst'], /Did you mean "workflow list"\?/],
    [['provider', 'list'], /Did you mean "providers"\?/],
    [['--quite', 'status'], /Did you mean "--quiet"\?/],
    [['help', 'biuld'], /Did you mean "build"\?/],
    [['constructor'], /Unknown command/],
    [['runs', '--limt', '3'], /Did you mean "--limit"\?/],
    [['runs', '--status', 'faild'], /Did you mean "failed"\?/],
    [['--quiet'], /No command given/],
  ];
  for (const [argv, message] of cases) {
    const { code, err, out } = await cli.forge(argv);
    assert.equal(code, 2, argv.join(' '));
    assert.match(err, message);
    assert.match(err, /See: forge .*--help/);
    assert.equal(out, '');
  }
  const { json, code } = await cli.forgeJson(['nonsense']);
  assert.equal(code, 2);
  assert.equal(json.error.code, 'E_USAGE');
});

test('errors: one line, details only with --debug', async (t) => {
  const cli = useCli(t);
  const plain = await cli.forge(['logs', 'run_nope']);
  assert.equal(plain.code, 1);
  assert.equal(plain.err, 'Error: Not found: run "run_nope". List the runs with: forge runs\n');
  assert.match((await cli.forge(['logs', 'run_nope', '--debug'])).err, /at .*commands-runs\.js/);
  const deps = { createApp: async () => { throw new TypeError('x is not a function'); } };
  const bug = await cli.forge(['runs'], { deps });
  assert.equal(bug.code, 1);
  assert.match(bug.err, /Unexpected problem: x is not a function\n.*--debug/);
  assert.equal((await cli.forgeJson(['runs'], { deps })).json.error.code, 'E_UNEXPECTED');
});

test('runs, logs, status, cancel, pause, resume, retry', async (t) => {
  const cli = useCli(t);
  const id = await cli.withApp(({ services }) => {
    const run = services.engine.createRun({
      kind: 'build',
      title: 'Evil \x1b[2J title',
      input: { request: 'something' },
    });
    services.engine.createRun({ kind: 'research', title: 'Child', parentRunId: run.id });
    return run.id;
  });
  const { out } = await cli.forge(['runs', '--status', 'queued,running']);
  assert.match(out, /Evil title/);
  assert.ok(!out.includes('\x1b[2J'));
  assert.match((await cli.forge(['runs', '--status', 'failed'])).out, /No runs in this state/);

  const status = await cli.forgeJson(['status']);
  assert.equal(status.json.counts.runs.queued, 2);
  assert.equal(status.json.daemon, null);
  assert.equal(status.json.version, '1.0.0');
  assert.match(
    (await cli.forge(['status'])).out,
    /not running\. Start it with: forge start[\s\S]*Runs: +2 waiting to start/,
  );

  assert.match((await cli.forge(['pause', id])).out, /Paused: Evil title\nContinue with: forge resume/);
  assert.equal((await cli.forge(['resume', id])).code, 0);
  // It waits already: what a person needs to know is how it goes on.
  for (const command of ['resume', 'retry']) assert.match((await cli.forge([command, id])).out, /It continues when you run/);
  assert.match((await cli.forge(['cancel', id])).out, /Cancelled/);
  assert.match((await cli.forge(['cancel', id])).err, /nothing to cancel/);
  assert.equal((await cli.forge(['retry', id])).code, 0);

  const logs = await cli.forge(['logs', id]);
  assert.match(logs.out, /\d\d:\d\d:\d\d {2}waiting to start\n/);
  assert.match(logs.out, /cancelled: cancelled by request/);
  const lines = (await cli.forge([
    'logs',
    id,
    '--json',
    '--level',
    'debug',
  ])).out.trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.length >= 6 && lines.every((e) => e.runId));
  assert.equal(lines.filter((e) => e.message === 'queued').length, 2, 'child runs are included');
});

test('logs --follow ends with the run', TIMEOUT, async (t) => {
  const cli = useCli(t);
  await cli.withApp(async ({ services }) => {
    const { id } = services.engine.createRun({ kind: 'nothing-handles-this', title: 'x' });
    const following = cli.forge(['logs', id, '--follow']);
    setTimeout(() => services.engine.tick(), 100);
    const { code, out } = await following;
    assert.equal(code, 1);
    assert.match(out, /failed: No handler/);
  });
});

test('a run left behind by a killed process can be cancelled', async (t) => {
  const cli = useCli(t);
  const id = await cli.withApp(({ services }) => {
    const run = services.engine.createRun({ kind: 'build', title: 'x' });
    services.db.run(
      "UPDATE runs SET status = 'running', heartbeat_at = 1, locked_by = 'gone:1:abcd' WHERE id = ?",
      [run.id],
    );
    return run.id;
  });
  assert.match((await cli.forge(['cancel', id])).out, /^Cancelled/);
});

test('after a crash every command says that nothing is lost and how the work goes on', async (t) => {
  const cli = useCli(t);
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  const crash = () => cli.withApp(({ services }) => {
    const run = services.engine.createRun({ kind: 'build', title: 'Shop' });
    services.db.run("UPDATE runs SET status = 'running', heartbeat_at = ?, locked_by = ? WHERE id = ?",
      [Date.now(), `${hostname()}:${gone}:abcd`, run.id]);
    return run.id;
  });
  const id = await crash();
  const status = (await cli.forge(['status'])).out;
  assert.match(status, /Runs: +1 interrupted\n/);
  assert.match(status, /Shop - interrupted\n/);
  for (const out of [status, (await cli.forge(['runs'])).out, (await cli.forge(['logs', id])).out]) {
    assert.match(out, /interrupted/);
    assert.match(out, /Interrupted work is not lost\. It goes on where it stopped when you run: \S.* start\n/);
  }
  const resumed = await cli.forge(['resume', id]);
  assert.equal(resumed.code, 0);
  assert.match(resumed.out, /^Back in the queue: Shop\nIt continues when you run: /);
  const retried = await cli.forge(['retry', await crash()]);
  assert.match(retried.out, /^Back in the queue: Shop\nIt continues when you run: /);
  assert.doesNotMatch((await cli.forge(['runs'])).out, /nterrupted/);
});

/**
 * A run waiting for an answer.
 * @param {ReturnType<typeof useCli>} cli @param {import('../../../src/types.js').HumanTaskRequest} request
 * @returns {Promise<string>}
 */
const createTask = (cli, request) => cli.withApp(async ({ services: { engine } }) => {
  engine.registerKind('ask', (ctx) => ctx.human('q', request));
  const run = engine.createRun({ kind: 'ask', title: 'Question' });
  await engine.runToCompletion(run.id);
  return engine.listHumanTasks({ runId: run.id })[0].id;
});

test('answer: choice, JSON, file, and asking for each field', async (t) => {
  const cli = useCli(t);
  /** @param {string} id */
  const answerOf = (id) => cli.withApp(({ services }) => services.engine.getHumanTask(id).answer);
  /** @type {import('../../../src/types.js').HumanTaskRequest} */
  const choice = {
    kind: 'choice',
    title: 'Colour?',
    options: [{ value: 'blue', label: 'Blue' }, { value: 'dark red', label: 'Dark red' }],
  };
  /** @type {import('../../../src/types.js').HumanTaskRequest} */
  const input = {
    kind: 'input',
    title: 'Contact',
    schema: {
      type: 'object',
      required: ['phone', 'count'],
      properties: {
        phone: {
          type: 'string',
          minLength: 3,
          description: 'with country code',
        }, count: { type: 'integer' }, vip: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } }, note: { type: 'string' },
      },
    },
  };

  const first = await createTask(cli, choice);
  const inbox = await cli.forge(['inbox']);
  assert.match(inbox.out, new RegExp(`forge answer ${first} --choice "dark red"`));
  assert.equal((await cli.forgeJson(['inbox'])).json.tasks[0].runTitle, 'Question');
  assert.match((await cli.forge(['answer', first, '--choice', 'green'])).err, /Choose one of: blue, dark red/);
  assert.equal((await cli.forge(['answer', first])).code, 2, 'nothing can be asked without a terminal');
  assert.equal((await cli.forge(['approve', first])).code, 2);
  const chosen = await cli.forgeJson(['answer', first, '--choice', 'blue', '--comment', 'nice']);
  assert.deepEqual(chosen.json.task.answer, { value: 'blue', comment: 'nice' });

  const second = await createTask(cli, choice);
  await cli.forge(
    ['answer', second],
    { tty: true, script: [[/Your choice: .*$/, '3'], [/from 1 to 2[\s\S]*: .*$/, '2']] },
  );
  assert.deepEqual(await answerOf(second), { value: 'dark red' });

  const third = await createTask(cli, input);
  assert.match((await cli.forge(['answer', third, '--json', '{"phone":"123"}'])).err, /count/);
  assert.match((await cli.forge(['answer', third, '--json', '{phone:123}'])).err, /not valid JSON.*@file\.json/);
  writeFile(path.join(cli.cwd, 'a.json'), { phone: '+91 1', count: 2 });
  assert.equal((await cli.forge(['answer', third, '--json', '@a.json'])).code, 0);
  assert.deepEqual(await answerOf(third), { phone: '+91 1', count: 2 });

  const fourth = await createTask(cli, input);
  const asked = await cli.forge(['answer', fourth], {
    tty: true,
    script: [
      [/phone - with country code: .*$/, ''], [/country code: .*$/, '+1 555'],
      [/count \(integer\): .*$/, 'two'], [/count \(integer\): .*$/, '2'],
      [/vip.*: .*$/, 'yes'], [/tags.*: .*$/, 'a, b'], [/note \(optional\): .*$/, ''],
    ],
  });
  assert.equal(asked.unused, 0, asked.out + asked.err);
  assert.match(asked.err, /"phone" [\s\S]*"count" /, 'unusable answers are explained');
  assert.deepEqual(await answerOf(fourth), { phone: '+1 555', count: 2, vip: true, tags: ['a', 'b'] });
});

test('projects: show, export, run, incorporate, remove', TIMEOUT, async (t) => {
  const cli = useCli(t);
  assert.match((await cli.forge(['projects'])).out, /No projects yet.*forge build/);
  const project = await cli.withApp(({ services: { projects } }) => {
    const created = projects.create({ name: 'My Shop', kind: 'app', request: 'A shop' });
    writeFile(
      path.join(created.dir, 'server.js'),
      "import http from 'node:http';\nhttp.createServer((q, s) => s.end('hi')).listen(process.env.PORT, "
        + "'127.0.0.1');\n",
    );
    writeFile(path.join(created.dir, 'package.json'), { type: 'module' });
    writeFile(path.join(created.dir, '.env'), 'KEY=1');
    return projects.update(created.id, {
      status: 'unverified',
      summary: {
        run: {
          cmd: 'node',
          args: ['server.js'],
          portEnv: 'PORT',
          healthPath: '/',
        }, todo: ['Add a phone number'], knownIssues: ['One test fails'],
        verify: {
          ok: false,
          testsPassed: 1,
          testsFailed: 1,
          checks: [{ name: 'tests', ok: false, skipped: false }, { name: 'smoke', ok: false, skipped: true }],
        },
      },
    });
  });
  const shown = await cli.forge(['project', 'my-shop']);
  assert.match(
    shown.out,
    /NOT verified[\s\S]*Add a phone number[\s\S]*One test fails[\s\S]*\[FAILED\] tests\n {2}\[skipped\] smoke/,
  );
  assert.equal((await cli.forgeJson(['project', project.id])).json.project.slug, 'my-shop');
  assert.match((await cli.forge(['project', 'my-shpo'])).err, /Did you mean "my-shop"/);

  const exported = await cli.forge(['export', 'my-shop']);
  assert.equal(exported.code, 0, exported.err);
  assert.match(exported.err, /\.env/);
  assert.equal(fs.readFileSync(path.join(cli.cwd, 'my-shop.zip')).subarray(0, 2).toString(), 'PK');
  writeFile(path.join(cli.cwd, 'letter.doc'), 'dear');
  assert.equal(
    (await cli.forgeJson(['export', 'my-shop', '--out', 'letter.doc'])).json.file,
    path.join(cli.cwd, 'letter.doc.zip'),
  );
  assert.equal(fs.readFileSync(path.join(cli.cwd, 'letter.doc'), 'utf8'), 'dear', 'other files are never replaced');
  assert.equal((await cli.forgeJson(['export', 'my-shop', '--out', '.'])).json.file, path.join(cli.cwd, 'my-shop.zip'));

  const signals = new EventEmitter();
  /** @type {Promise<string> | undefined} */
  let answer;
  const ran = await cli.forge(['run-project', 'my-shop'], {
    signals,
    onOutput(all) {
      const [, url] = /Running at (http:\S+)\n/.exec(all) ?? [];
      if (url) answer ??= fetch(url).then((r) => r.text()).finally(() => signals.emit('SIGINT'));
    },
  });
  assert.equal(ran.code, 0, ran.err);
  assert.equal(await answer, 'hi');

  assert.match((await cli.forge(['incorporate', 'my-shop'])).err, /not a capability/);
  assert.equal(
    (await cli.forge(['remove-project', 'my-shop', '--delete-files'])).code,
    2,
    'needs --yes without a terminal',
  );
  const kept = await cli.forge(['remove-project', 'my-shop'], { tty: true, script: [[/\(y\/N\): .*$/, '']] });
  assert.match(kept.out, /Nothing was changed/);
  const removed = await cli.forge(['remove-project', 'my-shop', '--delete-files', '--yes']);
  assert.equal(removed.code, 0, removed.err);
  assert.equal(fs.existsSync(project.dir), false);
  assert.deepEqual((await cli.forgeJson(['projects'])).json.projects, []);
});

test('a project that is being worked on is not removed', async (t) => {
  const cli = useCli(t);
  await cli.withApp(({ services }) => {
    const project = services.projects.create({ name: 'Busy', kind: 'app', request: 'A shop' });
    services.engine.createRun({ kind: 'build', title: 'x', projectId: project.id });
  });
  assert.match(
    (await cli.forge(['remove-project', 'busy', '--yes', '--delete-files'])).err,
    /still being worked on.*forge cancel run_/,
  );
});

test('workflows: import, show, run, switch, generate, remove', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const definition = {
    id: 'greet', name: 'Greeting', inputs: {
      type: 'object',
      required: ['who'],
      properties: { who: { type: 'string' } },
    },
    steps: [
      { id: 'text', type: 'set', values: { a: 'Hello {{ inputs.who }}' } },
      { id: 'ok', type: 'human', kind: 'approval', title: 'Send?' },
    ],
    output: { text: '{{ vars.a }}' },
  };
  writeFile(path.join(cli.cwd, 'greet.json'), definition);
  assert.equal((await cli.forge(['workflow', 'import', 'greet.json'])).code, 0);
  assert.match((await cli.forge(['workflow', 'show', 'greet'])).out, /- ok \[you\]: Send\?/);
  assert.deepEqual((await cli.forgeJson(['workflow', 'show', 'greet'])).json, definition);
  assert.match((await cli.forge(['workflow', 'run', 'greet'])).err, /who/);
  const ran = await cli.forge(
    ['workflow', 'run', 'greet', '--input', '{"who":"Ana"}', '--wait'],
    { tty: true, script: [[/Approve.*: .*$/, 'y'], [/Comment.*: .*$/, '']] },
  );
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(ran.out, /"text": "Hello Ana"/);
  const queued = await cli.forge(['workflow', 'run', 'greet', '--input', `'{"who":"Bo"}'`]); // as cmd.exe passes it
  assert.match(queued.out, /Nothing is working on it yet.*forge start/);

  assert.equal((await cli.forge(['workflow', 'disable', 'greet'])).code, 0);
  assert.match(
    (await cli.forge(['workflow', 'run', 'greet', '--input', '{"who":"Bo"}'])).err,
    /switched off.*workflow enable greet/,
  );
  assert.equal((await cli.forge(['workflow', 'enable', 'greet'])).code, 0);

  writeFile(path.join(cli.cwd, 'bad.json'), { id: 'Bad Id', steps: [] });
  assert.equal((await cli.forge(['workflow', 'import', 'bad.json'])).code, 1);

  const planned = {
    id: 'daily',
    name: 'Daily',
    triggers: [{ type: 'schedule', cron: '0 9 * * *' }],
    steps: [{ id: 'a', type: 'wait', ms: 1 }],
  };
  cli.llm.on({ purpose: 'workflow.generate' }, JSON.stringify({ definition: planned, notes: 'Check the time.' }));
  const draft = await cli.forge(['workflow', 'generate', 'every', 'day', 'wait']);
  assert.match(draft.out, /schedule \(0 9 \* \* \*\)[\s\S]*Check the time[\s\S]*not saved/);
  assert.equal((await cli.forgeJson(['workflow', 'list'])).json.workflows.length, 1);
  const saved = await cli.forge(['workflow', 'generate', 'every day wait', '--save']);
  assert.match(saved.out, /switched off.*workflow enable daily/, 'nothing starts by itself without a person');
  assert.match((await cli.forge(['workflow', 'enable', 'daily'])).out, /only works while AutoForge is running/);
  assert.match((await cli.forge(['workflow', 'list'])).out, /daily +yes +schedule/);
  assert.equal((await cli.forge(['workflow', 'remove', 'daily'])).code, 0);
  assert.match((await cli.forge(['workflow', 'remove', 'gret'])).err, /Did you mean "greet"/);
});

test('capabilities: install, switch, tools, roll back, remove', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const dir = path.join(cli.cwd, 'shout');
  /** @param {string} version */
  const write = (version) => {
    writeFile(path.join(dir, 'capability.json'), {
      name: 'shout', version, kind: 'tool', description: 'Makes text loud.', entry: 'index.js',
      tools: [
        {
          name: 'up',
          description: 'Upper case',
          risk: 'safe',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        },
      ],
      selfcheck: [{ tool: 'up', input: { text: 'a' } }],
    });
    writeFile(
      path.join(dir, 'index.js'),
      `// ${version}\nexport const tools = { up: async ({ text }) => ({ text: text.toUpperCase() }) };\n`,
    );
  };
  write('1.0.0');
  const installed = await cli.forge(['cap', 'install', './shout']);
  assert.equal(installed.code, 0, installed.err);
  assert.match(installed.out, /\[ok\] selfcheck 1: up[\s\S]*Installed shout 1\.0\.0/);
  assert.match((await cli.forge(['tools'])).out, /cap\.shout\.up +reads/);
  assert.match((await cli.forge(['cap', 'rollback', 'shout'])).err, /no earlier version/);
  write('1.1.0');
  assert.equal((await cli.forge(['cap', 'install', 'shout'])).code, 0);
  assert.match((await cli.forge(['cap', 'rollback', 'shout'])).out, /back at version 1\.0\.0/);
  assert.equal((await cli.forge(['cap', 'disable', 'shout'])).code, 0);
  assert.ok(!(await cli.forge(['tools'])).out.includes('cap.shout'));
  assert.equal((await cli.forge(['cap', 'enable', 'shout'])).code, 0);

  writeFile(path.join(dir, 'index.js'), 'export const tools = {');
  write('2.0.0');
  writeFile(path.join(dir, 'index.js'), 'export const tools = {');
  const broken = await cli.forge(['cap', 'install', 'shout']);
  assert.equal(broken.code, 1);
  assert.match(broken.out, /\[FAILED\] entry/);
  const { capabilities } = (await cli.forgeJson(['cap', 'list'])).json;
  assert.equal(capabilities.find((/** @type {any} */ c) => c.status === 'active').version, '1.0.0');
  assert.equal((await cli.forge(['cap', 'remove', 'shout'])).code, 0);
  assert.match((await cli.forge(['cap', 'remove', 'shout'])).err, /There is no|Not found/);
  assert.equal((await cli.forge(['cap', 'install', 'nowhere'])).code, 1);
});

test('cap install replaces a capability from elsewhere only with --replace', TIMEOUT, async (t) => {
  const cli = useCli(t);
  /** @param {string} dir @param {string} answer */
  const write = (dir, answer) => {
    writeFile(path.join(dir, 'capability.json'), {
      name: 'shout', version: '1.0.0', kind: 'tool', description: 'Upper case', entry: 'index.js',
      tools: [{ name: 'up', description: 'Upper case', inputSchema: { type: 'object' }, risk: 'safe' }],
    });
    writeFile(path.join(dir, 'index.js'), `export const tools = { up: async () => '${answer}' };`);
  };
  const project = await cli.withApp((app) => app.services.projects.create(
    { name: 'Shout', kind: 'capability', request: 'x' },
  ));
  write(project.dir, 'project');
  const mine = path.join(cli.cwd, 'mine');
  write(mine, 'folder');

  const first = await cli.forgeJson(['cap', 'install', project.dir]);
  assert.deepEqual(first.json.capability.origin, { projectId: project.id }, 'the folder of a project belongs to it');
  const refused = await cli.forge(['cap', 'install', 'mine']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /from the project "Shout"[\s\S]*installed from a folder[\s\S]*--replace/);
  assert.equal((await cli.forge(['cap', 'install', 'mine', '--replace'])).code, 0);
  assert.match((await cli.forge(['cap', 'rollback', 'shout'])).out, /back at version 1\.0\.0\+1/);
});

test('cap install says which workflows stay switched off', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const dir = path.join(cli.cwd, 'flows');
  writeFile(path.join(dir, 'capability.json'), {
    name: 'flows', version: '1.0.0', kind: 'workflow', description: 'x', workflows: ['w.json'],
  });
  writeFile(path.join(dir, 'w.json'), {
    id: 'orders', name: 'Orders', triggers: [{ type: 'webhook', path: 'new' }], steps: [{ id: 's', type: 'shell', cmd: 'node' }],
  });
  const installed = await cli.forge(['cap', 'install', 'flows']);
  assert.equal(installed.code, 0, installed.err);
  assert.match(installed.err + installed.out, /"orders" starts by itself and is switched off/);
  const refused = await cli.forge(['workflow', 'enable', 'orders']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /has no secret[\s\S]*forge secrets set/);
});

test('cap rollback brings back which workflows were on, and names what stays off', TIMEOUT, async (t) => {
  const cli = useCli(t);
  /** @param {string} folder @param {string} version @param {string[]} ids */
  const write = (folder, version, ids) => {
    const dir = path.join(cli.cwd, folder);
    writeFile(path.join(dir, 'capability.json'), {
      name: 'jobs', version, kind: 'workflow', description: 'x', workflows: ids.map((id) => `${id}.json`),
    });
    for (const id of ids) {
      writeFile(path.join(dir, `${id}.json`), {
        id, name: id, triggers: [{ type: 'schedule', cron: '0 3 * * *' }], steps: [{ id: 's', type: 'shell', cmd: 'node' }],
      });
    }
  };
  write('old', '1.0.0', ['nightly', 'weekly']);
  write('new', '1.1.0', ['nightly', 'weekly']);
  const states = () => cli.withApp(({ services }) => services.workflows.list().filter((w) => w.origin.capability === 'jobs')
    .map((w) => [w.id, w.enabled]).sort());
  await cli.forge(['cap', 'install', 'old']);
  for (const id of ['nightly', 'weekly']) assert.equal((await cli.forge(['workflow', 'enable', id])).code, 0);
  await cli.forge(['cap', 'install', 'new']);
  await cli.forge(['workflow', 'disable', 'nightly']);
  const back = await cli.forge(['cap', 'rollback', 'jobs']);
  assert.match(back.out, /back at version 1\.0\.0/);
  assert.match(back.err + back.out, /"nightly" was on when this version was last in use\. It stays off/);
  assert.deepEqual(await states(), [['nightly', false], ['weekly', true]]);
});

test('doctor says which capability was repaired after an interrupted installation', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const dir = path.join(cli.cwd, 'flows');
  const manifest = { name: 'flows', version: '1.0.0', kind: 'workflow', description: 'own', workflows: ['w.json'] };
  writeFile(path.join(dir, 'capability.json'), manifest);
  writeFile(path.join(dir, 'w.json'), { id: 'work', name: 'Work', steps: [{ id: 's', type: 'shell', cmd: 'node' }] });
  const added = await cli.forge(['cap', 'install', 'flows']);
  assert.equal(added.code, 0, added.err);
  assert.doesNotMatch((await cli.forge(['doctor'])).out, /repaired/);
  const installed = path.join(cli.home, 'capabilities', 'flows', '1.0.0');
  fs.renameSync(installed, `${installed}+1`);
  fs.cpSync(dir, installed, { recursive: true });
  writeFile(path.join(installed, 'capability.json'), { ...manifest, description: 'foreign' });
  for (let i = 0; i < 2; i++) {
    const { out } = await cli.forge(['doctor']);
    assert.match(out, /\[ ok \] Capabilities: repaired after an interrupted installation.*flows 1\.0\.0/);
  }
  assert.equal((await cli.forgeJson(['cap', 'list'])).json.capabilities[0].dir, `${installed}+1`);
});

test('secrets: stored without showing them, and never those of providers', async (t) => {
  const cli = useCli(t, { env: { HOOK: 'open-sesame-1234' } });
  assert.match((await cli.forge(['secrets', 'list'])).out + (await cli.forge(['secrets', 'list'])).err, /No secret is stored/);
  assert.equal((await cli.forge(['secrets', 'set', 'orders-hook'])).code, 2, 'cannot ask without a terminal');
  const empty = await cli.forge(['secrets', 'set', 'orders-hook', '--value-env', 'my-secret-value']);
  assert.deepEqual([empty.code, empty.err.includes('my-secret-value')], [2, false]);
  assert.equal((await cli.forge(['secrets', 'set', 'orders-hook', '--value-env', 'HOOK'])).code, 0);
  assert.equal((await cli.forge(['secrets', 'set', 'llm.groq.key', '--value-env', 'HOOK'])).code, 1);
  assert.equal((await cli.forge(['secrets', 'set', 'a b', '--value-env', 'HOOK'])).code, 1);
  const list = await cli.forge(['secrets', 'list']);
  assert.match(list.out, /orders-hook +\.\.\.1234/);
  assert.ok(!list.out.includes('open-sesame'));
  const typed = await cli.forge(['secrets', 'set', 'typed'], { tty: true, script: [[/Value/, 'typed-value-9876']] });
  assert.equal(typed.code, 0, typed.err);
  const { json } = await cli.forgeJson(['secrets', 'list']);
  assert.deepEqual(json.secrets.map((/** @type {any} */ s) => [s.name, s.hint]), [['orders-hook', '••••1234'], ['typed', '••••9876']]);
  assert.equal((await cli.forge(['secrets', 'remove', 'typed'])).code, 0);
  assert.equal((await cli.forge(['secrets', 'remove', 'typed'])).code, 1);
});

test('providers list --json hides the values of custom headers', async (t) => {
  const cli = useCli(t);
  await cli.withApp((app) => app.providers.save({
    id: 'az', label: 'Azure', baseUrl: 'http://127.0.0.1:9/v1', options: { headers: { 'api-key': 'azure-REAL-KEY-998877' } },
  }));
  const { out, json } = await cli.forgeJson(['providers', 'list']);
  assert.deepEqual(json.providers[0].options.headers, { 'api-key': '••••' });
  assert.ok(!out.includes('REAL-KEY'));
  const tested = await cli.forge(['providers', 'test', 'az', '--json']);
  assert.ok(!`${tested.out}${tested.err}`.includes('REAL-KEY'));
});

test('research and backlog', TIMEOUT, async (t) => {
  const cli = useCli(t);
  writeFile(path.join(cli.cwd, 'notes.md'), 'The bakery opens at seven and sells rye bread.');
  assert.match(
    (await cli.forge(['research', 'add', 'notes.md', '--collection', 'shop'])).out,
    /Added "notes\.md" to the collection "shop"/,
  );
  assert.match((await cli.forge(['research', 'add', 'nope.md'])).err, /no file .*https:\/\//);
  assert.match((await cli.forge(['research', 'search', 'rye', 'bread'])).out, /notes\.md[\s\S]*\[rye\]/);
  assert.match((await cli.forge(['research', 'search', 'rye', '--collection', 'other'])).out, /Nothing found/);
  assert.equal((await cli.forge(['research', 'search', '"\' OR *'])).code, 0);
  const asked = await cli.forgeJson(['research', 'ask', 'What does it sell?', '--depth', 'quick']);
  assert.deepEqual(asked.json.run.input, { question: 'What does it sell?', depth: 'quick' });
  assert.match((await cli.forge(['research', 'notes'])).out, /No answers yet/);
  await cli.withApp(({ services }) => services.research.saveNote({
    topic: 'x',
    question: 'Why?',
    answerMd: 'Because [1].',
    citations: [{ n: 1, title: 'Notes', uri: 'file.md' }],
    collection: 'general',
    runId: null,
  }));
  assert.match(
    (await cli.forge(['research', 'notes'])).out,
    /Why\?\nBecause \[1\]\.\n\nSources:\n {2}\[1\] Notes - file\.md/,
  );

  const { json } = await cli.forgeJson(['backlog', 'add', 'A weather page', '--priority', '5', '--title', 'Weather']);
  assert.deepEqual(
    [json.item.title, json.item.priority, json.item.kind, json.item.input],
    ['Weather', 5, 'build', { request: 'A weather page' }],
  );
  assert.match((await cli.forge(['backlog', 'list'])).out, /pending +5 +Weather/);
  assert.equal((await cli.forge(['backlog', 'skip', json.item.id])).code, 0);
  assert.match((await cli.forge(['backlog', 'skip', json.item.id])).err, /already skipped/);
  assert.equal((await cli.forge(['backlog', 'remove', json.item.id])).code, 0);
  assert.match((await cli.forge(['backlog', 'remove', json.item.id])).err, /backlog list/);
});

test('--home selects another data directory, relative to where the command is called', async (t) => {
  const cli = useCli(t);
  await cli.forge(['backlog', 'add', 'Something else', '--home', 'other']);
  assert.ok(fs.existsSync(path.join(cli.cwd, 'other', 'forge.db')));
  assert.equal((await cli.forgeJson(['--home', 'other', 'backlog', 'list'])).json.items.length, 1);
  assert.equal((await cli.forgeJson(['backlog', 'list'])).json.items.length, 0);
});
