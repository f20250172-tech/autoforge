// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFoundationFiles, digestsOf, foundationNote, isFoundationFile, restoreFoundation } from '../../../src/builder/foundation.js';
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
  fs.cpSync(path.join(FIXTURES, 'tiny-web'), path.join(dir, 'tiny-web'), { recursive: true });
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

test('a starter may say that its projects are built in steps, name the file that describes a project, and give rules for specifications', (t) => {
  const world = copy(t);
  // Without the three settings a starter is what it was.
  const [plain] = world.load();
  assert.deepEqual([plain.staged, plain.describe, plain.specRules], [false, null, '']);
  assert.doesNotMatch(describeStacks(['tiny-web'], [plain]), /Rules for a specification/);

  world.manifest({ staged: true, describe: 'server.js', specRules: 'F1 holds the main page.' });
  const [staged] = world.load();
  assert.deepEqual([staged.staged, staged.describe, staged.specRules, world.warnings], [true, 'server.js', 'F1 holds the main page.', []]);
  // The model that writes the specification sees the rules before it chooses the stack.
  assert.match(describeStacks(['tiny-web'], [staged]), /Rules for a specification on "tiny-web": F1 holds the main page\./);

  // The limits, both sides.
  world.manifest({ specRules: 'x'.repeat(1500) });
  assert.equal(world.load().length, 1);
  for (const [changes, reason] of /** @type {Array<[Record<string, unknown>, RegExp]>} */ ([
    [{ specRules: 'x'.repeat(1501) }, /specRules/],
    [{ specRules: '   ' }, /specRules/],
    [{ staged: 'yes' }, /staged/],
    [{ describe: 'lib/nowhere.js' }, /lib\/nowhere\.js, which is not a file of the template/],
  ])) {
    world.warnings.length = 0;
    world.manifest({ staged: true, describe: 'server.js', specRules: 'ok', ...changes });
    assert.deepEqual(world.load(), [], JSON.stringify(changes));
    assert.match(world.warnings.join('\n'), reason);
  }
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
  const [stack] = loadStarters(FIXTURES).filter(({ id }) => id === 'tiny-web');
  const spec = /** @type {any} */ ({ features: [{ id: 'F1' }] });
  const file = (/** @type {string} */ p, kind = 'source', dependsOn = ['src/foundation/service.js']) =>
    ({ path: p, purpose: 'does something', kind, exports: ['x()'], dependsOn, approxLines: 10, covers: ['F1'] });
  const plan = (/** @type {any[]} */ ...extra) => /** @type {any} */ ({ overview: '', testStrategy: '', dependencies: [], files: [file('src/routes.js'), file('test/routes.test.js', 'test', ['src/routes.js']), ...extra] });
  assert.deepEqual(validatePlan(plan(), spec, stack, { maxFiles: 9 }), []);
  for (const path_ of ['src/foundation/service.js', 'SRC/Foundation/Service.js']) {
    assert.match(validatePlan(plan(file(path_, 'source', [])), spec, stack, { maxFiles: 9 }).join('\n'), /already exists in this stack/, path_);
  }
  // Other ways to write the same file, which would replace the tested code.
  for (const path_ of ['src//foundation/service.js', 'src/./foundation/service.js', 'src/x/../foundation/service.js', 'src\\foundation\\service.js', 'SRC//foundation/service.js']) {
    assert.match(validatePlan(plan(file(path_, 'source', [])), spec, stack, { maxFiles: 9 }).join('\n'), /not a clean project-relative path.*already exists in this stack, so remove it/, path_);
    assert.equal(isFoundationFile({ foundation: digestsOf({ 'src/foundation/service.js': '' }) }, path_), true, path_);
  }
  assert.equal(isFoundationFile({ foundation: digestsOf({ 'src/foundation/service.js': '' }) }, 'src/service.js'), false);
});

test('a plan holds files only: folders, files below files and unclean paths are sent back with a reason', () => {
  const [stack] = loadStarters(FIXTURES).filter(({ id }) => id === 'tiny-web');
  const spec = /** @type {any} */ ({ features: [{ id: 'F1' }] });
  const file = (/** @type {string} */ p, kind = 'source') => ({ path: p, purpose: 'does something', kind, exports: ['x()'], dependsOn: kind === 'test' ? ['src/routes.js'] : [], approxLines: 10, covers: ['F1'] });
  const errorsOf = (/** @type {string[]} */ ...paths) => validatePlan(/** @type {any} */ ({
    overview: '', testStrategy: '', dependencies: [], files: [file('src/routes.js'), file('test/routes.test.js', 'test'), ...paths.map((p) => file(p))],
  }), spec, stack, { maxFiles: 9 }).join('\n');
  /** @type {Array<[string[], RegExp]>} */
  const refused = [
    [['src/foundation'], /"src\/foundation" is a folder, because the project has the file "src\/foundation\/service\.js"/],
    [['SRC'], /"SRC" is a folder/],
    [['server.js/x.js'], /"server\.js\/x\.js" cannot be written, because "server\.js" is a file and not a folder/],
    [['src/pages', 'src/Pages/home.js'], /"src\/pages" is a folder[\s\S]*"src\/Pages\/home\.js" cannot be written/],
    [['src/list.js/'], /"src\/list\.js\/" is not a clean .* write "src\/list\.js"/],
    [['src//list.js'], /write "src\/list\.js"/], [['src/./list.js'], /write "src\/list\.js"/], [['src\\list.js'], /write "src\/list\.js"/],
    [['../list.js'], /not a clean/], [['src/../../list.js'], /not a clean/], [['/etc/list.js'], /not a clean/], [['src/my list.js'], /not a clean/],
    [['src/list.js', 'src/List.js'], /"src\/List\.js" is listed twice \(upper and lower case make no other file\)/],
    [['src/list.js', 'src/list.js'], /"src\/list\.js" is listed twice/],
    [['forge.spec.json'], /written by AutoForge itself/],
  ];
  for (const [paths, message] of refused) assert.match(errorsOf(...paths), message, paths.join(', '));
  // Honest neighbours: a name that only begins like another one, deeper folders, dots in names.
  assert.equal(errorsOf('src/foundation.js', 'src/foundation/extra.js', 'src/routes.js.map.js', 'src/a/b/c.d.js', 'server.json', 'lib/service.js'), '');
});

test('changed files of the foundation are put back, whatever took their place', (t) => {
  const dir = useTempDir(t);
  const originals = { 'package.json': '{}', 'lib/a.js': 'a', 'lib/b.js': 'b', 'lib/c.js': 'c' };
  const env = { projectDir: dir, foundation: digestsOf(originals), originals };
  assert.deepEqual(restoreFoundation(env), { restored: ['package.json', 'lib/a.js', 'lib/b.js', 'lib/c.js'], lost: [] });
  assert.deepEqual(restoreFoundation(env), { restored: [], lost: [] });
  fs.writeFileSync(path.join(dir, 'lib/a.js'), 'other');
  fs.rmSync(path.join(dir, 'lib/b.js'));
  fs.mkdirSync(path.join(dir, 'lib/b.js', 'x'), { recursive: true });
  const outside = path.join(useTempDir(t), 'outside.js');
  fs.writeFileSync(outside, 'mine');
  fs.rmSync(path.join(dir, 'lib/c.js'));
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'lib/c.js'), 'other');
  else fs.symlinkSync(outside, path.join(dir, 'lib/c.js'));
  assert.deepEqual(restoreFoundation(env), { restored: ['lib/a.js', 'lib/b.js', 'lib/c.js'], lost: [] });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'mine', 'nothing is written through a link');
  // An update of AutoForge in the middle of a build: the starter does not hold the same file any more.
  fs.writeFileSync(path.join(dir, 'lib/a.js'), 'other');
  assert.deepEqual(restoreFoundation({ ...env, originals: { ...originals, 'lib/a.js': 'newer' } }), { restored: [], lost: ['lib/a.js'] });
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.js'), 'utf8'), 'other');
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

test('code of the foundation is not examined for special cases, and its tests are not compared', async (t) => {
  const projectDir = useTempDir(t);
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(projectDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, rel), text);
  };
  write('src/a.js', "export const f = (text) => (text === 'one two, three' ? 7 : text.split(' ').length);\n");
  write('test/a.test.js', "import { f } from '../src/a.js';\ntest('f', () => { assert.equal(f('one two, three'), 7); });\n");
  const env = /** @type {any} */ ({ projectDir, spec: {}, plan: {} });
  assert.equal((await findFittedFiles(env)).length, 1, 'without a foundation it is a fixed answer');
  assert.equal((await findFittedFiles({ ...env, foundation: digestsOf({ 'src/a.js': '' }) })).length, 0, 'code of the foundation is not examined');
  assert.equal((await findFittedFiles({ ...env, foundation: digestsOf({ 'test/a.test.js': '' }) })).length, 0, 'nor compared with its own tests');
});
