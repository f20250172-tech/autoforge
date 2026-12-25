// @ts-check
/**
 * End-to-end builds with a scripted model: every gate (syntax check, import smoke, node:test, server smoke) is real.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LlmUnavailableError } from '../../src/core/errors.js';
import { enforceNoInvent } from '../../src/builder/pipeline.js';
import { validatePlan, orderFiles } from '../../src/builder/scratch.js';
import { getStack } from '../../src/builder/stacks.js';
import { parseTap } from '../../src/builder/gates.js';
import { PLAN, SPEC, script, setup } from './build-fixtures.js';

test('from scratch: a failing unit is repaired and the project ends verified', { timeout: 180_000 }, async (t) => {
  const { engine, llm, services } = setup(t);
  script(llm, { badCounterFirst: true });
  const run = engine.createRun({ kind: 'build', title: 'Counter', input: { request: 'Build a click counter web app with a JSON API.', mode: 'scratch' } });
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const out = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  assert.equal(out.status, 'verified');
  assert.equal(out.mode, 'scratch');
  assert.deepEqual(out.verify?.checks.map((c) => [c.name, c.ok]), [['syntax', true], ['files', true], ['tests', true], ['no answers fitted to tests', true], ['smoke', true], ['secrets', true], ['tests-notice', true]]);
  assert.equal(out.verify?.testsPassed, 3);
  for (const rel of ['package.json', 'server.js', 'src/app.js', 'src/counter.js', 'test/counter.test.js', 'public/index.html', 'README.md', 'FORGE_REPORT.md', 'forge.spec.json']) {
    assert.ok(fs.existsSync(path.join(out.projectDir, rel)), `${rel} exists`);
  }
  assert.match(fs.readFileSync(path.join(out.projectDir, 'src/counter.js'), 'utf8'), /return n;/, 'the repaired version is on disk');
  assert.ok(llm.callsMatching({ purpose: 'build.repair' }).length >= 1, 'a repair call was made');
  const repairPrompt = llm.callsMatching({ purpose: 'build.repair' })[0].messages[1].content;
  assert.match(repairPrompt, /increment returns and stores the new value/, 'the failing test name reached the model');
  const report = fs.readFileSync(out.reportFile, 'utf8');
  assert.match(report, /\*\*Verified\*\*/);
  assert.match(report, /tests \| passed/);
  const project = services.projects.get(out.projectId);
  assert.equal(project.status, 'verified');
  assert.equal(project.summary.run.portEnv, 'PORT');
  // test-first: the test file was requested before the module it tests
  const order = llm.calls.map((c) => c.purpose);
  assert.ok(order.indexOf('build.test') < order.indexOf('build.source'));
});

test('from scratch: quota exhaustion suspends and the build resumes without redoing finished steps', { timeout: 180_000 }, async (t) => {
  const { engine, llm } = setup(t);
  // The time is set when the model is asked: on a busy computer it would otherwise be over before.
  llm.on({ purpose: 'build.plan' }, () => {
    throw new LlmUnavailableError('no model right now', { retryAt: Date.now() + 300 });
  }, 1);
  script(llm);
  const run = engine.createRun({ kind: 'build', title: 'Counter', input: { request: 'Build a click counter web app with a JSON API.', mode: 'scratch', limits: { maxReviewRounds: 0 } } });
  const waiting = await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.equal(waiting.status, 'waiting_quota');
  await new Promise((r) => setTimeout(r, 350));
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.equal(llm.callsMatching({ purpose: 'build.spec' }).length, 1, 'the specification was written once');
  assert.equal(/** @type {any} */ (done.output).status, 'verified');
});

test('human gates: a rejected specification stops the build; approval lets it continue', { timeout: 180_000 }, async (t) => {
  const { engine, llm } = setup(t);
  script(llm);
  const input = { request: 'Build a click counter web app with a JSON API.', mode: /** @type {const} */ ('scratch'), gates: { spec: true }, limits: { maxReviewRounds: 0 } };
  const rejected = engine.createRun({ kind: 'build', title: 'Counter', input });
  assert.equal((await engine.runToCompletion(rejected.id)).status, 'waiting_human');
  const [task] = engine.listHumanTasks({ runId: rejected.id });
  assert.match(task.body ?? '', /Counter logic/);
  engine.answerHumanTask(task.id, { approved: false }, 'test');
  const stopped = await engine.runToCompletion(rejected.id);
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.error?.code, 'E_REJECTED');

  const approved = engine.createRun({ kind: 'build', title: 'Counter 2', input });
  await engine.runToCompletion(approved.id);
  engine.answerHumanTask(engine.listHumanTasks({ runId: approved.id })[0].id, { approved: true }, 'test');
  assert.equal((await engine.runToCompletion(approved.id)).status, 'succeeded');
});

test('blueprint mode: the configuration is generated, invented contact details are blanked, checks are real', { timeout: 120_000 }, async (t) => {
  const { engine, llm, blueprints, root } = setup(t);
  const bpDir = path.join(root, 'bp');
  fs.mkdirSync(path.join(bpDir, 'template', 'test'), { recursive: true });
  fs.writeFileSync(path.join(bpDir, 'template', 'package.json'), JSON.stringify({ name: 'tpl', type: 'module' }));
  fs.writeFileSync(path.join(bpDir, 'template', 'site.config.json'), JSON.stringify({ business: { name: 'Sample Shop', phone: '' }, items: ['a'], testimonials: [] }));
  fs.writeFileSync(
    path.join(bpDir, 'template', 'test', 'config.test.js'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\ntest('config has a business name', () => {\n  const c = JSON.parse(fs.readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));\n  assert.ok(c.business.name.length > 1);\n  assert.notEqual(c.business.name, 'BROKEN');\n});\n`,
  );
  const manifest = {
    name: 'mini-site',
    version: '1.0.0',
    title: 'Mini site',
    description: 'A small business site.',
    keywords: ['bakery', 'website'],
    templateDir: 'template',
    configFile: 'site.config.json',
    configSchema: { type: 'object', required: ['business'], properties: { business: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 2 }, phone: { type: 'string' } } } } },
    customization: { guidance: 'Describe the business.', noInvent: ['business.phone', 'testimonials'] },
    verify: [{ name: 'tests', cmd: 'node', args: ['--test', '--test-reporter=tap', 'test/config.test.js'] }],
    run: { cmd: 'node', args: ['server.js'], portEnv: 'PORT', defaultPort: 8080, healthPath: '/healthz' },
    docs: ['README.md'],
  };
  blueprints.set('mini-site', { manifest, dir: bpDir, source: 'test' });

  llm.on({ purpose: 'build.intake' }, () => JSON.stringify({ useBlueprint: true, name: 'Rosa Bakery', reason: 'it is a small business website' }));
  llm.on({ purpose: 'build.blueprint-config' }, () =>
    JSON.stringify({ business: { name: 'Rosa Bakery', phone: '+1 555 010 9999' }, items: ['bread'], testimonials: [{ quote: 'Best bread!', name: 'Invented Person' }] }),
  );
  const run = engine.createRun({ kind: 'build', title: 'Bakery', input: { request: 'A website for my bakery called Rosa Bakery.' } });
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const out = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  assert.equal(out.mode, 'blueprint');
  assert.equal(out.status, 'verified');
  const config = JSON.parse(fs.readFileSync(path.join(out.projectDir, 'site.config.json'), 'utf8'));
  assert.equal(config.business.name, 'Rosa Bakery');
  assert.equal(config.business.phone, '', 'a phone number that was never stated is not kept');
  assert.deepEqual(config.testimonials, [], 'testimonials are never invented');
  const report = fs.readFileSync(out.reportFile, 'utf8');
  assert.match(report, /business\.phone/);
  assert.match(report, /mini-site@1\.0\.0/);

  // A configuration that breaks the blueprint's own checks falls back to the sample content, honestly reported.
  llm.reset();
  llm.on({ purpose: 'build.intake' }, () => JSON.stringify({ useBlueprint: true, name: 'Broken' }));
  llm.on({ purpose: 'build.blueprint-config' }, () => JSON.stringify({ business: { name: 'BROKEN' } }));
  const second = await engine.runToCompletion(engine.createRun({ kind: 'build', title: 'Bakery 2', input: { request: 'Another bakery website please.' } }).id);
  const out2 = /** @type {import('../../src/types.js').BuildOutput} */ (second.output);
  assert.equal(out2.status, 'verified');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out2.projectDir, 'site.config.json'), 'utf8')).business.name, 'Sample Shop');
  assert.match(fs.readFileSync(out2.reportFile, 'utf8'), /sample content was restored/);
});

test('plan validation, ordering, noInvent and TAP parsing', () => {
  const stack = /** @type {import('../../src/builder/stacks.js').Stack} */ (getStack('node-web'));
  const spec = /** @type {any} */ ({ ...SPEC, users: [], dataModel: [], interfaces: [], nonGoals: [], risks: [] });
  assert.deepEqual(validatePlan(/** @type {any} */ (PLAN), spec, stack, { maxFiles: 40 }), []);
  assert.deepEqual(orderFiles(/** @type {any} */ (PLAN))?.map((f) => f.path).slice(0, 2), ['src/counter.js', 'test/counter.test.js']);
  const bad = structuredClone(PLAN);
  bad.files[0].dependsOn = ['src/app.js'];
  bad.files.push({ path: 'package.json', purpose: 'package metadata file', kind: 'config', exports: [], dependsOn: [], approxLines: 10, covers: [] });
  bad.files.push({ path: '../evil.js', purpose: 'escapes the project', kind: 'source', exports: ['x()'], dependsOn: ['missing.js'], approxLines: 900, covers: [] });
  const errors = validatePlan(/** @type {any} */ (bad), spec, stack, { maxFiles: 40 });
  assert.ok(errors.some((e) => /already exists/.test(e)));
  assert.ok(errors.some((e) => /not a clean project-relative path/.test(e)));
  assert.ok(errors.some((e) => /not in the plan/.test(e)));
  assert.ok(errors.some((e) => /900 lines/.test(e)));
  const cyclic = structuredClone(PLAN);
  cyclic.files[0].dependsOn = ['src/app.js'];
  assert.ok(validatePlan(/** @type {any} */ (cyclic), spec, stack, { maxFiles: 40 }).some((e) => /cycle/.test(e)));

  const cfg = { business: { phone: '+91 98765 43210', email: 'made@up.example', name: 'X' }, offerings: [{ priceFrom: 450 }, { priceFrom: 99 }], testimonials: [{ quote: 'q' }] };
  const blanked = enforceNoInvent(cfg, ['business.phone', 'business.email', 'offerings.*.priceFrom', 'testimonials'], 'Call us on 9876543210 (+91). Tables from 450.', { business: { email: 'made@up.example' } });
  assert.equal(cfg.business.phone, '+91 98765 43210', 'stated in the request (digits match)');
  assert.equal(cfg.business.email, 'made@up.example', 'supplied by the person');
  assert.deepEqual(cfg.offerings, [{ priceFrom: 450 }, { priceFrom: null }]);
  assert.deepEqual(cfg.testimonials, []);
  assert.deepEqual(blanked.sort(), ['offerings.1.priceFrom', 'testimonials']);

  const tap = parseTap(
    ['TAP version 13', '# Subtest: a', 'ok 1 - a', '# Subtest: b', 'not ok 2 - b', '  ---', "  location: '/p/test/x.test.js:5:1'", "  failureType: 'testCodeFailure'", '  error: |-', '    Expected 1 to equal 2', "  code: 'ERR_ASSERTION'", '  stack: |-', '    TestContext.<anonymous> (file:///p/test/x.test.js:6:10)', '    Test.run (node:internal/test_runner/test:1047:25)', '  ...', '1..2', '# tests 2', '# pass 1', '# fail 1', '# cancelled 0', '# skipped 0', '# todo 0'].join('\n'),
    '/p',
  );
  assert.equal(tap.tests, 2);
  assert.equal(tap.fail, 1);
  assert.deepEqual(tap.failures.map((f) => [f.name, f.file, f.line]), [['b', 'test/x.test.js', 5]]);
  assert.match(tap.failures[0].error, /Expected 1 to equal 2/);
});
