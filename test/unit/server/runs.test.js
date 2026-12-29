// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createEventBus } from '../../../src/core/events.js';
import { createServer } from '../../../src/server/server.js';
import { titleFrom } from '../../../src/server/title.js';
import { createEventStream } from '../../../src/server/sse.js';
import { rawRequest, startWorld, until } from './helpers.js';

/**
 * Open the event stream and collect what arrives.
 * @param {number} port @param {string} token
 */
async function openStream(port, token) {
  /** @type {http.IncomingMessage} */
  const res = await new Promise((resolve, reject) => {
    const headers = { Authorization: `Bearer ${token}` };
    http.get({ host: '127.0.0.1', port, path: '/api/stream', headers, agent: false }, resolve).on('error', reject);
  });
  let text = '';
  res.setEncoding('utf8').on('data', (chunk) => {
    text += chunk;
  }).on('error', () => {});
  return {
    res,
    text: () => text,
    /** @returns {Array<{ topic: string, data: any }>} */
    events: () => text.split('\n\n').flatMap((block) => {
      const match = /^event: (.+)\ndata: (.+)$/.exec(block);
      return match ? [{ topic: match[1], data: JSON.parse(match[2]) }] : [];
    }),
  };
}

test('the stream reports everything that happens to a run', async (t) => {
  const { port, token, services, llm, api } = await startWorld(t);
  const { engine } = services;
  llm.on({ purpose: 'greet' }, 'Hello\n\nevent: fake\ndata: {}');
  engine.registerKind('greeting', async (ctx) => {
    ctx.progress({ phase: 'asking', percent: 10 });
    const text = await ctx.step('greet', async () => (
      await ctx.services.llm.complete({ role: 'chat', purpose: 'greet', messages: [{ role: 'user', content: 'hi' }] })
    ).text);
    ctx.log('info', text);
    await ctx.human('ok', { kind: 'approval', title: 'Send it?' });
    return { text };
  });
  const stream = await openStream(port, token);
  assert.equal(stream.res.statusCode, 200);
  assert.equal(stream.res.headers['content-type'], 'text/event-stream; charset=utf-8');

  const run = engine.createRun({ kind: 'greeting', title: 'Greeting' });
  assert.equal((await engine.runToCompletion(run.id)).status, 'waiting_human');
  const [task] = (await api('GET', '/api/human-tasks?status=pending')).json.tasks;
  assert.equal((await api('POST', `/api/human-tasks/${task.id}/answer`, { answer: { approved: true } })).status, 200);
  assert.equal((await engine.runToCompletion(run.id)).status, 'succeeded');
  services.bus.emit('project.changed', { runId: run.id }); // not a public topic
  await until(() => stream.events().some((e) => e.data.status === 'succeeded'), 'the end of the run');

  const events = stream.events();
  const statuses = events.filter((e) => e.topic === 'run.status').map((e) => e.data);
  assert.deepEqual(statuses, ['queued', 'running', 'waiting_human', 'queued', 'running', 'succeeded']
    .map((status) => ({ runId: run.id, status })));
  const of = (/** @type {string} */ topic) => events.filter((e) => e.topic === topic).map((e) => e.data);
  assert.deepEqual(of('run.progress')[0], { runId: run.id, progress: { phase: 'asking', percent: 10 } });
  assert.deepEqual(of('human.requested'), [{ taskId: task.id, runId: run.id, title: 'Send it?', kind: 'approval' }]);
  assert.deepEqual(of('human.answered'), [{ taskId: task.id, runId: run.id }]);
  const streamed = of('run.event');
  const { json: stored } = await api('GET', `/api/runs/${run.id}/events`);
  assert.deepEqual(streamed, stored.events, 'the stream and the history agree');
  assert.ok(streamed.some((e) => e.message.includes('event: fake')));
  assert.equal(events.length, statuses.length + streamed.length + of('run.progress').length + 2, 'nothing injected');
  stream.res.destroy();
});

test('the stream sends heartbeats, forgets closed clients and survives odd payloads', async (t) => {
  const { app, services } = await startWorld(t);
  let listeners = 0;
  const { on } = services.bus;
  services.bus.on = (pattern, listener) => {
    listeners++;
    const off = on(pattern, listener);
    return () => {
      listeners--;
      off();
    };
  };
  const server = createServer(app, { port: 0, heartbeatMs: 10 });
  const { port, token } = await server.start();
  assert.equal(listeners, 5);
  const first = await openStream(port, token);
  const second = await openStream(port, token);
  await until(() => (first.text().match(/^: heartbeat$/gm) ?? []).length >= 2, 'two heartbeats');
  first.res.destroy();
  /** @type {any} */
  const circular = {};
  circular.self = circular;
  services.bus.emit('run.event', { id: 1, runId: 'r', data: circular });
  services.bus.emit('run.status', { runId: 'r', status: 'queued' });
  await until(() => second.events().length === 2, 'both events');
  assert.deepEqual(second.events()[0].data, { id: 1, runId: 'r', data: {} });
  const ended = new Promise((resolve) => second.res.on('end', resolve));
  await server.stop();
  await ended;
  assert.equal(listeners, 0);
  const refused = await rawRequest((await startWorld(t)).port, { path: '/api/stream' });
  assert.equal(refused.status, 401);
});

test('a client that does not read is dropped instead of filling the memory', async (t) => {
  const { port, token } = await startWorld(t);
  const headers = { Authorization: `Bearer ${token}` };
  const head = await rawRequest(port, { method: 'HEAD', path: '/api/stream', headers });
  assert.deepEqual([head.status, head.text], [200, ''], 'HEAD ends at once');

  const bus = createEventBus();
  const stream = createEventStream({ bus });
  const server = http.createServer((_req, res) => stream.connect(res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  const client = http.get({ host: '127.0.0.1', port: address.port, agent: false }, (res) => {
    res.on('error', () => {}); // never read
  });
  client.on('error', () => {});
  try {
    await until(() => stream.size() === 1, 'the connection');
    const data = { text: 'x'.repeat(1_000_000) };
    for (let i = 0; i < 100 && stream.size() > 0; i++) {
      bus.emit('run.event', { id: i, runId: 'r', data });
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(stream.size(), 0);
  } finally {
    stream.close();
    client.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('builds and research can be requested', async (t) => {
  const { api, services } = await startWorld(t);
  const input = {
    request: 'A website for my bakery\nwith opening hours', name: 'Bakery', mode: 'auto', kind: 'app',
    gates: { spec: true }, limits: { maxFiles: 10 }, config: { phone: '123' }, research: 'off',
  };
  const { status, json } = await api('POST', '/api/runs', { kind: 'build', input, priority: 3, ignoreWindow: true });
  assert.equal(status, 200);
  const { run } = json;
  assert.deepEqual([run.kind, run.title, run.status], ['build', 'A website for my bakery', 'queued']);
  assert.deepEqual([run.priority, run.ignoreWindow, run.trigger], [3, true, 'manual']);
  assert.deepEqual(run.input, input);
  assert.deepEqual(services.engine.getRun(run.id), run);

  const research = await api('POST', '/api/runs', {
    kind: 'research', title: ' My title ', input: { question: 'What is WAL mode?', depth: 'quick' },
  });
  assert.deepEqual([research.json.run.kind, research.json.run.title], ['research', 'My title']);
  const ask = await api('POST', '/api/research/ask', { question: 'What is WAL mode?' });
  assert.deepEqual([ask.json.run.kind, ask.json.run.title], ['research', 'What is WAL mode?']);
  const deep = { question: 'What is WAL mode?', depth: 'deep', size: 'large' };
  assert.deepEqual((await api('POST', '/api/research/ask', deep)).json.run.input, deep);
  assert.deepEqual((await api('POST', '/api/runs', { kind: 'research', input: deep })).json.run.input, deep);
  const blueprint = services.blueprints.list()[0].manifest.name;
  const known = await api('POST', '/api/runs', { kind: 'build', input: { request: 'a shop', blueprint } });
  assert.equal(known.status, 200);

  const before = services.engine.listRuns().length;
  const build = (/** @type {any} */ extra) => ({ kind: 'build', input: { request: 'a small shop', ...extra } });
  for (const body of [
    {}, { kind: 'build' }, { kind: 'workflow', input: {} }, { kind: 'build', input: 'a shop' }, build({ request: '' }),
    build({ request: ' \n ' }), build({ request: 'abc' }), build({ request: 5 }),
    build({ request: 'x'.repeat(20_001) }),
    build({ mode: 'fast' }), build({ blueprint: 'nope' }), build({ kind: 'game' }), build({ gates: { spec: 1 } }),
    build({ config: [] }), build({ limits: { maxFiles: 0 } }), build({ limits: 5 }), build({ name: 7 }),
    build({ mood: 'x' }),
    { ...build({}), priority: 1.5 }, { ...build({}), ignoreWindow: 'no' }, { ...build({}), title: 5 },
    { kind: 'research', input: { question: ' ' } }, { kind: 'research', input: { question: 'x', depth: 'max' } },
    { kind: 'research', input: { ...deep, size: 'huge' } }, { kind: 'research', input: { ...deep, depth: 'quick' } },
    { kind: 'research', input: { question: 'x', size: 'small' } },
  ]) {
    const reply = await api('POST', '/api/runs', body);
    assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 200));
    assert.ok(reply.json.error.details.errors.length > 0);
  }
  assert.equal((await api('POST', '/api/research/ask', {})).status, 400);
  const sized = await api('POST', '/api/research/ask', { question: 'x', size: 'small' });
  assert.equal(sized.status, 400);
  assert.match(sized.json.error.message, /Only a deep research has a size/);
  assert.equal(services.engine.listRuns().length, before);
});

test('a title is taken from the first line without cutting words or characters', () => {
  assert.equal(titleFrom('  Shop \t page \r\nmore'), 'Shop page');
  const long = titleFrom(`${'word '.repeat(30)}end`);
  assert.match(long, /^(word )+word…$/);
  assert.ok(long.length <= 80);
  assert.equal(titleFrom('🙂'.repeat(100)), `${'🙂'.repeat(79)}…`);
});

test('runs can be listed, inspected and controlled', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const { engine } = services;
  const project = addProject({});
  let isBroken = true;
  engine.registerKind('fragile', async (ctx) => {
    ctx.setProject(project.id);
    await ctx.step('first', () => ({ secretResult: 'do not show' }));
    if (isBroken) throw new TypeError('it broke');
    return ctx.child('sub', { kind: 'leaf', title: 'Leaf', input: {} });
  });
  engine.registerKind('leaf', async () => 1);
  const { id } = engine.createRun({ kind: 'fragile', title: 'Fragile' });
  await engine.runToCompletion(id);

  const failed = await api('GET', `/api/runs/${id}`);
  assert.equal(failed.json.run.error.message, 'it broke');
  assert.doesNotMatch(failed.text, /"stack":"|runs\.test\.js|secretResult/);
  assert.equal(failed.json.project.id, project.id);
  assert.deepEqual(Object.keys(failed.json.steps[0]).sort(), ['attempt', 'finishedAt', 'key', 'startedAt', 'status']);

  isBroken = false;
  assert.equal((await api('POST', `/api/runs/${id}/retry`)).json.run.status, 'queued');
  await engine.runToCompletion(id);
  const done = (await api('GET', `/api/runs/${id}`)).json;
  assert.deepEqual([done.run.status, done.run.output, done.children.length], ['succeeded', 1, 1]);
  assert.equal(done.children[0].title, 'Leaf');
  assert.equal((await api('POST', `/api/runs/${id}/retry`)).status, 409);
  assert.equal((await api('POST', `/api/runs/${id}/pause`)).status, 409);

  const { id: other } = engine.createRun({ kind: 'leaf', title: 'Other' });
  assert.equal((await api('POST', `/api/runs/${other}/pause`)).json.run.status, 'paused');
  assert.equal((await api('POST', `/api/runs/${other}/resume`)).json.run.status, 'queued');
  assert.equal((await api('POST', `/api/runs/${other}/cancel`)).json.run.status, 'cancelled');

  const ids = async (/** @type {string} */ query) =>
    (await api('GET', `/api/runs${query}`)).json.runs.map((/** @type {any} */ r) => r.id);
  assert.equal((await ids('')).length, 3);
  assert.deepEqual(await ids('?status=cancelled,failed'), [other]);
  assert.deepEqual(await ids('?kind=fragile&status='), [id]);
  assert.equal((await ids(`?projectId=${project.id}`)).length, 2);
  assert.equal((await ids('?limit=1&offset=1')).length, 1);
  assert.deepEqual(await ids(`?kind=${encodeURIComponent("' OR 1=1 --")}`), []);
  for (const query of ['?status=done', '?limit=0', '?limit=x', '?offset=-1']) {
    assert.equal((await api('GET', `/api/runs${query}`)).status, 400, query);
  }

  const all = (await api('GET', `/api/runs/${id}/events`)).json.events;
  const page = (await api('GET', `/api/runs/${id}/events?after=${all[1].id}&limit=2`)).json.events;
  assert.deepEqual(page, all.slice(2, 4));
  for (const target of ['', '/events']) assert.equal((await api('GET', `/api/runs/nope${target}`)).status, 404);
  for (const action of ['cancel', 'pause', 'resume', 'retry']) {
    assert.equal((await api('POST', `/api/runs/nope/${action}`)).status, 404);
  }
});

test('"try again" is refused while another run works on the project, and for a project that was deleted', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const { engine, projects } = services;
  const project = addProject({ 'a.txt': 'a' });
  const create = () => engine.createRun({ kind: 'build', title: 'Step', input: { step: { project: project.id, wish: 'x' } }, projectId: project.id });
  const old = create();
  engine.cancelRun(old.id);
  const live = create();
  const refused = await api('POST', `/api/runs/${old.id}/retry`);
  assert.deepEqual([refused.status, refused.json.error.details.runId], [409, live.id]);
  engine.cancelRun(live.id);
  projects.archive(project.id);
  assert.match((await api('POST', `/api/runs/${old.id}/retry`)).json.error.message, /was deleted from the list/);
  assert.equal(engine.getRun(old.id).status, 'cancelled');
});

test('a password in the comment on a step is stored masked; the answer to any other run stays as it was given', async (t) => {
  const { api, services } = await startWorld(t);
  const { engine } = services;
  const comment = 'The owner signs in, password: Qx7kP2vLm9Rt4Wz8';
  for (const kind of ['build', 'ask']) engine.registerKind(kind, (ctx) => ctx.human('q', { kind: 'approval', title: 'Yes?' }));
  const answered = async (/** @type {string} */ kind, /** @type {any} */ input) => {
    const { id } = engine.createRun({ kind, title: 'x', input });
    await engine.runToCompletion(id);
    const [task] = engine.listHumanTasks({ runId: id });
    return (await api('POST', `/api/human-tasks/${task.id}/answer`, { answer: { approved: false, comment } })).json.task.answer;
  };
  const step = await answered('build', { step: { project: 'p', wish: 'x' } });
  assert.deepEqual([step.approved, /Qx7kP2vLm9Rt4Wz8/.test(step.comment), /^The owner signs in/.test(step.comment)], [false, false, true]);
  assert.equal((await answered('ask', { step: 'x' })).comment, comment);
  assert.equal((await answered('build', { request: 'x' })).comment, comment);
});

test('people answer approvals, choices and questions', async (t) => {
  const { api, services } = await startWorld(t);
  const { engine } = services;
  engine.registerKind('ask', (ctx, input) => ctx.human('q', input));
  const ask = async (/** @type {any} */ request) => {
    const run = engine.createRun({ kind: 'ask', title: `Run ${request.kind}`, input: request });
    await engine.runToCompletion(run.id);
    return engine.listHumanTasks({ runId: run.id })[0].id;
  };
  const approval = await ask({ kind: 'approval', title: 'OK?', body: '**really**' });
  const choice = await ask({ kind: 'choice', title: 'Which?', options: [{ value: 'a', label: 'A' }] });
  const input = await ask({
    kind: 'input', title: 'Phone?',
    schema: { type: 'object', required: ['phone'], properties: { phone: { type: 'string' } } },
  });
  const { tasks } = (await api('GET', '/api/human-tasks?status=pending')).json;
  assert.equal(tasks.length, 3);
  assert.equal(tasks.find((/** @type {any} */ task) => task.id === approval).runTitle, 'Run approval');

  const answer = (/** @type {string} */ id, /** @type {any} */ value) =>
    api('POST', `/api/human-tasks/${id}/answer`, { answer: value });
  assert.equal((await answer(approval, { approved: 'yes' })).status, 400);
  assert.equal((await answer(choice, { value: 'b' })).status, 400);
  assert.equal((await answer(input, { phone: 5 })).status, 400);
  assert.equal((await answer(input, undefined)).status, 400);
  assert.equal((await answer('nope', { approved: true })).status, 404);

  const reply = await answer(approval, { approved: false, comment: 'not yet' });
  assert.equal(reply.json.task.status, 'answered');
  assert.equal(reply.json.task.answeredVia, 'dashboard');
  assert.equal((await answer(approval, { approved: true })).status, 409);
  assert.equal((await answer(choice, { value: 'a' })).status, 200);
  assert.equal((await answer(input, { phone: '1' })).status, 200);
  assert.deepEqual((await api('GET', '/api/human-tasks?status=pending')).json.tasks, []);
  assert.equal((await api('GET', '/api/human-tasks')).json.tasks.length, 3);
  assert.equal((await api('GET', '/api/human-tasks?status=open')).status, 400);
});

test('the backlog can be filled, changed and emptied', async (t) => {
  const { api, services } = await startWorld(t);
  const request = 'A tool that renames photos';
  const { item } = (await api('POST', '/api/backlog', { request, mode: 'scratch' })).json;
  assert.deepEqual([item.title, item.kind, item.status], ['A tool that renames photos', 'build', 'pending']);
  assert.deepEqual(item.input, { request: 'A tool that renames photos', mode: 'scratch' });
  const { item: plain } = (await api('POST', '/api/backlog', {
    title: 'Photos', request: 'the same again', priority: 5,
  })).json;
  assert.deepEqual([plain.title, plain.priority, plain.input], ['Photos', 5, { request: 'the same again' }]);
  const { items } = (await api('GET', '/api/backlog')).json;
  assert.deepEqual(items.map((/** @type {any} */ i) => i.id), [plain.id, item.id]);

  const patched = await api('PATCH', `/api/backlog/${item.id}`, { title: 'New', priority: 9, status: 'skipped' });
  const { title, priority, status } = patched.json.item;
  assert.deepEqual([title, priority, status], ['New', 9, 'skipped']);
  for (const patch of [{ status: 'done' }, { status: 'started' }, { priority: 'x' }, { title: ' ' }, { runId: 'x' }]) {
    assert.equal((await api('PATCH', `/api/backlog/${item.id}`, patch)).status, 400, JSON.stringify(patch));
  }
  services.backlog.update(item.id, { status: 'started' });
  assert.equal((await api('PATCH', `/api/backlog/${item.id}`, { status: 'pending' })).status, 409);
  assert.equal((await api('PATCH', '/api/backlog/nope', { title: 'x' })).status, 404);
  assert.equal((await api('POST', '/api/backlog', { title: 'no request' })).status, 400);
  assert.equal((await api('POST', '/api/backlog', { request: '  ' })).status, 400);
  assert.deepEqual((await api('DELETE', `/api/backlog/${item.id}`)).json, { ok: true });
  assert.equal((await api('DELETE', `/api/backlog/${item.id}`)).status, 404);
});
