// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeClock } from '../../../src/core/clock.js';
import { openDb } from '../../../src/core/db.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { renderLesson } from '../../../src/lessons/format.js';
import { LESSONS_TABLE_SQL, createLessonStore, lessonHash } from '../../../src/lessons/store.js';
import { useTempDir } from '../../helpers/tmp.js';
import { sampleLesson } from './sample.js';

const BUILTIN = 'contact-details-are-claims';
const BUILTIN_IDS = [BUILTIN, 'limits-count-per-person', 'skipped-is-not-passed'];
/** @type {{ origin: import('../../../src/lessons/store.js').LessonOrigin }} */
const PERSON = { origin: { type: 'person' } };
/** @type {{ origin: import('../../../src/lessons/store.js').LessonOrigin }} */
const BUILD = { origin: { type: 'build', runId: 'run_1', projectId: 'prj_1' } };

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const builtinDir = path.join(useTempDir(t), 'lessons');
  fs.cpSync(path.join(import.meta.dirname, 'fixtures'), builtinDir, { recursive: true });
  // Not the migrated test database: the table must come from LESSONS_TABLE_SQL alone.
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec(LESSONS_TABLE_SQL);
  const clock = createFakeClock();
  /** @type {string[]} */
  const warnings = [];
  const logger = { warn: (/** @type {string} */ message) => void warnings.push(message) };
  const open = () => createLessonStore({ db, builtinDir, clock, logger });
  return { builtinDir, db, clock, warnings, open, store: open() };
}

const activeIds = (/** @type {import('../../../src/lessons/store.js').LessonStore} */ store) =>
  store.active().map((lesson) => lesson.id);

test('built-in lessons are read from all folders', (t) => {
  const { store, warnings } = setup(t);
  assert.deepEqual(store.list().map((record) => record.lesson.id), BUILTIN_IDS);
  const record = store.get(BUILTIN);
  assert.equal(record?.status, 'active');
  assert.deepEqual(record?.origin, { type: 'builtin' });
  assert.equal(record?.accepted, true);
  assert.equal(record?.file, `chat/${BUILTIN}.md`);
  assert.equal(store.get('unknown'), null);
  assert.deepEqual(warnings, []);
});

test('a broken file costs one warning and nothing else; reload reads the files again', (t) => {
  const { store, builtinDir, warnings } = setup(t);
  fs.writeFileSync(path.join(builtinDir, 'broken.md'), 'no lesson');
  fs.writeFileSync(path.join(builtinDir, 'README.md'), 'about this folder');
  fs.mkdirSync(path.join(builtinDir, 'twin'));
  fs.copyFileSync(path.join(builtinDir, 'chat', `${BUILTIN}.md`), path.join(builtinDir, 'twin', `${BUILTIN}.md`));
  fs.writeFileSync(path.join(builtinDir, 'sample-lesson.md'), renderLesson(sampleLesson()));
  assert.equal(store.get('sample-lesson'), null);
  store.reload();
  assert.deepEqual(activeIds(store), [BUILTIN, 'limits-count-per-person', 'sample-lesson', 'skipped-is-not-passed']);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /broken\.md.*front matter is missing/);
  assert.match(warnings[1], /twin\/contact-details-are-claims\.md has the same id as chat\//);
});

test('a missing folder does not stop the start', (t) => {
  const { db, clock } = setup(t);
  /** @type {string[]} */
  const warnings = [];
  const logger = { warn: (/** @type {string} */ message) => void warnings.push(message) };
  const store = createLessonStore({ db, builtinDir: path.join(useTempDir(t), 'none'), clock, logger });
  assert.deepEqual(store.list(), []);
  assert.equal(warnings.length, 1);
});

test('a lesson of a person is active at once and survives a restart', (t) => {
  const { store, open } = setup(t);
  const added = store.add(sampleLesson({ mistake: ' It broke.\n' }), PERSON);
  assert.equal(added.status, 'active');
  assert.equal(added.lesson.mistake, 'It broke.');
  assert.deepEqual(open().get('sample-lesson'), added);
  assert.ok(activeIds(store).includes('sample-lesson'));
  assert.equal(store.add(sampleLesson({ id: 'later' }), { ...PERSON, status: 'off' }).status, 'off');
  assert.ok(!activeIds(store).includes('later'));
});

test('a lesson proposed by a build is not active until a person accepts it', (t) => {
  const { store, open } = setup(t);
  const added = store.add(sampleLesson(), BUILD);
  assert.equal(added.status, 'proposed');
  assert.deepEqual(added.origin, BUILD.origin);
  assert.deepEqual(activeIds(open()), BUILTIN_IDS);
  assert.deepEqual(store.match({ text: 'uploads' }), []);
  assert.deepEqual(store.list({ status: 'proposed' }), [added]);
  assert.throws(() => store.add(sampleLesson({ id: 'eager' }), { ...BUILD, status: 'active' }), ValidationError);
  assert.equal(store.get('eager'), null);

  store.setStatus('sample-lesson', 'active');
  assert.equal(store.match({ text: 'uploads', kind: 'web' })[0].lesson.id, 'sample-lesson');
});

test('refuses existing ids, invalid lessons and unknown origins', (t) => {
  const { store } = setup(t);
  store.add(sampleLesson(), PERSON);
  assert.throws(() => store.add(sampleLesson(), BUILD), ConflictError);
  assert.throws(() => store.add(sampleLesson({ id: BUILTIN }), PERSON), ConflictError);
  assert.throws(() => store.add(sampleLesson({ id: 'x', applies: ['nonsense'] }), PERSON), /unknown entry "nonsense"/);
  assert.throws(() => store.add(sampleLesson({ id: 'x' }), { origin: { type: 'builtin' } }), ValidationError);
  assert.throws(() => store.add(sampleLesson({ id: 'x' }), /** @type {any} */ ({})), ValidationError);
  assert.equal(store.list().length, 4);
});

test('a built-in lesson is switched off and on; that survives reload and restart', (t) => {
  const { store, open, db, clock } = setup(t);
  assert.equal(store.setStatus(BUILTIN, 'off').status, 'off');
  store.reload();
  for (const current of [store, open()]) {
    assert.deepEqual(activeIds(current), BUILTIN_IDS.slice(1));
    assert.deepEqual(current.list({ status: 'off' }).map((record) => record.origin.type), ['builtin']);
  }
  const before = db.get('SELECT lesson, created_at, updated_at FROM lessons');
  assert.equal(before?.lesson, null);
  clock.advance(5);
  assert.equal(store.setStatus(BUILTIN, 'active').status, 'active');
  const after = db.get('SELECT lesson, created_at, updated_at FROM lessons');
  assert.deepEqual(after, { ...before, updated_at: clock.now() });
  assert.deepEqual(activeIds(open()), BUILTIN_IDS);
  assert.throws(() => store.setStatus(BUILTIN, 'proposed'), ConflictError);
  assert.throws(() => store.setStatus(BUILTIN, /** @type {any} */ ('gone')), ValidationError);
  assert.throws(() => store.setStatus('unknown', 'off'), NotFoundError);
});

test('only stored lessons can be removed', (t) => {
  const { store } = setup(t);
  store.add(sampleLesson(), PERSON);
  store.remove('sample-lesson');
  assert.equal(store.get('sample-lesson'), null);
  assert.throws(() => store.remove('sample-lesson'), NotFoundError);
  store.setStatus(BUILTIN, 'off');
  assert.throws(() => store.remove(BUILTIN), { code: 'E_CONFLICT', message: /switch it off instead/ });
  assert.equal(store.get(BUILTIN)?.status, 'off');
});

test('an update that brings a built-in lesson with a stored id', (t) => {
  const { store, builtinDir } = setup(t);
  store.add(sampleLesson({ title: 'Proposed wording' }), BUILD);
  const shipped = renderLesson(sampleLesson({ title: 'Built-in wording' }));
  fs.writeFileSync(path.join(builtinDir, 'sample-lesson.md'), shipped);
  store.reload();
  const title = () => store.active().find((lesson) => lesson.id === 'sample-lesson')?.title;
  assert.equal(store.get('sample-lesson')?.lesson.title, 'Proposed wording');
  assert.equal(title(), 'Built-in wording', 'a proposal does not silence it');
  store.setStatus('sample-lesson', 'active');
  assert.equal(title(), 'Proposed wording');
  store.remove('sample-lesson');
  assert.equal(title(), 'Built-in wording');
});

test('an override outlives its built-in lesson without blocking the id', (t) => {
  const { store, builtinDir } = setup(t);
  store.setStatus(BUILTIN, 'off');
  fs.rmSync(path.join(builtinDir, 'chat', `${BUILTIN}.md`));
  store.reload();
  assert.equal(store.get(BUILTIN), null);
  assert.equal(store.add(sampleLesson({ id: BUILTIN }), PERSON).status, 'active');
});

test('an unreadable row is skipped with a warning and can be removed', (t) => {
  const { store, db, warnings } = setup(t);
  store.add(sampleLesson(), PERSON);
  db.run("UPDATE lessons SET lesson = '{'");
  assert.deepEqual(activeIds(store), BUILTIN_IDS);
  assert.match(warnings[0], /stored lesson "sample-lesson"/);
  store.remove('sample-lesson');
  assert.equal(store.list().length, 3);
});

test('callers get copies', (t) => {
  const { store } = setup(t);
  store.active()[0].rule.length = 0;
  store.list()[0].lesson.applies.push('cli');
  assert.equal(store.get(BUILTIN)?.lesson.rule.length, 2);
  assert.equal(store.get(BUILTIN)?.lesson.applies.length, 3);
});

test('counts by status, and what was skipped, with one line in the log however often it is read', (t) => {
  const { store, builtinDir, db, warnings } = setup(t);
  store.add(sampleLesson(), BUILD);
  store.add(sampleLesson({ id: 'mine' }), PERSON);
  store.setStatus(BUILTIN, 'off');
  assert.deepEqual(store.counts(), { proposed: 1, active: 3, off: 1 });
  assert.deepEqual(store.skipped(), []);

  fs.writeFileSync(path.join(builtinDir, 'broken.md'), 'no lesson');
  db.run("UPDATE lessons SET lesson = '{}' WHERE id = 'mine'");
  db.run(`UPDATE lessons SET origin = '{"type":"build","runId":{}}' WHERE id = 'sample-lesson'`);
  store.reload();
  for (let i = 0; i < 3; i++) store.active();
  assert.deepEqual(store.skipped().map(({ where, id }) => [where, id]), [
    ['broken.md', undefined], ['database', 'mine'], ['database', 'sample-lesson'],
  ]);
  assert.equal(warnings.length, 3);
  store.remove('mine');
  assert.deepEqual(store.skipped().map(({ id }) => id), [undefined, 'sample-lesson']);
});

test('every change is announced after it is stored, and a failing listener changes nothing', (t) => {
  const { db, builtinDir, clock, warnings } = setup(t);
  /** @type {string[]} */
  const seen = [];
  const store = createLessonStore({
    db, builtinDir, clock, logger: { warn: (message) => void warnings.push(message) },
    onChange() {
      seen.push(String(db.get("SELECT status FROM lessons WHERE id = 'sample-lesson'")?.status));
      throw new Error('disk full');
    },
  });
  assert.deepEqual(seen, [], 'reading at the start is no change');
  assert.equal(store.add(sampleLesson(), BUILD).status, 'proposed');
  assert.equal(store.setStatus('sample-lesson', 'active').status, 'active');
  store.remove('sample-lesson');
  store.reload();
  assert.deepEqual(seen, ['proposed', 'active', 'off', 'off'], 'the name of the deleted lesson stays');
  assert.equal(store.get('sample-lesson'), null);
  assert.match(warnings[0], /lessons were changed.*disk full/);
});

/** @type {{ origin: import('../../../src/lessons/store.js').LessonOrigin }} */
const PROGRAM = { origin: { type: 'program' } };

test('what a program sends waits for a person, whatever it says about it', (t) => {
  const { store, open } = setup(t);
  const added = store.add(sampleLesson(), PROGRAM);
  assert.deepEqual([added.status, added.origin, added.accepted], ['proposed', { type: 'program' }, false]);
  assert.throws(() => store.add(sampleLesson({ id: 'eager' }), { ...PROGRAM, status: 'active' }), ValidationError);
  assert.deepEqual(activeIds(open()), BUILTIN_IDS);
});

test('acceptance is remembered while a lesson is off; without a person nobody has accepted it', (t) => {
  const { store, open } = setup(t);
  store.add(sampleLesson(), BUILD);
  store.setStatus('sample-lesson', 'off', { by: 'person' });
  assert.equal(store.get('sample-lesson')?.accepted, false, 'switching off is no approval');
  store.setStatus('sample-lesson', 'active');
  assert.equal(store.get('sample-lesson')?.accepted, false, 'an automatic approval is not a person');
  store.setStatus('sample-lesson', 'active', { by: 'person' });
  store.setStatus('sample-lesson', 'off');
  assert.deepEqual([open().get('sample-lesson')?.accepted, open().get('sample-lesson')?.origin], [true, BUILD.origin]);
  store.add(sampleLesson({ id: 'mine' }), PERSON);
  assert.equal(store.setStatus('mine', 'off').accepted, true);
});

test('a discarded proposal that is sent again is the same proposal; another text or a person makes it a new lesson', (t) => {
  const { store } = setup(t);
  store.add(sampleLesson(), BUILD);
  store.setStatus('sample-lesson', 'active', { by: 'person' });
  store.remove('sample-lesson');
  const again = store.add(sampleLesson(), PROGRAM);
  assert.deepEqual([again.status, again.origin, again.accepted], ['proposed', BUILD.origin, false]);
  assert.equal(store.get('sample-lesson')?.accepted, false, 'the approval went with the lesson');

  store.remove('sample-lesson');
  assert.deepEqual(store.add(sampleLesson({ mistake: 'Another story.' }), PROGRAM).origin, { type: 'program' });
  store.remove('sample-lesson');
  assert.deepEqual([store.add(sampleLesson(), PERSON).status, store.get('sample-lesson')?.accepted], ['active', true]);
  store.remove('sample-lesson');
  assert.deepEqual(store.add(sampleLesson(), PROGRAM).origin, { type: 'program' }, 'nothing is passed off as written by the owner');
});

test('the name of a deleted lesson can still be read, and nothing else of it comes back', (t) => {
  const { store, open, db, warnings } = setup(t);
  store.add(sampleLesson(), PERSON);
  assert.deepEqual(store.nameOf('sample-lesson'), { id: 'sample-lesson', title: sampleLesson().title, status: 'active' });
  store.setStatus(BUILTIN, 'off');
  assert.equal(store.nameOf(BUILTIN)?.status, 'off');
  store.remove('sample-lesson');
  for (const current of [store, open()]) {
    assert.deepEqual(current.nameOf('sample-lesson'), { id: 'sample-lesson', title: sampleLesson().title, status: 'removed' });
    assert.equal(current.get('sample-lesson'), null);
    assert.ok(!current.list().some((record) => record.lesson.id === 'sample-lesson'));
    assert.deepEqual(current.counts(), { proposed: 0, active: 2, off: 1 });
    assert.deepEqual(current.match({ text: 'uploads', kind: 'web' }).filter(({ lesson }) => lesson.id === 'sample-lesson'), []);
    assert.deepEqual(current.skipped(), []);
    assert.throws(() => current.setStatus('sample-lesson', 'active'), NotFoundError);
    assert.throws(() => current.remove('sample-lesson'), NotFoundError);
    assert.equal(current.nameOf('never-existed'), null);
  }
  assert.ok(!JSON.stringify(db.all('SELECT * FROM lessons')).includes(sampleLesson().mistake), 'the text is really deleted');
  assert.deepEqual(warnings, []);
});

test('a built-in lesson can use the id of a deleted one', (t) => {
  const { store, builtinDir } = setup(t);
  store.add(sampleLesson(), PERSON);
  store.remove('sample-lesson');
  fs.writeFileSync(path.join(builtinDir, 'sample-lesson.md'), renderLesson(sampleLesson({ title: 'Built in now' })));
  store.reload();
  assert.deepEqual([store.get('sample-lesson')?.status, store.nameOf('sample-lesson')?.title], ['active', 'Built in now']);
  assert.equal(store.setStatus('sample-lesson', 'off').origin.type, 'builtin');
  assert.equal(store.get('sample-lesson')?.status, 'off');
  assert.equal(store.setStatus('sample-lesson', 'active').status, 'active');
});

test('a decision about something else than what is stored changes nothing; one about the same goes through', (t) => {
  const { store } = setup(t);
  const { lesson } = store.add(sampleLesson(), BUILD);
  const shown = { hash: lessonHash(lesson), status: /** @type {const} */ ('proposed') };
  store.setStatus('sample-lesson', 'active', { by: 'person', shown });
  assert.throws(() => store.remove('sample-lesson', { shown }), { code: 'E_CONFLICT', message: /is in use by now/ });
  assert.equal(store.get('sample-lesson')?.status, 'active');

  store.remove('sample-lesson', { shown: { ...shown, status: 'active' } });
  store.add(sampleLesson({ mistake: 'Something else.' }), BUILD);
  assert.throws(() => store.setStatus('sample-lesson', 'active', { by: 'person', shown }), { code: 'E_CONFLICT', message: /another text now/ });
  assert.deepEqual([store.get('sample-lesson')?.status, store.get('sample-lesson')?.accepted], ['proposed', false]);
});
