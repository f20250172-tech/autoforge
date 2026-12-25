// @ts-check
/** The lesson store inside the app: migration, start with damaged data, and the copy in the research base. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../../src/app.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { createResearchBase } from '../../../src/research/kb.js';
import { createLessonService, lessonStoreOf, syncResearch } from '../../../src/lessons/service.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';
import { sampleLesson } from './sample.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const BUILTIN = 'contact-details-are-claims';
const PERSON = { origin: /** @type {const} */ ({ type: 'person' }) };
const BUILD = { origin: /** @type {const} */ ({ type: 'build', runId: 'run_1' }) };

/** @param {import('node:test').TestContext} t @param {{ withLessons?: boolean }} [options] */
function setup(t, { withLessons = true } = {}) {
  const dir = useTempDir(t);
  const root = path.join(dir, 'install');
  const builtinDir = path.join(root, 'knowledge', 'lessons');
  fs.mkdirSync(root);
  if (withLessons) fs.cpSync(FIXTURES, builtinDir, { recursive: true });
  return { dir, root, home: path.join(dir, 'home'), builtinDir };
}

/** @param {{ root: string, home: string, dir: string }} place @param {(services: any, warnings: string[]) => void} use */
async function withApp({ root, home, dir }, use) {
  /** @type {string[]} */
  const warnings = [];
  /** @type {import('../../../src/types.js').Logger} */
  const logger = {
    debug() {}, info() {}, error() {}, warn: (message) => void warnings.push(message), child: () => logger,
  };
  const app = await createApp({
    root, home, logger, llm: createMockLlm(), loadCapabilities: false, env: { FORGE_PROJECTS: path.join(dir, 'p') },
  });
  try {
    use({ ...app.services, lessons: lessonStoreOf(app.services) }, warnings);
  } finally {
    await app.close();
  }
}

/** @param {import('../../../src/types.js').ResearchBase} research */
const copied = (research) =>
  research.listSources({ collection: 'lessons', limit: 500 }).map((source) => source.uri).sort();

test('the app starts with its lessons; decisions and research copies survive a restart', async (t) => {
  const place = setup(t);
  await withApp(place, ({ lessons, research }, warnings) => {
    assert.equal(lessons.list().length, 3);
    assert.equal(copied(research).length, 3);
    lessons.setStatus(BUILTIN, 'off');
    lessons.add(sampleLesson(), PERSON);
    // The folder for temporary files may have "lesson" in its name.
    const texts = warnings.map((message) => message.replaceAll(os.tmpdir(), ''));
    assert.deepEqual(texts.filter((message) => /lesson/i.test(message)), []);
  });
  await withApp(place, ({ lessons, research }) => {
    assert.equal(lessons.get(BUILTIN).status, 'off');
    assert.equal(lessons.get('sample-lesson').status, 'active');
    const uris = copied(research);
    assert.equal(uris.length, 3);
    assert.ok(uris.includes('lesson:sample-lesson') && !uris.includes(`lesson:${BUILTIN}`));
  });
});

test('damaged files, damaged rows or no folder at all: the app starts and says what it left out', async (t) => {
  const place = setup(t);
  await withApp(place, ({ lessons }) => void lessons.add(sampleLesson(), PERSON));
  fs.writeFileSync(path.join(place.builtinDir, 'broken.md'), Buffer.from([0, 255, 1]));
  await withApp(place, ({ db }) => void db.run("UPDATE lessons SET lesson = 'x'"));
  await withApp(place, ({ lessons, research }, warnings) => {
    assert.equal(lessons.active().length, 3);
    assert.equal(copied(research).length, 3);
    assert.match(warnings.join('\n'), /broken\.md[\s\S]*stored lesson "sample-lesson"/);
  });

  await withApp(setup(t, { withLessons: false }), ({ lessons, research }, warnings) => {
    assert.deepEqual(lessons.list(), []);
    assert.deepEqual(copied(research), []);
    assert.match(warnings.join('\n'), /Cannot read the folder of built-in lessons/);
    assert.equal(lessons.add(sampleLesson(), PERSON).status, 'active');
  });
});

/** @param {import('node:test').TestContext} t */
function service(t) {
  const { root } = setup(t);
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => db.close());
  const research = createResearchBase({ db, clock });
  /** @type {string[]} */
  const warnings = [];
  const logger = { warn: (/** @type {string} */ message) => void warnings.push(message) };
  const paths = /** @type {any} */ ({ root });
  const open = () => createLessonService({ db, clock, research, logger, paths });
  return { db, clock, research, warnings, open, lessons: open() };
}

test('research finds the active lessons, and follows every change', (t) => {
  const { lessons, research, clock, open } = service(t);
  const inLessons = { collection: 'lessons' };
  assert.deepEqual(research.search('typed by a visitor claims'), [], 'only by the name of the collection');
  const [hit] = research.search('typed by a visitor claims', { ...inLessons, limit: 1 });
  assert.equal(hit.uri, `lesson:${BUILTIN}`);
  assert.equal(hit.title, lessons.get(BUILTIN)?.lesson.title);

  lessons.add(sampleLesson(), BUILD);
  assert.deepEqual(research.search('gallery', { collection: 'lessons' }), [], 'nobody has approved it yet');
  lessons.setStatus('sample-lesson', 'active');
  assert.equal(research.search('gallery', inLessons).length, 1);
  lessons.setStatus('sample-lesson', 'off');
  assert.deepEqual(research.search('gallery', inLessons), []);
  lessons.setStatus('sample-lesson', 'active');
  lessons.remove('sample-lesson');
  assert.deepEqual(research.search('gallery', inLessons), []);

  const before = research.listSources({ collection: 'lessons' });
  clock.advance(1000);
  open();
  lessons.reload();
  assert.deepEqual(research.listSources({ collection: 'lessons' }), before, 'what is right is left alone');
});

test('sources that people put into the same collection stay', (t) => {
  const { lessons, research } = service(t);
  const own = research.addText({ title: 'Mine', text: 'My own notes', collection: 'lessons' });
  lessons.setStatus(BUILTIN, 'off');
  assert.ok(research.getSource(own.id));
});

test('a changed text replaces the old one, however many lessons there are', (t) => {
  const { research } = service(t);
  const many = Array.from({ length: 520 }, (_, i) => sampleLesson({ id: `lesson-${i}` }));
  assert.deepEqual(syncResearch(many, research), { added: 520, removed: 3 });
  assert.deepEqual(syncResearch(many, research), { added: 0, removed: 0 });
  many[7] = sampleLesson({ id: 'lesson-7', mistake: 'A new insight about \ud800 zebras.' });
  assert.deepEqual(syncResearch(many, research), { added: 1, removed: 1 });
  assert.deepEqual(syncResearch(many, research), { added: 0, removed: 0 });
  assert.equal(research.search('zebras', { collection: 'lessons' })[0].uri, 'lesson:lesson-7');
});

test('a research base that fails does not break the lessons', (t) => {
  const { lessons, research, warnings } = service(t);
  research.listSources = () => {
    throw new Error('the index is damaged');
  };
  assert.equal(lessons.add(sampleLesson(), PERSON).status, 'active');
  assert.equal(lessons.get('sample-lesson')?.status, 'active');
  assert.match(warnings[0], /could not be copied into the research base.*index is damaged/);
});

test('a build is given the notes that its owner saved, however many lessons there are', async (t) => {
  const { dir, root, home } = setup(t, { withLessons: false });
  const llm = createMockLlm({ fallback: () => 'no answer' });
  const app = await createApp({ root, home, llm, loadCapabilities: false, logToConsole: false, env: { FORGE_PROJECTS: path.join(dir, 'p') } });
  try {
    const { engine, research } = app.services;
    const own = ['Our salon', 'House style', 'Opening hours'];
    for (const title of own) research.addText({ title, text: `${title}: what customers of the salon should find on the website.` });
    const many = Array.from({ length: 300 }, (_, i) => sampleLesson({
      id: `lesson-${i}`, title: `Customers of a salon book on a website ${i}`, mistake: 'Customers of the salon found nothing on the website.',
    }));
    syncResearch(many, research);
    assert.equal(copied(research).length, 300);
    const request = 'A booking website for my salon where customers find our opening hours';
    const run = engine.createRun({ kind: 'build', title: 'Salon', input: { request } });
    await engine.runToCompletion(run.id, { waitForTimers: false });
    const [spec] = llm.callsMatching({ purpose: 'build.spec' });
    const prompt = spec.messages.map((message) => message.content).join('\n');
    for (const title of own) assert.ok(prompt.includes(`[${title}]`), title);
  } finally {
    await app.close();
  }
});
