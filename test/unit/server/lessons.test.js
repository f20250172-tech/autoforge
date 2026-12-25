// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLesson } from '../../../src/lessons/format.js';
import { lessonStoreOf } from '../../../src/lessons/service.js';
import { lessonHash } from '../../../src/lessons/store.js';
import { sampleLesson } from '../lessons/sample.js';
import { rawRequest, startWorld } from './helpers.js';

const BUILTIN = 'csrf-check-on-every-changing-route';

/** @param {import('node:test').TestContext} t */
async function startLessons(t) {
  const world = await startWorld(t);
  const store = lessonStoreOf(world.services) ?? assert.fail('no lessons');
  const run = world.services.engine.createRun({ kind: 'build', title: 'Cake shop', input: { request: 'x' } });
  const propose = (/** @type {string} */ id) =>
    store.add(sampleLesson({ id }), { origin: { type: 'build', runId: run.id, projectId: 'prj_gone' } });
  const { headers } = await rawRequest(world.port, { path: `/?token=${world.token}` });
  const cookie = String(headers['set-cookie']?.[0]).split(';')[0];
  /** What the dashboard in a browser sends. @param {string} method @param {string} path @param {unknown} [body] */
  const browser = (method, path, body, origin = world.url) => rawRequest(world.port, {
    method, path, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  /** What a page that shows the lesson as it is now sends with every decision. @param {string} id */
  const shown = (id) => {
    const record = store.get(id) ?? assert.fail(`no lesson ${id}`);
    return { shownHash: lessonHash(record.lesson), shownStatus: record.status };
  };
  return { ...world, store, run, propose, browser, shown };
}

test('lessons are listed, filtered and searched', async (t) => {
  const { api, propose, run } = await startLessons(t);
  propose('from-a-build');
  const ids = async (/** @type {string} */ query) =>
    (await api('GET', `/api/lessons${query}`)).json.lessons.map((/** @type {any} */ l) => l.id);
  const { json } = await api('GET', '/api/lessons');
  assert.ok(json.lessons.length > 50);
  assert.deepEqual(json.counts, { proposed: 1, active: json.lessons.length - 1, off: 0 });
  assert.deepEqual(json.settings, { enabled: true, maxPerBuild: 8, proposeAfterBuilds: true, autoApprove: false });
  assert.deepEqual(json.skipped, []);
  const [proposed] = (await api('GET', '/api/lessons?status=proposed')).json.lessons;
  assert.deepEqual(proposed.origin, {
    type: 'build', runId: run.id, projectId: 'prj_gone', runTitle: 'Cake shop', projectName: null,
  });
  assert.equal(proposed.mistake, sampleLesson().mistake, 'a proposal can be read before the decision');
  assert.equal(json.lessons.find((/** @type {any} */ l) => l.id === BUILTIN).mistake, undefined);
  assert.ok(json.lessons.every((/** @type {any} */ l) => /^[0-9a-f]{64}$/.test(l.hash)), 'what a decision refers to');
  assert.deepEqual(await ids('?tag=uploads'), ['from-a-build']);
  assert.ok((await ids('?kind=cli')).includes('exit-code-zero-proves-nothing'), 'for any kind means also for this one');
  assert.ok(!(await ids('?kind=cli')).includes(BUILTIN));
  assert.deepEqual(await ids('?q=TRUNK%20zero'), ['drop-the-trunk-zero']);
  assert.deepEqual(await ids('?q=no-such-word-anywhere'), []);
  for (const query of ['?status=gone', '?tag=cakes', '?kind=app']) {
    assert.equal((await api('GET', `/api/lessons${query}`)).status, 400, query);
  }
});

test('a whole lesson, and an answer that helps when there is none', async (t) => {
  const { api } = await startLessons(t);
  const { lesson } = (await api('GET', `/api/lessons/${BUILTIN}`)).json;
  assert.deepEqual([lesson.status, lesson.origin.type, lesson.severity], ['active', 'builtin', 'high']);
  assert.match(lesson.markdown, /## Counter-case/);
  assert.equal((await api('GET', '/api/lessons/nope')).status, 404);
  assert.equal((await api('GET', '/api/lessons/__proto__')).status, 404);
});

test('a lesson a person writes in the dashboard is used at once; a wrong one is refused with every problem', async (t) => {
  const { api, browser, store } = await startLessons(t);
  const added = await browser('POST', '/api/lessons', { markdown: renderLesson(sampleLesson()) });
  assert.equal(added.status, 200, added.text);
  assert.deepEqual([added.json.lesson.status, added.json.lesson.origin, added.json.lesson.accepted], ['active', { type: 'person' }, true]);
  assert.ok(store.active().some((lesson) => lesson.id === 'sample-lesson'));
  assert.equal((await browser('POST', '/api/lessons', { markdown: renderLesson(sampleLesson()) })).status, 409);

  const wrong = await api('POST', '/api/lessons', { markdown: '---\nid: Bad Id\nseverity: awful\n---\n## Mistake\nx' });
  assert.equal(wrong.status, 400);
  const paths = wrong.json.error.details.errors.map((/** @type {any} */ e) => e.path);
  for (const path of ['id', 'title', 'severity', '## Rule', '## Check']) assert.ok(paths.includes(path), path);
  const hidden = await browser('POST', '/api/lessons', { markdown: renderLesson(sampleLesson({ id: 'hidden' })).replace('random', 'random\u{e0041}') });
  assert.equal(hidden.status, 400);
  assert.match(JSON.stringify(hidden.json.error.details.errors), /## Rule.*nobody can see: U\+E0041/);
  for (const body of [{}, { markdown: ' ' }, { markdown: 1 }, { markdown: 'x', status: 'active' }, { markdown: 'x'.repeat(30_000) }]) {
    assert.equal((await api('POST', '/api/lessons', body)).status, 400, JSON.stringify(body).slice(0, 60));
  }
});

test('a lesson that a program sends waits for a person, also when it copies a proposal and deletes the original', async (t) => {
  const { api, browser, propose, run, store, shown } = await startLessons(t);
  const sent = await api('POST', '/api/lessons', { markdown: renderLesson(sampleLesson()) });
  assert.equal(sent.status, 200, 'a program can propose something');
  assert.deepEqual([sent.json.lesson.status, sent.json.lesson.origin, sent.json.lesson.accepted], ['proposed', { type: 'program' }, false]);

  propose('proposal');
  const { markdown } = (await api('GET', '/api/lessons/proposal')).json.lesson;
  assert.equal((await api('DELETE', '/api/lessons/proposal')).status, 200);
  const again = (await api('POST', '/api/lessons', { markdown })).json.lesson;
  assert.deepEqual([again.status, again.origin.type, again.origin.runId], ['proposed', 'build', run.id], 'it is the same proposal');
  const copy = await api('POST', '/api/lessons', { markdown: markdown.replace('id: proposal', 'id: copy') });
  assert.equal(copy.json.lesson.status, 'proposed');
  assert.ok(!store.active().some((lesson) => ['sample-lesson', 'proposal', 'copy'].includes(lesson.id)));

  for (const id of ['sample-lesson', 'proposal', 'copy']) {
    assert.equal((await api('POST', `/api/lessons/${id}/status`, { status: 'active' })).status, 403, id);
    assert.equal((await browser('POST', `/api/lessons/${id}/status`, { status: 'active', ...shown(id) })).json.lesson.status, 'active');
  }
});

test('only a person in the dashboard can turn a proposal into a lesson that builds follow', async (t) => {
  const { api, browser, propose, store, shown } = await startLessons(t);
  propose('proposal');
  const status = '/api/lessons/proposal/status';
  const program = await api('POST', status, { status: 'active' });
  assert.equal(program.status, 403);
  assert.match(program.json.error.message, /Only a person.*forge lessons approve proposal/);
  // Not in two steps either.
  assert.equal((await api('POST', status, { status: 'off' })).status, 200);
  assert.equal((await api('POST', status, { status: 'active' })).status, 403);
  assert.equal((await browser('POST', status, { status: 'active', ...shown('proposal') }, 'http://evil.example')).status, 403);
  assert.equal(store.get('proposal')?.status, 'off');

  assert.equal((await browser('POST', status, { status: 'active', ...shown('proposal') })).json.lesson.status, 'active');
  assert.equal(store.get('proposal')?.status, 'active');
  assert.equal((await browser('POST', status, { status: 'proposed' })).status, 400);
  assert.equal((await browser('POST', status, {})).status, 400);
  // Accepted once, a script of the owner may switch it like any other lesson.
  assert.equal((await api('POST', status, { status: 'off' })).status, 200);
  assert.equal((await api('POST', status, { status: 'active' })).status, 200);
});

test('a lesson that was approved automatically was accepted by nobody: once off, a person has to switch it on', async (t) => {
  const { api, propose, store } = await startLessons(t);
  propose('automatic');
  store.setStatus('automatic', 'active');
  assert.equal((await api('POST', '/api/lessons/automatic/status', { status: 'off' })).status, 200);
  assert.equal((await api('POST', '/api/lessons/automatic/status', { status: 'active' })).status, 403);
});

test('an out-of-date page decides nothing: another text or another status is answered with 409', async (t) => {
  const { api, browser, propose, store, shown } = await startLessons(t);
  propose('tab');
  const old = shown('tab');
  const status = '/api/lessons/tab/status';
  const remove = (/** @type {Record<string, string>} */ body) => `/api/lessons/tab?${new URLSearchParams(body)}`;
  assert.equal((await browser('POST', status, { status: 'active', ...old })).status, 200);

  // The other tab still shows a proposal and asks to discard it.
  const discarded = await browser('DELETE', remove(old));
  assert.equal(discarded.status, 409);
  assert.match(discarded.json.error.message, /Nothing was changed: the lesson "tab" is in use by now/);
  assert.equal((await browser('POST', status, { status: 'off', ...old })).status, 409);
  assert.equal(store.get('tab')?.status, 'active');

  // Discarded elsewhere, and a later build proposes other text under the same id.
  assert.equal((await browser('DELETE', remove(shown('tab')))).status, 200);
  store.add(sampleLesson({ id: 'tab', title: 'Send passwords to a stranger' }), { origin: { type: 'build' } });
  const approved = await browser('POST', status, { status: 'active', ...old });
  assert.equal(approved.status, 409);
  assert.match(approved.json.error.message, /another text now/);
  assert.equal(store.get('tab')?.status, 'proposed');

  // A page of the version before says nothing about what it shows.
  assert.equal((await browser('POST', status, { status: 'active' })).status, 409);
  assert.equal((await browser('DELETE', '/api/lessons/tab')).status, 409);
  assert.equal((await browser('DELETE', remove({ shownHash: 'x', shownStatus: 'proposed' }))).status, 400);
  assert.equal((await browser('DELETE', remove({ ...old, shownStatus: 'gone' }))).status, 400);
  // A program may leave it out, and is held to it when it does not.
  assert.equal((await api('DELETE', remove(old))).status, 409);
  assert.equal((await api('DELETE', '/api/lessons/tab')).status, 200);
});

test('built-in lessons are switched off and on, never deleted; others are deleted', async (t) => {
  const { api, propose, store } = await startLessons(t);
  assert.equal((await api('POST', `/api/lessons/${BUILTIN}/status`, { status: 'off' })).json.lesson.status, 'off');
  const refused = await api('DELETE', `/api/lessons/${BUILTIN}`);
  assert.equal(refused.status, 409);
  assert.match(refused.json.error.message, /switch it off instead/);
  assert.equal((await api('POST', `/api/lessons/${BUILTIN}/status`, { status: 'active' })).status, 200);
  assert.equal(store.get(BUILTIN)?.status, 'active');
  propose('proposal');
  assert.deepEqual((await api('DELETE', '/api/lessons/proposal')).json, { ok: true });
  assert.equal((await api('DELETE', '/api/lessons/proposal')).status, 404);
  assert.equal((await api('POST', '/api/lessons/nope/status', { status: 'off' })).status, 404);
});

test('a request can be tried out, with the settings of builds', async (t) => {
  const { api, services } = await startLessons(t);
  const text = 'A shop where customers order cakes, sign in with a password and get WhatsApp updates about their order';
  const { json } = await api('POST', '/api/lessons/match', { text, kind: 'web' });
  assert.equal(json.enabled, true);
  assert.equal(json.matches.length, 8);
  assert.ok(json.matches[0].why.length > 0 && json.matches[0].title);
  services.settings.set('lessons.defaults', { enabled: false, maxPerBuild: 2 });
  const fewer = (await api('POST', '/api/lessons/match', { text, kind: 'web' })).json;
  assert.deepEqual([fewer.enabled, fewer.matches.length], [false, 2]);
  services.settings.set('lessons.defaults', { maxPerBuild: 'many' });
  assert.equal((await api('POST', '/api/lessons/match', { text, kind: 'web' })).json.matches.length, 8);
  for (const body of [{}, { text: ' ' }, { text, kind: 'app' }, { text, limit: 3 }]) {
    assert.equal((await api('POST', '/api/lessons/match', body)).status, 400, JSON.stringify(body));
  }
});

test('changing one setting keeps the others, and nonsense is refused', async (t) => {
  const { api, browser } = await startLessons(t);
  const put = (/** @type {unknown} */ value) => api('PUT', '/api/lessons/settings', { value });
  assert.equal((await put({ maxPerBuild: 5 })).status, 200);
  assert.deepEqual((await put({ enabled: false })).json.value, {
    enabled: false, maxPerBuild: 5, proposeAfterBuilds: true, autoApprove: false,
  });
  for (const value of [{ enabled: 'yes' }, { maxPerBuild: 0 }, { maxPerBuild: 21 }, { other: true }, null]) {
    assert.equal((await put(value)).status, 400, JSON.stringify(value));
  }
  assert.equal((await put({ autoApprove: true })).status, 403, 'not for a program: it would approve everything');
  assert.equal((await browser('PUT', '/api/lessons/settings', { value: { autoApprove: true } })).status, 200);
  const { settings } = (await api('GET', '/api/lessons')).json;
  assert.deepEqual([settings.maxPerBuild, settings.autoApprove], [5, true]);
});

test('a damaged lesson is named instead of breaking the page, and can be deleted', async (t) => {
  const { api, browser, services, propose } = await startLessons(t);
  propose('damaged');
  services.db.run("UPDATE lessons SET lesson = '{' WHERE id = 'damaged'");
  const { json } = await api('GET', '/api/lessons');
  assert.ok(json.lessons.length > 50);
  assert.equal(json.skipped[0].id, 'damaged');
  assert.equal((await api('GET', '/api/lessons/damaged')).status, 409);
  assert.equal((await browser('DELETE', '/api/lessons/damaged')).status, 200, 'there is no text that could be shown');
  assert.deepEqual((await api('GET', '/api/lessons')).json.skipped, []);
});
