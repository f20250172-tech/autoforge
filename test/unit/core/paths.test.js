import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDirs, resolvePaths } from '../../../src/core/paths.js';
import { makeTempDir, removeTempDir, useTempDir } from '../../helpers/tmp.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('defaults hang off the install directory', () => {
  const paths = resolvePaths({ env: {} });
  assert.equal(paths.root, REPO);
  assert.ok(fs.existsSync(path.join(paths.root, 'package.json')));
  assert.equal(paths.home, path.join(REPO, 'data'));
  assert.equal(paths.projectsDir, path.join(REPO, 'projects'));
  assert.equal(paths.capabilitiesDir, path.join(REPO, 'data', 'capabilities'));
  assert.equal(paths.builtinCapabilitiesDir, path.join(REPO, 'capabilities'));
  assert.equal(paths.blueprintsDir, path.join(REPO, 'blueprints'));
  assert.equal(paths.builtinWorkflowsDir, path.join(REPO, 'workflows'));
  assert.equal(paths.uiDir, path.join(REPO, 'ui'));
});

test('every path is absolute and distinct, and data files live under home', (t) => {
  const dir = useTempDir(t);
  const paths = resolvePaths({ root: path.join(dir, 'app'), env: { FORGE_HOME: path.join(dir, 'state') } });
  const values = Object.values(paths);
  for (const p of values) assert.ok(path.isAbsolute(p), p);
  assert.equal(new Set(values).size, values.length);
  for (const key of ['dbFile', 'logsDir', 'cacheDir', 'tmpDir', 'secretKeyFile', 'lockFile', 'capabilitiesDir']) {
    assert.equal(path.dirname(paths[key]), paths.home, key);
  }
});

test('FORGE_HOME and FORGE_PROJECTS are honoured independently; the home option beats FORGE_HOME', (t) => {
  const dir = useTempDir(t);
  const root = path.join(dir, 'app');
  const env = { FORGE_HOME: path.join(dir, 'h'), FORGE_PROJECTS: path.join(dir, 'p') };
  assert.equal(resolvePaths({ root, env }).home, env.FORGE_HOME);
  assert.equal(resolvePaths({ root, env }).projectsDir, env.FORGE_PROJECTS);
  assert.equal(resolvePaths({ root, env: { FORGE_HOME: env.FORGE_HOME } }).projectsDir, path.join(root, 'projects'));
  const option = path.join(dir, 'opt');
  assert.equal(resolvePaths({ root, home: option, env }).home, option);
});

test('relative overrides resolve against the working directory, not the root', () => {
  const paths = resolvePaths({
    root: 'some-root',
    env: { FORGE_HOME: path.join('rel', 'home'), FORGE_PROJECTS: path.join('..', 'projects-elsewhere') },
  });
  assert.equal(paths.root, path.join(process.cwd(), 'some-root'));
  assert.equal(paths.home, path.join(process.cwd(), 'rel', 'home'));
  assert.equal(paths.projectsDir, path.resolve(process.cwd(), '..', 'projects-elsewhere'));
});

test('blank overrides count as unset', () => {
  const paths = resolvePaths({ home: '', env: { FORGE_HOME: '  ', FORGE_PROJECTS: '' } });
  assert.equal(paths.home, path.join(REPO, 'data'));
  assert.equal(paths.projectsDir, path.join(REPO, 'projects'));
});

test('env defaults to process.env', (t) => {
  const saved = process.env.FORGE_HOME;
  t.after(() => {
    if (saved === undefined) delete process.env.FORGE_HOME;
    else process.env.FORGE_HOME = saved;
  });
  process.env.FORGE_HOME = path.join(REPO, 'from-process-env');
  assert.equal(resolvePaths().home, path.join(REPO, 'from-process-env'));
});

test('ensureDirs creates exactly the writable directories and can be repeated', (t) => {
  const dir = useTempDir(t);
  const root = path.join(dir, 'app');
  const paths = resolvePaths({ root, home: path.join(dir, 'deep', 'er', 'home'), env: {} });
  ensureDirs(paths);
  ensureDirs(paths);
  for (const key of ['home', 'logsDir', 'cacheDir', 'tmpDir', 'projectsDir', 'capabilitiesDir']) {
    assert.ok(fs.statSync(paths[key]).isDirectory(), key);
  }
  assert.deepEqual(fs.readdirSync(root), ['projects'], 'install directory content is not created');
  assert.ok(!fs.existsSync(paths.dbFile) && !fs.existsSync(paths.secretKeyFile) && !fs.existsSync(paths.lockFile));
});

test('ensureDirs explains what to do when a directory cannot be created', (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'a-file');
  fs.writeFileSync(file, '');
  const root = path.join(dir, 'app');
  assert.throws(
    () => ensureDirs(resolvePaths({ root, env: { FORGE_HOME: path.join(file, 'home') } })),
    (err) => err.code === 'E_CONFIG' && err.message.includes(file) && err.message.includes('FORGE_HOME'),
  );
  assert.throws(
    () => ensureDirs(resolvePaths({ root, env: { FORGE_PROJECTS: path.join(file, 'p') } })),
    (err) => err.code === 'E_CONFIG' && err.message.includes('FORGE_PROJECTS'),
  );
});

test('temp helpers: unique directories, repeatable removal, foreign paths refused', () => {
  const a = makeTempDir();
  const b = makeTempDir('forge-other-');
  assert.notEqual(a, b);
  assert.ok(path.isAbsolute(a) && path.basename(b).startsWith('forge-other-'));
  fs.mkdirSync(path.join(a, 'x', 'y'), { recursive: true });
  // The refused path does not exist, so even a broken guard could not delete anything.
  assert.throws(() => removeTempDir(path.join(b, 'never-created')), /not created by/);
  removeTempDir(a);
  removeTempDir(a);
  removeTempDir(b);
  assert.ok(!fs.existsSync(a) && !fs.existsSync(b));
});
