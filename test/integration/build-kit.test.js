// @ts-check
/** A kit through the whole build: writing, checks, repair, review and installation, with the answers of a scripted model. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createCapabilityRegistry } from '../../src/capabilities/registry.js';
import { loadKit } from '../../src/builder/kits.js';
import { buildInputOf, reasonOf } from '../../src/scheduler/roadmap.js';
import { createToolRegistry } from '../../src/tools/registry.js';
import { ROOT, kitFixtures, kitProject, programByHeart } from '../helpers/kits.js';
import { useTempDir } from '../helpers/tmp.js';
import { F, fileAnswer, setup } from './build-fixtures.js';

const KIT = 'deep-research/wikipedia-search';
const PROGRAMS = Object.fromEntries(kitFixtures('wikipedia-search').map(({ name, code }) => [name, code]));
const FINDING = {
  severity: 'high', file: 'src/search.js', quote: 'export async function search', title: 'Incorrect URL encoding',
  detail: 'It should be written in another way.', suggestion: 'Write it in another way.',
};
const LESSON = {
  id: 'always-a-cache', title: 'Every program needs a cache', kinds: ['any'], phases: ['spec', 'generate', 'review'],
  topics: ['cache'], when: 'always', rule: 'Keep every answer in a cache.', why: 'Sources are slow.',
};

/**
 * @param {import('node:test').TestContext} t @param {string[]} programs what the model writes, one after the other; the last
 *   one again and again @param {{ issues?: object[], reviewer?: () => string, before?: (services: any) => Promise<void> }} [options]
 */
async function build(t, programs, { issues = [], reviewer, before } = {}) {
  const { engine, llm, services, root } = setup(t);
  fs.cpSync(path.join(ROOT, 'roadmaps'), path.join(root, 'roadmaps'), { recursive: true });
  services.tools = createToolRegistry({ logger: services.logger });
  services.blueprints.list = () => [];
  services.capabilities = createCapabilityRegistry({
    db: services.db, clock: services.clock, paths: services.paths, logger: services.logger, getServices: () => services,
  });
  services.lessons = { active: () => [LESSON], list: () => [{ lesson: LESSON }] };
  await before?.(services);
  let written = 0;
  llm.on({ purpose: /build\.(source|repair|fresh|review-fix)/ }, () => fileAnswer('src/search.js', programs[Math.min(written++, programs.length - 1)]));
  llm.on({ purpose: 'build.review' }, reviewer ?? (() => JSON.stringify({ verdict: issues.length > 0 ? 'changes_needed' : 'approve', issues })));
  const { id } = engine.createRun({ kind: 'build', title: 'Kit', input: buildInputOf(services, 'deep-research', 'wikipedia-search') });
  const run = await engine.runToCompletion(id);
  assert.equal(run.status, 'succeeded', run.error?.message);
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (run.output);
  return {
    run, output, services, calls: llm.calls.map(({ purpose }) => purpose),
    told: llm.calls.map(({ messages }) => messages.map(({ content }) => content).join('\n')),
    report: fs.readFileSync(path.join(output.projectDir, 'FORGE_REPORT.md'), 'utf8'),
  };
}

test('the right program at once: two requests, and the tool is installed and answers', { timeout: 120_000 }, async (t) => {
  const { output, calls, told, services } = await build(t, [PROGRAMS.right]);
  assert.deepEqual([output.status, output.capability, calls],
    ['verified', { name: 'wikipedia-search', version: '1.0.0', installed: true }, ['build.source', 'build.review']]);
  assert.doesNotMatch(told.join('\n'), /cache in a|always-a-cache|Every program needs a cache/, 'no lessons');
  assert.match(told[0], /FACTS ABOUT THE SOURCE/);

  const record = services.capabilities.get('wikipedia-search');
  const [tool] = record.manifest.tools;
  assert.deepEqual([tool.offers.role, tool.offers.goodFor, tool.offers.contract, tool.offers.limits],
    ['research.search', ['general'], 'recorded/cases.json', { pauseMs: 6000 }]);
  assert.ok(tool.offers.hosts.includes('en.wikipedia.org'));
  assert.ok(record.validation.checks.some((/** @type {any} */ { name, ok, detail }) => name.includes('contract') && ok && /9 recorded cases/.test(detail)),
    JSON.stringify(record.validation.checks));
  assert.deepEqual(services.tools.list({ risk: ['network'] }).map((/** @type {any} */ { name }) => name), ['cap.wikipedia-search.search']);

  // Only the way to the internet is changed in the installed copy: it ends at the recorded answers.
  const { cases } = JSON.parse(fs.readFileSync(path.join(record.dir, 'recorded/cases.json'), 'utf8'));
  const [first] = cases;
  const entry = path.join(record.dir, 'index.js');
  fs.writeFileSync(entry, `import { createReplay } from './lib/replay.js';\nglobalThis.fetch = createReplay(${JSON.stringify(first.exchanges)}).fetch;\n${fs.readFileSync(entry, 'utf8')}`);
  assert.deepEqual(await services.capabilities.invokeTool('wikipedia-search', 'search', first.input), first.expect);
});

test('a wrong request is repaired from the line and the parameter that are wrong', { timeout: 120_000 }, async (t) => {
  const { output, calls, told } = await build(t, [PROGRAMS['broken-unescaped-words'], PROGRAMS.right]);
  assert.deepEqual([output.capability?.installed, calls], [true, ['build.source', 'build.repair', 'build.review']]);
  assert.match(told[1], /src\/search\.js:\d+: GET .* the parameter "srsearch" must be "research & development".*it is not escaped/);
});

test('a program that knows the answers by heart is never installed, and nobody is told what it lacks', { timeout: 180_000 }, async (t) => {
  const { run, output, calls, told, report } = await build(t, [programByHeart(KIT)]);
  assert.deepEqual([output.status, output.capability], ['unverified', undefined]);
  assert.equal(calls.filter((purpose) => /repair|fresh/.test(String(purpose))).length, 2, `two rounds, then it ends: ${calls.join(', ')}`);
  assert.match(told.join('\n'), /the tool is wrong for other answers of the source\nThese answers are not in the project/);
  for (const { input, name } of loadKit(ROOT, `kit:${KIT}`).heldBack?.cases() ?? []) {
    for (const text of [String(input.query), `(${name})`]) assert.ok(![...told, report].join('\n').includes(text), text);
  }
  assert.equal(reasonOf(run), 'A check did not pass: the tool is wrong for other answers of the source.');
});

test('a finding of the review is a remark: nothing is changed for it, and it blocks nothing', { timeout: 120_000 }, async (t) => {
  const { output, calls, report } = await build(t, [PROGRAMS.right], { issues: [FINDING] });
  assert.deepEqual([output.status, output.capability?.installed, calls], ['verified', true, ['build.source', 'build.review']]);
  assert.match(report, /Incorrect URL encoding: .*_\[remark only: the recorded answers decide here, not the review\]_/);
});

test('without a usable review the measured program is installed, and the report says that nobody read it', { timeout: 120_000 }, async (t) => {
  const { output, report } = await build(t, [PROGRAMS.right], { reviewer: () => `${F}\nno JSON\n${F}` });
  assert.deepEqual([output.status, output.capability?.installed], ['verified', true]);
  assert.ok(output.notReviewed);
  assert.match(report, /not reviewed/i);
});

test('the tool takes the place of the one from an older version of its kit, and one can go back', { timeout: 120_000 }, async (t) => {
  const old = useTempDir(t);
  kitProject(KIT, PROGRAMS.right, old);
  const file = path.join(old, 'capability.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"version": "1.0.0"', '"version": "0.9.0"'));
  const { output, services } = await build(t, [PROGRAMS.right], {
    before: async ({ capabilities }) => {
      const { version } = await capabilities.installFromDir(old, { origin: { projectId: 'prj_old', runId: 'run_old', kit: KIT } });
      assert.equal(version, '0.9.0');
    },
  });
  assert.deepEqual(output.capability, { name: 'wikipedia-search', version: '1.0.0', installed: true });
  const inUse = () => services.capabilities.list().find((/** @type {any} */ { status }) => status === 'active');
  assert.deepEqual([inUse()?.version, inUse()?.origin.kit, inUse()?.origin.projectId], ['1.0.0', KIT, output.projectId]);
  await services.capabilities.rollback('wikipedia-search');
  assert.equal(inUse()?.version, '0.9.0');
});

test('a program that passed every check, but cannot be installed, says why', { timeout: 120_000 }, async (t) => {
  const { run, output } = await build(t, [PROGRAMS.right], {
    before: async (services) => {
      services.capabilities.installFromDir = async () => { throw new Error('Version 1.0.0 is installed already. Remove it first.\nMore.'); };
    },
  });
  assert.deepEqual([output.status, output.capability], ['unverified', {
    name: 'wikipedia-search', version: '1.0.0', installed: false,
    why: 'The tool could not be installed: Version 1.0.0 is installed already. Remove it first.',
  }]);
  assert.equal(reasonOf(run), 'The tool could not be installed: Version 1.0.0 is installed already.');
});

test('a kit that does not exist ends the build before anybody is asked', async (t) => {
  const { engine, llm } = setup(t);
  const input = { kind: 'capability', kit: 'deep-research/nothing', name: 'nothing', request: 'Build the kit.', research: 'off' };
  const run = await engine.runToCompletion(engine.createRun({ kind: 'build', title: 'Kit', input }).id);
  assert.deepEqual([run.status, llm.calls.length], ['failed', 0]);
  assert.match(run.error?.message ?? '', /^Not found: kit "deep-research\/nothing"\. A build can only use a kit that has/);
});
