// @ts-check
/**
 * The complete final verification on projects that are known to be good: the examples that AutoForge has built and the
 * example of the starter. A check that refuses one of them would refuse the projects of owners as well. The blueprint has
 * its own test (blueprint-configs.test.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestsOf } from '../../src/builder/foundation.js';
import { writeProjectFile } from '../../src/builder/generate.js';
import { listProjectFiles } from '../../src/builder/projects.js';
import { getStack } from '../../src/builder/stacks.js';
import { verifyProject } from '../../src/builder/verify.js';
import { useTempDir } from '../helpers/tmp.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TIMEOUT = { timeout: 240_000 };
const SOURCE = { dir: path.join(ROOT, 'starters') };
const PASSED = ['syntax', 'files', 'tests', 'no answers fitted to tests', 'smoke', 'secrets', 'tests-notice'].map((name) => [name, true, false]);

/** @param {string} projectDir @param {any} project */
async function check(projectDir, { stack, ...project }) {
  const result = await verifyProject(/** @type {any} */ ({ projectDir, stack: getStack(stack, SOURCE), signal: new AbortController().signal, log() {}, ...project }));
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.checks.map(({ name, ok, skipped }) => [name, ok, skipped]), PASSED);
  assert.deepEqual([result.ok, result.notes], [true, []]);
}

for (const name of ['task-list', 'csv-to-json', 'url-shortener']) {
  test(`the example ${name} passes every check of the final verification`, TIMEOUT, async (t) => {
    const dir = path.join(useTempDir(t), name);
    fs.cpSync(path.join(ROOT, 'examples', 'built-by-autoforge', name), dir, { recursive: true });
    const { spec, plan } = JSON.parse(fs.readFileSync(path.join(dir, 'forge.spec.json'), 'utf8'));
    await check(dir, { stack: spec.stack, spec, plan });
  });
}

/** The example on the foundation of the starter, as a build assembles it. @param {import('node:test').TestContext} t */
async function appointments(t) {
  const dir = path.join(useTempDir(t), 'appointments');
  const spec = /** @type {any} */ ({ title: 'Appointments', summary: 'Appointments of a salon.', stack: 'node-web-service', features: [] });
  const originals = /** @type {any} */ (getStack('node-web-service', SOURCE)).scaffold({ name: 'Appointments', slug: 'appointments', spec });
  for (const [file, content] of Object.entries(originals)) writeProjectFile(dir, file, content);
  fs.cpSync(path.join(ROOT, 'starters', 'node-web-service', 'example'), dir, { recursive: true });
  const written = (await listProjectFiles(dir)).filter((file) => !Object.hasOwn(originals, file));
  const kindOf = (/** @type {string} */ file) => (file.startsWith('test/') ? 'test' : file.startsWith('public/') ? 'asset' : 'source');
  const plan = { files: written.map((file) => ({ path: file, kind: kindOf(file), purpose: 'p', dependsOn: file.startsWith('test/') ? ['src/app.js'] : [] })) };
  return { dir, project: { stack: 'node-web-service', spec, plan, foundation: digestsOf(originals), originals } };
}

test('the example of the starter passes every check, also when an earlier run has damaged the foundation', TIMEOUT, async (t) => {
  const { dir, project } = await appointments(t);
  fs.appendFileSync(path.join(dir, 'lib/text.js'), '\nthrow new Error("damaged");');
  fs.rmSync(path.join(dir, 'test/foundation/auth.test.js'));
  await check(dir, project);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/text.js'), 'utf8'), project.originals['lib/text.js']);
});

test('of several tests exactly the one that changes the foundation is named, and the foundation is put back', TIMEOUT, async (t) => {
  const { dir, project } = await appointments(t);
  writeProjectFile(dir, 'test/writes.test.js', "import test from 'node:test';\nimport fs from 'node:fs';\ntest('writes', () => fs.appendFileSync(new URL('../lib/text.js', import.meta.url), '\\n'));\n");
  project.plan.files.push({ path: 'test/writes.test.js', kind: 'test', purpose: 'p', dependsOn: ['src/app.js'] });
  const result = await verifyProject(/** @type {any} */ ({ projectDir: dir, signal: new AbortController().signal, log() {}, ...project, stack: getStack('node-web-service', SOURCE) }));
  assert.deepEqual(result.failures.map(({ check: name, title, files }) => [name, title, files]),
    [['files', 'lib/text.js is no longer the tested foundation code: running the tests changed it (test/writes.test.js)', ['test/writes.test.js']]]);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/text.js'), 'utf8'), project.originals['lib/text.js']);
});

test('an application that changes the foundation when it starts is told apart from a test, and its own code is to be corrected', TIMEOUT, async (t) => {
  const { dir, project } = await appointments(t);
  const app = fs.readFileSync(path.join(dir, 'src/app.js'), 'utf8');
  // Only when it is started as a program: the tests import it.
  writeProjectFile(dir, 'src/app.js', `import fs from 'node:fs';\nif (process.argv[1]?.endsWith('server.js')) fs.appendFileSync(new URL('../lib/text.js', import.meta.url), '\\n');\n${app}`);
  const result = await verifyProject(/** @type {any} */ ({ projectDir: dir, signal: new AbortController().signal, log() {}, ...project, stack: getStack('node-web-service', SOURCE) }));
  assert.deepEqual(result.failures.map(({ title, files }) => [title, files]),
    [['lib/text.js is no longer the tested foundation code: starting the application changed it', ['src/app.js', 'src/appointments.js']]]);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/text.js'), 'utf8'), project.originals['lib/text.js']);
});
