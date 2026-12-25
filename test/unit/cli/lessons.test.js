// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderLesson } from '../../../src/lessons/format.js';
import { lessonStoreOf } from '../../../src/lessons/service.js';
import { sampleLesson } from '../lessons/sample.js';
import { useCli, writeFile } from './helpers.js';

const BUILTIN = 'contact-details-are-claims';

/** An installation with three built-in lessons. @param {import('node:test').TestContext} t */
function useLessons(t) {
  const cli = useCli(t);
  fs.cpSync(path.join(import.meta.dirname, '../lessons/fixtures'), path.join(cli.root, 'knowledge', 'lessons'), {
    recursive: true,
  });
  const store = (/** @type {(store: import('../../../src/lessons/store.js').LessonStore) => any} */ use) =>
    cli.withApp((app) => use(lessonStoreOf(app.services) ?? assert.fail('no lessons')));
  const propose = () => store((lessons) => lessons.add(sampleLesson(), { origin: { type: 'build', runId: 'run_7' } }));
  return { ...cli, store, propose };
}

test('the list shows the lessons in use and says when proposals wait', async (t) => {
  const { forge, forgeJson, propose } = useLessons(t);
  const before = await forge(['lessons']);
  assert.equal(before.code, 0, before.err);
  assert.match(before.out, new RegExp(`${BUILTIN} .*in use +AutoForge`));
  assert.doesNotMatch(before.out, /wait/);
  await propose();
  const after = await forge(['lessons']);
  assert.doesNotMatch(after.out, /sample-lesson/);
  assert.match(after.out, /1 lesson waits for your decision: forge lessons --proposed/);
  assert.match((await forge(['lessons', '--proposed'])).out, /sample-lesson .*WAITING FOR YOU +build run_7/);
  const { json } = await forgeJson(['lessons', '--all', '--tag', 'uploads', '--kind', 'web']);
  assert.deepEqual(json.lessons.map((/** @type {any} */ l) => [l.id, l.status]), [['sample-lesson', 'proposed']]);
  assert.deepEqual(json.counts, { proposed: 1, active: 3, off: 0 });
  assert.match((await forge(['lessons', '--off'])).out, /No lessons fit this/);
  assert.equal((await forge(['lessons', '--off', '--all'])).code, 2);
  assert.match((await forge(['lessons', '--tag', 'emial'])).err, /Did you mean "email"/);
});

test('words after "lessons" are commands, global switches may stand between, and a typo is explained', async (t) => {
  const { forge } = useLessons(t);
  assert.equal(JSON.parse((await forge(['lessons', '--json', 'show', BUILTIN])).out).lesson.id, BUILTIN);
  const typo = await forge(['lessons', 'aprove', 'x']);
  assert.equal(typo.code, 2);
  assert.match(typo.err, /Did you mean "lessons approve"\?/);
  assert.match((await forge(['lessons', '--help'])).out, /lessons approve <id> +Use a lesson/);
  assert.equal((await forge(['lessons', '--tag', 'chat'])).code, 0);
});

test('a whole lesson is shown, or the closest name', async (t) => {
  const { forge, store } = useLessons(t);
  const { out } = await forge(['lessons', 'show', BUILTIN]);
  const lesson = await store((lessons) => lessons.get(BUILTIN)?.lesson);
  for (const text of [lesson.title, lesson.mistake, ...lesson.rule, lesson.counterCase, ...lesson.check]) {
    assert.ok(out.includes(text), text);
  }
  const missing = await forge(['lessons', 'show', 'contact-details-are-claim']);
  assert.equal(missing.code, 1);
  assert.match(missing.err, new RegExp(`Did you mean "${BUILTIN}"`));
});

test('match explains what a build would get, also when lessons are switched off', async (t) => {
  const { forge, forgeJson, withApp } = useLessons(t);
  const { out } = await forge(['lessons', 'match', 'a', 'shop', 'with', 'a', 'chat', '--kind', 'web']);
  assert.match(out, new RegExp(`1\\. Contact.*\\n +${BUILTIN}\\n +- is about the same topics: customer-data, chat`));
  assert.match((await forge(['lessons', 'match', 'a stone'])).out, /No lesson fits[\s\S]*--kind web/);
  await withApp((app) => app.services.settings.set('lessons.defaults', { enabled: false, maxPerBuild: 1 }));
  assert.match((await forge(['lessons', 'match', 'a chat'])).err, /switched off in the settings/);
  assert.equal((await forgeJson(['lessons', 'match', 'a shop with a chat'])).json.matches.length, 1);
});

test('match shows both choices of a build: for the specification, and for the kind of software', async (t) => {
  const { forge, forgeJson, store } = useLessons(t);
  await store((lessons) => {
    lessons.add(sampleLesson({ id: 'for-pages', applies: ['webhooks'], kinds: ['web'] }), { origin: { type: 'person' }, status: 'active' });
    lessons.add(sampleLesson({ id: 'for-tools', applies: ['webhooks'], kinds: ['cli', 'capability'] }), { origin: { type: 'person' }, status: 'active' });
  });
  const ids = (/** @type {Array<{ id: string }>} */ list) => list.map(({ id }) => id);
  const match = async (/** @type {string[]} */ ...kind) => (await forgeJson(['lessons', 'match', 'receives a webhook', ...kind])).json;
  const cli = await match('--kind', 'cli');
  assert.deepEqual([ids(cli.specification), ids(cli.matches)], [['for-pages', 'for-tools'], ['for-tools']]);
  // Only a capability is known to be one before its specification is written.
  const capability = await match('--kind', 'capability');
  assert.deepEqual([ids(capability.specification), ids(capability.matches)], [['for-tools'], ['for-tools']]);
  const undecided = await match();
  assert.deepEqual(ids(undecided.matches), ids(undecided.specification));

  const { out } = await forge(['lessons', 'match', 'receives a webhook', '--kind', 'cli']);
  assert.match(out, /For the specification:[\s\S]*for-pages[\s\S]*for-tools[\s\S]*the tests and the review \(cli\):[\s\S]*for-tools\n +- see above/);
  assert.match(out, /from its finished specification, so they can differ/);
  assert.match((await forge(['lessons', 'match', 'receives a webhook', '--kind', 'capability'])).out, /For the specification, the files, the tests/);
  assert.doesNotMatch(out, /only gets the lessons for its kind/);
  assert.match((await forge(['lessons', 'match', '--help'])).out, /A build chooses twice/);
});

test('a lesson from a file is used at once, exported and deleted again', async (t) => {
  const { forge, cwd, store } = useLessons(t);
  const markdown = renderLesson(sampleLesson());
  writeFile(path.join(cwd, 'any name.md'), markdown.replaceAll('\n', '\r\n'));
  const added = await forge(['lessons', 'add', 'any name.md']);
  assert.equal(added.code, 0, added.err);
  assert.equal(await store((lessons) => lessons.get('sample-lesson')?.status), 'active');
  assert.equal((await forge(['lessons', 'export', 'sample-lesson'])).out, markdown);
  assert.match((await forge(['lessons', 'add', 'any name.md'])).err, /already is a lesson/);
  assert.equal((await forge(['lessons', 'remove', 'sample-lesson'])).code, 0);
  assert.equal((await forge(['lessons', 'show', 'sample-lesson'])).code, 1);
});

test('a wrong file is refused with every problem and stores nothing', async (t) => {
  const { forge, cwd, store } = useLessons(t);
  writeFile(path.join(cwd, 'wrong.md'), '---\nid: x\ntitle: T\napplies: [cakes]\nkinds: [web]\nseverity: bad\n---\n## Rule\n- R');
  const { code, err } = await forge(['lessons', 'add', 'wrong.md']);
  assert.equal(code, 1);
  for (const part of [/unknown entry "cakes"/, /severity is "bad"/, /source is missing/, /## Mistake is missing/, /README\.md/]) {
    assert.match(err, part);
  }
  assert.match((await forge(['lessons', 'add', 'none.md'])).err, /There is no file/);
  assert.match((await forge(['lessons', 'add', '.'])).err, /is a folder/);
  assert.equal(await store((lessons) => lessons.list().length), 3);
});

test('a proposal is approved with its own command only', async (t) => {
  const { forge, propose, store } = useLessons(t);
  await propose();
  const status = () => store((lessons) => lessons.get('sample-lesson')?.status);
  const on = await forge(['lessons', 'on', 'sample-lesson']);
  assert.equal(on.code, 1);
  assert.match(on.err, /waits for your decision.*lessons approve sample-lesson/);
  assert.equal(await status(), 'proposed');
  assert.match((await forge(['lessons', 'show', 'sample-lesson'])).out, /Discard it: forge lessons remove sample-lesson/);
  assert.equal((await forge(['lessons', 'approve', 'sample-lesson'])).code, 0);
  assert.equal(await status(), 'active');
  assert.match((await forge(['lessons', 'approve', 'sample-lesson'])).err, /already in use/);
});

test('a built-in lesson is switched off and on, not deleted', async (t) => {
  const { forge, store } = useLessons(t);
  const refused = await forge(['lessons', 'remove', BUILTIN]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, new RegExp(`comes with AutoForge and cannot be deleted.*forge lessons off ${BUILTIN}`));
  assert.equal((await forge(['lessons', 'off', BUILTIN])).code, 0);
  assert.equal(await store((lessons) => lessons.get(BUILTIN)?.status), 'off');
  assert.match((await forge(['lessons', '--off'])).out, new RegExp(BUILTIN));
  assert.match((await forge(['lessons', 'approve', BUILTIN])).err, /forge lessons on/);
  assert.equal((await forge(['lessons', 'on', BUILTIN])).code, 0);
  assert.equal(await store((lessons) => lessons.get(BUILTIN)?.status), 'active');
});

test('a damaged lesson is named in the list and can be deleted', async (t) => {
  const { forge, propose, withApp } = useLessons(t);
  await propose();
  await withApp((app) => app.services.db.run("UPDATE lessons SET lesson = '{'"));
  const list = await forge(['lessons']);
  assert.equal(list.code, 0);
  assert.match(list.err, /Skipped the stored lesson "sample-lesson".*lessons remove sample-lesson/);
  assert.equal((await forge(['lessons', 'show', 'sample-lesson'])).code, 1);
  assert.equal((await forge(['lessons', 'remove', 'sample-lesson'])).code, 0);
  assert.equal((await forge(['lessons'])).err, '');
});

test('research search finds lessons only when their collection is named, and its help says so', async (t) => {
  const { forge } = useLessons(t);
  const query = 'claims typed by a visitor';
  assert.match((await forge(['research', 'search', query])).out, /Nothing found/);
  assert.match((await forge(['research', 'search', query, '--collection', 'lessons'])).out, /lesson:contact-details-are-claims/);
  assert.match((await forge(['research', 'search', '--help'])).out, /searched only with\s+--collection lessons/);
});

test('a lesson that a program sent waits like the proposal of a build, and approving it is remembered', async (t) => {
  const { forge, store } = useLessons(t);
  await store((lessons) => lessons.add(sampleLesson(), { origin: { type: 'program' } }));
  assert.match((await forge(['lessons', '--proposed'])).out, /sample-lesson .*WAITING FOR YOU +a program/);
  await store((lessons) => lessons.setStatus('sample-lesson', 'off'));
  assert.equal((await forge(['lessons', 'approve', 'sample-lesson'])).code, 0, 'switched off, and never accepted before');
  assert.equal(await store((lessons) => lessons.get('sample-lesson')?.accepted), true);
});

test('characters that nobody can see are refused in a file and never printed', async (t) => {
  const { forge, cwd, withApp } = useLessons(t);
  const tag = String.fromCodePoint(0xe0041);
  writeFile(path.join(cwd, 'hidden.md'), renderLesson(sampleLesson()).replace('random', `random${tag}`));
  const added = await forge(['lessons', 'add', 'hidden.md']);
  assert.equal(added.code, 1);
  assert.match(added.err, /## Rule bullet 1 contains characters that nobody can see: U\+E0041/);
  // Stored by an earlier version: it is left out, and the message shows the character as text.
  const lesson = { ...sampleLesson(), title: `Fine${tag}`, extra: 1, [`x${tag}`]: 1 };
  await withApp((app) => app.services.db.run("INSERT INTO lessons VALUES ('sample-lesson', ?, 'active', '{\"type\":\"person\"}', 1, 1)", [JSON.stringify(lesson)]));
  for (const args of [['lessons'], ['lessons', 'show', 'sample-lesson'], ['lessons', '--all', '--json'], ['lessons', 'match', 'uploads']]) {
    const { out, err } = await forge(args);
    assert.ok(!`${out}${err}`.includes(tag), args.join(' '));
  }
  assert.equal((await forge(['lessons', 'remove', 'sample-lesson'])).code, 0);
});
