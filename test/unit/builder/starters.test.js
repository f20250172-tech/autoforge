// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFoundationFiles, digestsOf, foundationNote, isFoundationFile } from '../../../src/builder/foundation.js';
import { findFittedFiles, generateFile } from '../../../src/builder/generate.js';
import { pickRepairTargets } from '../../../src/builder/repair.js';
import { validatePlan } from '../../../src/builder/scratch.js';
import { STACKS, describeStacks, getStack, listStacks, reloadStarters } from '../../../src/builder/stacks.js';
import { loadStarters } from '../../../src/builder/starters.js';
import { useTempDir } from '../../helpers/tmp.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'starters');

/** A folder with a copy of the fixture starter. @param {import('node:test').TestContext} t */
function copy(t) {
  const dir = useTempDir(t);
  fs.cpSync(FIXTURES, dir, { recursive: true });
  const starter = path.join(dir, 'tiny-web');
  /** @type {string[]} */
  const warnings = [];
  return {
    dir,
    starter,
    warnings,
    load: (/** @type {{ taken?: string[] }} */ options = {}) => loadStarters(dir, { ...options, logger: { warn: (message) => warnings.push(message) } }),
    manifest: (/** @type {Record<string, unknown>} */ changes) => {
      const file = path.join(starter, 'starter.json');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...changes }));
    },
  };
}

test('a starter becomes a stack whose template files are all scaffolded, byte for byte', (t) => {
  const world = copy(t);
  const [stack, ...others] = world.load();
  assert.deepEqual([others, world.warnings], [[], []]);
  assert.deepEqual([stack.id, stack.kind, stack.foundation, stack.run?.portEnv, stack.needsTests], ['tiny-web', 'web', true, 'PORT', true]);
  assert.deepEqual([...stack.scaffolded].sort(), ['.gitignore', 'package.json', 'server.js', 'src/foundation/service.js', 'test/foundation/service.test.js']);
  assert.match(stack.conventions, /createService/);
  const files = stack.scaffold({ name: 'x', slug: 'my-shop', spec: /** @type {any} */ ({ summary: `Say "hi" & $& \\ ${'ä'.repeat(300)}` }) });
  assert.deepEqual(Object.keys(files).sort(), [...stack.scaffolded].sort());
  assert.equal(files['server.js'], fs.readFileSync(path.join(world.starter, 'template', 'server.js'), 'utf8'));
  const pkg = JSON.parse(files['package.json']);
  assert.equal(pkg.name, 'my-shop');
  assert.ok(pkg.description.startsWith('Say "hi" & $& \\ ä'), pkg.description);
  assert.equal(pkg.description.length, 200);
});

test('what running a template leaves behind, and what the builder writes itself, is not part of it', (t) => {
  const world = copy(t);
  const template = path.join(world.starter, 'template');
  fs.mkdirSync(path.join(template, 'data'));
  fs.writeFileSync(path.join(template, 'data', 'shop.db'), Buffer.from([0, 1, 2]));
  fs.writeFileSync(path.join(template, '.env'), 'PASSWORD=real');
  fs.writeFileSync(path.join(template, '.DS_Store'), Buffer.from([0, 1, 2]));
  fs.writeFileSync(path.join(template, 'README.md'), 'About the template');
  fs.writeFileSync(path.join(template, '.env.example'), 'PASSWORD=');
  const [stack] = world.load();
  assert.deepEqual(world.warnings, []);
  assert.deepEqual(stack.scaffolded.filter((f) => /env|data|DS_|README/.test(f)), ['.env.example']);
});

test('a broken starter is left out with one warning that names it and the reason; the others stay', async (t) => {
  /** @type {Array<[string, RegExp, (world: ReturnType<typeof copy>) => void]>} */
  const cases = [
    ['no manifest', /starter\.json is missing/, (w) => fs.rmSync(path.join(w.starter, 'starter.json'))],
    ['no JSON', /not valid JSON/, (w) => fs.writeFileSync(path.join(w.starter, 'starter.json'), '{ "id": ')],
    ['JSON that is no object', /not valid/, (w) => fs.writeFileSync(path.join(w.starter, 'starter.json'), 'null')],
    ['another id than the folder', /the folder is called "tiny-web"/, (w) => w.manifest({ id: 'other' })],
    ['unknown kind', /kind/, (w) => w.manifest({ kind: 'desktop' })],
    ['no conventions', /CONVENTIONS\.md is missing/, (w) => fs.rmSync(path.join(w.starter, 'CONVENTIONS.md'))],
    ['huge conventions', /at most/, (w) => fs.writeFileSync(path.join(w.starter, 'CONVENTIONS.md'), 'x'.repeat(20_000))],
    ['conventions outside', /leaves the project directory/, (w) => w.manifest({ conventions: '../../secret.md' })],
    ['template outside', /leaves the project directory/, (w) => w.manifest({ template: '../tiny-web/template' + '/../../..' })],
    ['no template', /does not exist/, (w) => w.manifest({ template: 'nothing' })],
    ['no test script', /"test" script/, (w) => fs.writeFileSync(path.join(w.starter, 'template', 'package.json'), '{}')],
    ['no start script', /"start" script/, (w) => fs.writeFileSync(path.join(w.starter, 'template', 'package.json'), '{"scripts":{"test":"node --test"}}')],
    ['required file in the template', /server\.js is in the template/, (w) => w.manifest({ requiredFiles: [{ path: 'server.js', purpose: 'entry' }] })],
    ['binary file', /logo\.png is not a text file/, (w) => fs.writeFileSync(path.join(w.starter, 'template', 'logo.png'), Buffer.from([137, 80, 78, 71, 0, 1]))],
    ['old encoding', /names\.txt is not a text file/, (w) => fs.writeFileSync(path.join(w.starter, 'template', 'names.txt'), Buffer.from('M\xfcller', 'latin1'))],
    ['large file', /larger than 200 kB/, (w) => fs.writeFileSync(path.join(w.starter, 'template', 'big.js'), 'x'.repeat(200_001))],
    ['too many files', /more than 150 files/, (w) => { for (let i = 0; i < 150; i++) fs.writeFileSync(path.join(w.starter, 'template', `f${i}.js`), ''); }],
  ];
  if (process.platform !== 'win32') {
    cases.push(['link to a file', /passwd is a symbolic link/, (w) => fs.symlinkSync('/etc/passwd', path.join(w.starter, 'template', 'passwd'))]);
    cases.push(['link to a folder', /etc is a symbolic link/, (w) => fs.symlinkSync('/etc', path.join(w.starter, 'template', 'etc'))]);
  }
  for (const [name, reason, damage] of cases) {
    await t.test(name, (t2) => {
      const world = copy(t2);
      fs.cpSync(world.starter, path.join(world.dir, 'good'), { recursive: true });
      const file = path.join(world.dir, 'good', 'starter.json');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"tiny-web"', '"good"'));
      damage(world);
      assert.deepEqual(world.load().map((s) => s.id), ['good']);
      assert.equal(world.warnings.length, 1, world.warnings.join('\n'));
      assert.match(world.warnings[0], /"tiny-web"/);
      assert.match(world.warnings[0], reason);
    });
  }
});

test('limits are met exactly: 200 kB and 150 files are fine', (t) => {
  const world = copy(t);
  const template = path.join(world.starter, 'template');
  fs.writeFileSync(path.join(template, 'big.js'), 'x'.repeat(200_000));
  for (let i = 0; i < 145; i++) fs.writeFileSync(path.join(template, `f${i}.js`), '');
  assert.equal(world.load()[0]?.scaffolded.length, 151, 'with the .gitignore that is added');
});

test('built-in stacks come first, are never replaced, and starters are read once until somebody asks again', (t) => {
  const world = copy(t);
  t.after(reloadStarters);
  fs.cpSync(world.starter, path.join(world.dir, 'node-web'), { recursive: true });
  const source = { dir: world.dir, logger: { warn: (/** @type {string} */ m) => world.warnings.push(m) } };
  assert.deepEqual(listStacks(source).map((s) => s.id), [...STACKS.map((s) => s.id), 'tiny-web']);
  assert.match(world.warnings.join('\n'), /"node-web" is left out: another kind of project already has this id/);
  assert.equal(getStack('node-web', source), STACKS[0]);
  assert.equal(getStack('tiny-web', source)?.foundation, true);
  assert.equal(getStack('nothing', source), undefined);
  assert.match(describeStacks(undefined, listStacks(source)), /"node-web": [\s\S]*"tiny-web": Tiny web foundation\. Use for: /);

  fs.rmSync(world.starter, { recursive: true });
  assert.ok(getStack('tiny-web', source), 'still known');
  assert.equal(world.warnings.length, 1, 'and nobody is warned twice');
  reloadStarters();
  assert.equal(getStack('tiny-web', source), undefined);
  assert.deepEqual(listStacks({ dir: path.join(world.dir, 'missing') }), [...STACKS]);
});

test('a plan cannot contain a file of the foundation, in any spelling, but may depend on one', () => {
  const [stack] = loadStarters(FIXTURES);
  const spec = /** @type {any} */ ({ features: [{ id: 'F1' }] });
  const file = (/** @type {string} */ p, kind = 'source', dependsOn = ['src/foundation/service.js']) =>
    ({ path: p, purpose: 'does something', kind, exports: ['x()'], dependsOn, approxLines: 10, covers: ['F1'] });
  const plan = (/** @type {any[]} */ ...extra) => /** @type {any} */ ({ overview: '', testStrategy: '', dependencies: [], files: [file('src/routes.js'), file('test/routes.test.js', 'test', ['src/routes.js']), ...extra] });
  assert.deepEqual(validatePlan(plan(), spec, stack, { maxFiles: 9 }), []);
  for (const path_ of ['src/foundation/service.js', 'SRC/Foundation/Service.js']) {
    assert.match(validatePlan(plan(file(path_, 'source', [])), spec, stack, { maxFiles: 9 }).join('\n'), /already exists in this stack/, path_);
  }
});

test('nothing generates or repairs a file of the foundation', async (t) => {
  const projectDir = useTempDir(t);
  const files = { 'src/core.js': 'export const a = 1;\n' };
  fs.mkdirSync(path.join(projectDir, 'src'));
  fs.writeFileSync(path.join(projectDir, 'src/core.js'), files['src/core.js']);
  const planned = { path: 'SRC/core.js', kind: 'source', purpose: '', exports: [], dependsOn: [] };
  let asked = 0;
  const env = /** @type {any} */ ({
    projectDir, foundation: digestsOf(files), plan: { files: [planned] }, log() {}, llm: { complete: async () => { asked++; } },
  });
  const result = await generateFile(env, /** @type {any} */ (planned), () => []);
  assert.deepEqual([result.ok, asked], [false, 0]);
  assert.match(result.problems[0], /fixed foundation code/);
  assert.deepEqual(pickRepairTargets(env, [{ check: 'files', title: '', detail: '', files: ['SRC/core.js'] }], 2), []);
  assert.deepEqual(changedFoundationFiles(env), []);
  fs.appendFileSync(path.join(projectDir, 'src/core.js'), '// changed');
  assert.deepEqual(changedFoundationFiles(env), ['src/core.js']);
  fs.rmSync(path.join(projectDir, 'src/core.js'));
  assert.deepEqual(changedFoundationFiles(env), ['src/core.js']);
});

test('a failure that points into the foundation says that the cause is elsewhere', () => {
  const env = { foundation: digestsOf({ 'src/core.js': '', 'app.js': '' }) };
  assert.match(foundationNote(env, 'TypeError: x\n at run (file:///tmp/p/src/core.js:3:4)'), /^src\/core\.js: fixed foundation code[\s\S]*project's own files/);
  assert.match(foundationNote(env, 'at C:\\p\\src\\core.js:3:4'), /src\/core\.js/);
  assert.equal(foundationNote(env, 'src/my-app.js and src/core.json and src/core.js2 fail'), '');
  assert.equal(foundationNote({}, 'src/core.js'), '');
  assert.equal(isFoundationFile({}, 'src/core.js'), false);
});

test('texts of the foundation are vocabulary of the project, not inputs of its tests', async (t) => {
  const projectDir = useTempDir(t);
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(projectDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, rel), text);
  };
  const foundation = { 'src/core.js': "export const REFUSED = 'The request was refused, sorry.';\n" };
  write('src/core.js', foundation['src/core.js']);
  write('src/a.js', "export const f = (text) => (text === 'The request was refused, sorry.' ? 'later' : 'now');\n");
  write('test/a.test.js', "import { f } from '../src/a.js';\nassert.equal(f('The request was refused, sorry.'), 'later');\n");
  const env = /** @type {any} */ ({ projectDir, spec: {}, plan: {} });
  assert.equal((await findFittedFiles({ ...env, foundation: digestsOf(foundation) })).length, 0, 'the text belongs to the foundation');
  write('src/core.js', 'export const a = 1;\n');
  assert.equal((await findFittedFiles(env)).length, 1, 'without the foundation it is a fixed answer');
  assert.equal((await findFittedFiles({ ...env, foundation: digestsOf({ 'src/a.js': '' }) })).length, 0, 'code of the foundation is not examined');
  assert.equal((await findFittedFiles({ ...env, foundation: digestsOf({ 'test/a.test.js': '' }) })).length, 0, 'nor compared with its own tests');
});
