// @ts-check
/**
 * Lessons from earlier projects in a whole build: who gets them, what the report says about them, and what a build
 * proposes itself. Only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LlmUnavailableError } from '../../src/core/errors.js';
import { createLessonService } from '../../src/lessons/service.js';
import { createResearchBase } from '../../src/research/kb.js';
import { sampleLesson } from '../unit/lessons/sample.js';
import { APP, COUNTER_BAD, PLAN, SERVER, fileAnswer, script, setup } from './build-fixtures.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TIMEOUT = { timeout: 180_000 };
const REQUEST = 'Build a click counter web app with a JSON API over HTTP.';
const COUNTER_FILE = /path: src\/counter\.js/;
const APP_LESSON = sampleLesson({
  id: 'answer-unknown-paths', title: 'Unknown HTTP paths get an answer of their own', applies: ['http'], severity: 'high',
  rule: ['Answer unknown HTTP paths with 404 and JSON.'], counterCase: 'Someone who mistypes a path still gets a readable answer.',
  check: ['Given an unknown HTTP path, when it is asked for, then the answer is 404.'],
});
const PRIVACY = sampleLesson({ id: 'only-uploads' });
const PROPOSAL = {
  id: 'return-the-new-value', title: 'A function that changes a value returns the changed one', applies: ['testing'], kinds: ['any'], severity: 'medium',
  mistake: 'A counter returned the value from before the change. Its caller showed an old number.',
  rule: ['Return the state after a change, not the one before it.'], counterCase: 'Callers that need the former value can still read it first.',
  check: ['Given a counter at 0, when it is increased by 2, then 2 is returned.'],
};

/** @param {ReturnType<typeof setup>} world @param {Record<string, unknown>} [input] */
function start({ engine }, input = {}) {
  const { id } = engine.createRun({ kind: 'build', title: 'Counter', input: { request: REQUEST, mode: 'scratch', ...input } });
  return {
    id,
    async finish() {
      const run = await engine.runToCompletion(id);
      assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
      const output = /** @type {import('../../src/types.js').BuildOutput} */ (run.output);
      return { output, report: fs.readFileSync(output.reportFile, 'utf8') };
    },
  };
}
const promptOf = (/** @type {any} */ call) => call.messages.map((/** @type {any} */ m) => m.content).join('\n');

/** The counter fails its test until it is written again from scratch: evidence that something went wrong. @param {any} llm */
function needsRewrite(llm) {
  llm.on({ purpose: /build\.(source|repair)$/, match: COUNTER_FILE }, () => fileAnswer('src/counter.js', COUNTER_BAD));
}

test('fitting lessons reach specification, files, tests and review, and a finding may name one', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [APP_LESSON, PRIVACY] });
  const quote = "return json(404, { error: 'not found' });";
  world.llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'changes_needed', issues: [
    { severity: 'medium', file: 'src/app.js', quote, title: 'thin answer', detail: 'the path is missing', suggestion: 'name the path', lesson: '[answer-unknown-paths]' },
    { severity: 'low', file: 'src/app.js', quote, title: 'other', detail: 'nothing', suggestion: 'nothing', lesson: 'made-up' },
  ] }));
  world.llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/app.js', APP.replace("error: 'not found'", 'error: `no page at ${url.pathname}`')));
  world.llm.on({ purpose: 'build.review-check' }, () => JSON.stringify({ findings: [{ number: 1, resolved: true, reason: 'The path is named.' }] }));
  world.llm.on({ purpose: 'build.learn' }, () => '{"lessons": []}');
  world.llm.on({ purpose: 'build.plan' }, () => JSON.stringify({ ...PLAN, files: PLAN.files.map((f) => (f.path === 'src/app.js' ? { ...f, purpose: `HTTP routes: ${f.purpose}` } : f)) }));
  script(world.llm);
  const { output, report } = await start(world).finish();
  assert.equal(output.status, 'verified');

  const first = (/** @type {any} */ matcher) => promptOf(world.llm.callsMatching(matcher)[0]);
  const spec = first({ purpose: 'build.spec' });
  assert.match(spec, /\[answer-unknown-paths\][\s\S]*Checks:\n- Given an unknown HTTP path/);
  assert.match(first({ purpose: 'build.source', match: /path: src\/app\.js/ }), /<lessons_from_earlier_projects>[\s\S]*Answer unknown HTTP paths with 404/);
  assert.match(first({ purpose: 'build.test', match: /path: test\/app\.test\.js/ }), /<checks_from_earlier_projects>[\s\S]*Given an unknown HTTP path/);
  assert.doesNotMatch(first({ purpose: 'build.source', match: COUNTER_FILE }), /earlier_projects/, 'the counter has nothing to do with HTTP');
  assert.match(first({ purpose: 'build.review' }), /\[answer-unknown-paths\][\s\S]*But: Someone who mistypes/);
  assert.match(first({ purpose: 'build.review-fix' }), /must not be too strict: Someone who mistypes/);
  for (const call of world.llm.calls) assert.doesNotMatch(promptOf(call), /only-uploads/, call.purpose);

  assert.match(report, /## Lessons from earlier projects[\s\S]*- `answer-unknown-paths` — Unknown HTTP paths get an answer of their own _\[broken according to the review; fixed and checked again\]_/);
  assert.doesNotMatch(report, /made-up|only-uploads/);
  assert.equal(world.llm.callsMatching({ purpose: 'build.learn' }).length, 1, 'a fixed finding is evidence');
});

test('no store, an empty store, lessons switched off or nothing that fits: the same prompts, and nothing is asked afterwards', TIMEOUT, async (t) => {
  /** @type {string[]} */
  const seen = [];
  for (const [lessons, settings] of [[undefined, {}], [[], {}], [[APP_LESSON], { enabled: false }], [[PRIVACY], {}]]) {
    const world = setup(t, { lessons: /** @type {any} */ (lessons) });
    world.services.settings.set('lessons.defaults', settings);
    script(world.llm);
    const { output, report } = await start(world).finish();
    assert.equal(output.status, 'verified');
    assert.doesNotMatch(report, /Lessons from/);
    seen.push(world.llm.calls.map((call) => `${call.purpose}\n${promptOf(call)}`).join('\n=====\n'));
  }
  assert.equal(new Set(seen).size, 1);
  assert.doesNotMatch(seen[0], /earlier_projects|"lesson"|build\.learn/);
});

test('with every built-in lesson in the research base, a build still gets the notes of the owner and no copy of a lesson', TIMEOUT, async (t) => {
  const world = setup(t);
  const { db, clock, logger, settings } = world.services;
  const research = createResearchBase({ db, clock, web: /** @type {any} */ ({}) });
  world.services.research = research;
  // Copies every built-in lesson into the research base, as the app does when it starts.
  createLessonService({ db, clock, logger, research, paths: { ...world.services.paths, root: ROOT } });
  settings.set('lessons.defaults', { enabled: false });
  assert.ok(research.stats().lessons > 50);
  const request = 'A website for my cake shop with orders, phone number, e-mail and a sign-in for me.';
  research.addText({ title: 'How our shop takes orders', text: 'Customers of the shop order by phone or e-mail. Orders are confirmed by phone.' });
  research.addText({ title: 'Opening hours and prices', text: 'The shop is open from 8 to 18. A cake costs 30 euros.' });
  script(world.llm);
  await start(world, { request, limits: { maxReviewRounds: 0 } }).finish();
  const [, notes] = /<background_notes>([\s\S]*)<\/background_notes>/.exec(promptOf(world.llm.callsMatching({ purpose: 'build.spec' })[0])) ?? [];
  assert.match(notes, /\[How our shop takes orders\]/);
  assert.match(notes, /\[Opening hours and prices\]/);
  assert.equal(notes.match(/^\[/gm)?.length, 2, 'no lesson among them');
});

test('a paused build goes on with the lessons it started with, although others exist now', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [APP_LESSON, PRIVACY] });
  script(world.llm);
  const run = start(world, { gates: { plan: true } });
  await world.engine.runToCompletion(run.id);
  world.services.lessons.add(sampleLesson({ id: 'newer', title: 'HTTP answers of a JSON API counter', applies: ['http'], severity: 'high' }), { origin: { type: 'person' } });
  world.services.lessons.setStatus('answer-unknown-paths', 'off');
  world.engine.answerHumanTask(world.engine.listHumanTasks({ runId: run.id })[0].id, { approved: true }, 'test');
  const { report } = await run.finish();
  assert.match(report, /answer-unknown-paths/);
  assert.doesNotMatch(report, /newer/);
});

test('the report names a lesson that models were given, also when it was deleted while the build waited', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [APP_LESSON] });
  script(world.llm);
  const run = start(world, { gates: { plan: true } });
  await world.engine.runToCompletion(run.id);
  assert.match(promptOf(world.llm.callsMatching({ purpose: 'build.spec' })[0]), /\[answer-unknown-paths\]/);
  world.services.lessons.remove('answer-unknown-paths');
  world.engine.answerHumanTask(world.engine.listHumanTasks({ runId: run.id })[0].id, { approved: true }, 'test');
  const { report } = await run.finish();
  assert.match(report, /were given these lessons:\n\n- `answer-unknown-paths` — Unknown HTTP paths get an answer of their own/);
  const review = promptOf(world.llm.callsMatching({ purpose: 'build.review' })[0]);
  assert.doesNotMatch(review, /answer-unknown-paths/, 'and it was not given again');
});

test('a repair of the finished project is evidence; a finding about code that does not exist is none', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [] });
  // The gate of a file does not start the application, the check of the finished project does.
  world.llm.on({ purpose: 'build.source', match: /path: server\.js/ }, () => fileAnswer('server.js', "import { createApp } from './src/app.js';\ncreateApp({});"));
  world.llm.on({ purpose: 'build.learn' }, () => '{"lessons": []}');
  world.llm.on({ purpose: 'build.repair', match: /<file_to_write>\npath: server\.js/ }, () => fileAnswer('server.js', SERVER));
  world.llm.on({ purpose: 'build.repair', match: /<file_to_write>\npath: src\/app\.js/ }, () => fileAnswer('src/app.js', APP));
  script(world.llm);
  const { output } = await start(world).finish();
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  const [call] = world.llm.callsMatching({ purpose: 'build.learn' });
  assert.match(promptOf(call), /1\. the finished project failed a check, and the file had to be corrected\nFile: server\.js[^\n]*\n\[smoke\] the application does not start or answer/);

  const honest = setup(t, { lessons: [] });
  honest.llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'changes_needed', issues: [
    { severity: 'medium', file: 'src/app.js', quote: "db.exec('SELECT * FROM users WHERE id = ' + id)", title: 'SQL injection', detail: 'The id is joined into the SQL text.', suggestion: 'Bind it.' },
  ] }));
  honest.llm.on({ purpose: 'build.review-fix' }, () => fileAnswer('src/app.js', APP.replace("error: 'not found'", "error: 'nothing here'")));
  honest.llm.on({ purpose: 'build.review-check' }, () => JSON.stringify({ findings: [{ number: 1, resolved: true, reason: 'No SQL is joined.' }] }));
  script(honest.llm);
  const { report } = await start(honest).finish();
  assert.equal(honest.llm.callsMatching({ purpose: 'build.learn' }).length, 0);
  assert.match(report, /SQL injection: .* _\[remark only: the code it talks about was not found in that file/);
  assert.doesNotMatch(report, /_\[resolved/);
});

test('a build that needed a rewrite proposes a lesson, which waits for a person', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [] });
  needsRewrite(world.llm);
  world.llm.on({ purpose: 'build.learn' }, () => JSON.stringify({ lessons: [PROPOSAL] }));
  script(world.llm);
  const run = start(world);
  const { output, report } = await run.finish();
  assert.equal(output.status, 'verified');
  assert.match(report, /AutoForge proposed 1 lesson from this build: A function that changes a value returns the changed one\. It is used only after you approve it: forge lessons/);
  assert.deepEqual(world.services.lessons.active(), []);
  const [record] = world.services.lessons.list({ status: 'proposed' });
  assert.deepEqual(record.origin, { type: 'build', runId: run.id, projectId: output.projectId });
  const [call, ...more] = world.llm.callsMatching({ purpose: 'build.learn' });
  assert.equal(more.length, 0);
  assert.match(promptOf(call), /<<<DATA\n1\. three repairs did not help[\s\S]*src\/counter\.js \(In-memory counter[\s\S]*increment returns and stores/);
});

test('a test that was found wrong is evidence as well', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [] });
  const wrong = { purpose: 'build.test', match: /path: test\/counter\.test\.js/ };
  world.llm.on(wrong, () => fileAnswer('test/counter.test.js', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createCounter } from '../src/counter.js';\ntest('starts', () => {\n  assert.equal(createCounter().get(), 7);\n});"), 1);
  world.llm.on({ purpose: 'build.repair' }, () => 'TEST_CONTRADICTS_SPEC: test/counter.test.js, "starts": expects 7; the specification says a new counter reads 0');
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'a new counter reads 0, not 7' }));
  world.llm.on({ purpose: 'build.learn' }, () => '{"lessons": []}');
  script(world.llm);
  const { output } = await start(world).finish();
  assert.equal(output.status, 'verified');
  const [call] = world.llm.callsMatching({ purpose: 'build.learn' });
  assert.match(promptOf(call), /a test expected something that the specification does not say[\s\S]*a new counter reads 0, not 7/);
});

test('whatever goes wrong while learning, the build ends as it would have and does not wait', TIMEOUT, async (t) => {
  const cases = /** @type {Array<(world: any) => void>} */ ([
    (world) => world.llm.fail({ purpose: 'build.learn' }, new LlmUnavailableError('quota used up', { retryAt: Date.now() + 1e9 })),
    (world) => world.llm.on({ purpose: 'build.learn' }, () => JSON.stringify({ lessons: [{ ...PROPOSAL, check: ['Looks good'] }] })),
    (world) => { world.services.lessons = undefined; },
  ]);
  for (const prepare of cases) {
    const world = setup(t, { lessons: [] });
    const store = world.services.lessons;
    prepare(world);
    needsRewrite(world.llm);
    script(world.llm);
    const run = start(world);
    const done = await world.engine.runToCompletion(run.id, { waitForTimers: false });
    assert.equal(done.status, 'succeeded', 'not waiting for a quota');
    const { output, report } = await run.finish();
    assert.equal(output.status, 'verified');
    assert.doesNotMatch(report, /proposed/);
    assert.deepEqual(store.list(), []);
  }
});

test('a failed final check teaches, and with automatic approval the lesson is active', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [] });
  world.services.settings.set('lessons.defaults', { autoApprove: true });
  world.llm.on({ purpose: /build\.(source|repair|fresh)/, match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', `// TODO: store the counter\n${APP.trim()}`));
  world.llm.on({ purpose: 'build.learn' }, () => JSON.stringify({ lessons: [PROPOSAL] }));
  script(world.llm);
  const { output, report } = await start(world, { limits: { maxRepairRounds: 0, maxReviewRounds: 0 } }).finish();
  assert.equal(output.status, 'unverified');
  assert.match(promptOf(world.llm.callsMatching({ purpose: 'build.learn' })[0]), /the final check "files" failed/);
  assert.match(report, /It is used in later builds from now on/);
  assert.deepEqual(world.services.lessons.active().map((/** @type {any} */ l) => l.id), ['return-the-new-value']);
});

test('the report of a blueprint build lists the lessons that the blueprint implements', TIMEOUT, async (t) => {
  const world = setup(t, { lessons: [APP_LESSON] });
  const dir = path.join(world.root, 'bp');
  fs.mkdirSync(path.join(dir, 'template'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'template', 'c.json'), '{}');
  fs.writeFileSync(path.join(dir, 'template', 'a.test.js'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('a', () => { assert.ok(1); });");
  const manifest = {
    name: 'mini', version: '1.0.0', title: 'Mini site', description: 'd', keywords: ['mini'], templateDir: 'template', configFile: 'c.json', configSchema: { type: 'object' },
    customization: { guidance: 'g' }, verify: [{ name: 'tests', cmd: 'node', args: ['--test', 'a.test.js'] }],
    run: { cmd: 'node', args: ['s.js'], portEnv: 'PORT', defaultPort: 80, healthPath: '/' }, implementsLessons: ['answer-unknown-paths', 'not-here'],
  };
  fs.writeFileSync(path.join(dir, 'template', 'package.json'), '{"type":"module"}');
  world.blueprints.set('mini', { manifest, dir, source: 'test' });
  world.llm.on({ purpose: 'build.blueprint-config' }, () => '{}');
  const { output, report } = await start(world, { mode: 'blueprint', blueprint: 'mini' }).finish();
  assert.equal(output.status, 'verified');
  assert.match(report, /The template "Mini site" was built with these lessons:\n\n- `answer-unknown-paths` — Unknown HTTP paths get an answer of their own\n- `not-here`\n/);
});

test('the specification of a capability gets no lessons that are only meant for websites', TIMEOUT, async (t) => {
  const forPages = sampleLesson({ id: 'pages-only', title: 'Escape text in web pages', applies: ['http'], kinds: ['web'], severity: 'high' });
  const forTools = sampleLesson({ id: 'tools-too', title: 'Check addresses of HTTP requests', applies: ['http'], kinds: ['capability', 'web'], severity: 'high' });
  const promptFor = async (/** @type {Record<string, unknown>} */ input) => {
    const world = setup(t, { lessons: [forPages, forTools] });
    world.llm.on({ purpose: 'build.spec' }, () => 'no specification');
    const { id } = world.engine.createRun({ kind: 'build', title: 'Fetch', input: { request: 'Fetch a web page over HTTP and return its main text.', mode: 'scratch', ...input } });
    await world.engine.runToCompletion(id);
    return promptOf(world.llm.callsMatching({ purpose: 'build.spec' })[0]);
  };
  const tool = await promptFor({ kind: 'capability' });
  assert.match(tool, /\[tools-too\]/);
  assert.doesNotMatch(tool, /\[pages-only\]/);
  assert.match(await promptFor({}), /\[pages-only\]/, 'what an application becomes is not known yet');
});
