// @ts-check
/** Files for running and deploying the site: start scripts, Docker, services, settings example, links in the guides. */
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ENV_VARS, loadEnv, parseEnv } from '../src/env.js';
import { removeDir, tempDir } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const firstRun = require('../deploy/first-run.cjs');
const run = promisify(execFile);

/** @param {string} file relative to the project @returns {string} with `\n` line ends */
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');

const hasShell = spawnSync('sh', ['-c', 'exit 0']).status === 0;

/** A copy of the files the start scripts need, with a server that only reports. @param {import('node:test').TestContext} t */
function projectCopy(t) {
  const dir = tempDir('site with space ');
  t.after(() => removeDir(dir));
  fs.mkdirSync(path.join(dir, 'deploy'));
  for (const file of ['.env.example', 'package.json', 'deploy/first-run.cjs', 'deploy/start.sh']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, 'server.js'), "console.log('SERVER in ' + process.cwd());\n");
  return dir;
}

/* ----------------------------------------------------------------------------------------- settings */

test('.env.example and src/env.js know the same settings, and each one is explained', () => {
  const text = read('.env.example');
  assert.deepEqual(Object.keys(parseEnv(text)).sort(), Object.keys(ENV_VARS).sort());
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (/^[A-Z_]+=/.test(line)) assert.match(lines[i - 1], /^# \S/, `${line} has no explanation above it`);
  });
  // Copied unchanged, it must neither break the start nor lock fields of the admin page.
  const env = loadEnv({ file: false, env: parseEnv(text) });
  assert.deepEqual({ ...env, explicit: null }, { ...loadEnv({ file: false, env: {} }), explicit: null });
});

test('every setting that a guide or a deployment file names exists', () => {
  const known = new Set(Object.keys(ENV_VARS));
  const prefixes = /\b(?:WA_[A-Z_]+|WHATSAPP_[A-Z_]+|SMTP_[A-Z_]+|AI_[A-Z_]+|ADMIN_[A-Z_]+|OWNER_[A-Z_]+|CALLMEBOT_[A-Z_]+|PUBLIC_[A-Z_]+|TRUST_[A-Z_]+|DATA_[A-Z_]+)\b/g;
  const files = ['README.md', 'docs/ADMIN.md', 'docs/DEPLOY.md', 'docs/WHATSAPP.md', 'Dockerfile', 'docker-compose.yml',
    ...fs.readdirSync(path.join(ROOT, 'deploy')).map((name) => `deploy/${name}`)];
  for (const file of files) {
    for (const [name] of read(file).matchAll(prefixes)) assert.ok(known.has(name), `${file} names ${name}`);
  }
});

test('the hosts’ files name the header that carries the visitor address there', () => {
  /** @param {string} value */
  const parsed = (value) => loadEnv({ file: false, env: { TRUST_PROXY: value } }).TRUST_PROXY;
  assert.equal(parsed(/key: TRUST_PROXY\n\s+value: "?([\w-]+)/.exec(read('deploy/render.yaml'))?.[1] ?? ''), 'cf-connecting-ip');
  assert.equal(parsed(/TRUST_PROXY = "([\w-]+)"/.exec(read('deploy/fly.toml'))?.[1] ?? ''), 'fly-client-ip');
});

test('the guides give the password command with the data folder for every host', () => {
  const command = 'DATA_DIR=/data';
  for (const host of ['Fly.io', 'Railway', 'Render']) {
    for (const file of ['docs/DEPLOY.md', 'docs/ADMIN.md']) {
      const lines = read(file).split('\n').filter((line) => line.includes('set-admin-password.js') && line.includes(host));
      assert.ok(lines.some((line) => line.includes(command)), `${file}: ${host}`);
    }
  }
});

/* ---------------------------------------------------------------------------------------- first run */

test('first run: creates .env with a new password once', (t) => {
  const dir = projectCopy(t);
  const password = firstRun.createEnvFile(dir);
  assert.match(password, /^[A-Za-z0-9]{5}(?:-[A-Za-z0-9]{5}){3}$/);
  const env = loadEnv({ cwd: dir, env: {} });
  assert.equal(env.ADMIN_PASSWORD, password);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
  assert.equal(firstRun.createEnvFile(dir), '', 'an existing .env is left alone');
  assert.equal(loadEnv({ cwd: dir, env: {} }).ADMIN_PASSWORD, password);
  assert.notEqual(firstRun.createPassword(), firstRun.createPassword());
});

test('first run: shows no password that would not work, because the site has an admin already', (t) => {
  const dir = projectCopy(t);
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'site.db'), '');
  assert.equal(firstRun.createEnvFile(dir), '');
  assert.equal(loadEnv({ cwd: dir, env: {} }).ADMIN_PASSWORD, '');
});

test('first run: works with an example file that was saved on Windows', (t) => {
  const dir = projectCopy(t);
  const file = path.join(dir, '.env.example');
  fs.writeFileSync(file, read('.env.example').replaceAll('\n', '\r\n'));
  const password = firstRun.createEnvFile(dir);
  assert.equal(loadEnv({ cwd: dir, env: {} }).ADMIN_PASSWORD, password);
});

test('first run: accepts Node.js from 22.16 on, except 23', () => {
  for (const version of ['v22.16.0', '22.24.1', 'v24.0.0', 'v100.0.0']) {
    assert.equal(firstRun.isSupported(version), true, version);
  }
  for (const version of ['v22.15.1', 'v23.11.0', 'v21.99.0', 'v20.18.0', 'v0.12.0', '', 'x']) {
    assert.equal(firstRun.isSupported(version), false, version);
  }
  assert.equal(JSON.parse(read('package.json')).engines.node, '^22.16.0 || >=24');
});

/* ------------------------------------------------------------------------------------ start scripts */

test('start.sh is valid and starts the site from any folder', { skip: !hasShell && 'no sh here' }, async (t) => {
  assert.equal(spawnSync('sh', ['-n', path.join(ROOT, 'deploy', 'start.sh')]).status, 0);
  assert.ok(!fs.readFileSync(path.join(ROOT, 'deploy', 'start.sh')).includes(13), 'a carriage return breaks sh');
  const dir = projectCopy(t);
  const script = path.join(dir, 'deploy', 'start.sh');
  const first = await run('sh', [script], { cwd: path.dirname(dir) });
  assert.match(first.stdout, /password: {2}\S{23}\n/);
  assert.match(first.stdout, /SERVER in .*site with space /);
  const second = await run('sh', [script], { cwd: dir });
  assert.doesNotMatch(second.stdout, /password/, 'the password is shown only once');
});

test('start.sh explains a missing Node.js', { skip: !hasShell && 'no sh here' }, async (t) => {
  const dir = projectCopy(t);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const shell = spawnSync('sh', ['-c', 'command -v sh']).stdout.toString().trim();
  const dirname = spawnSync('sh', ['-c', 'command -v dirname']).stdout.toString().trim();
  if (!path.isAbsolute(shell) || !path.isAbsolute(dirname)) return t.skip('the tools could not be isolated');
  fs.symlinkSync(dirname, path.join(bin, 'dirname'));
  const result = spawnSync(shell, [path.join(dir, 'deploy', 'start.sh')], { env: { PATH: bin } });
  assert.equal(result.status, 1);
  assert.match(result.stderr.toString(), /Node\.js is not installed/);
});

test('start.bat has Windows line ends and only jumps to labels that exist', () => {
  const bytes = fs.readFileSync(path.join(ROOT, 'deploy', 'start.bat'));
  const text = bytes.toString('latin1');
  assert.ok(bytes.every((byte) => byte < 128), 'other characters appear garbled in the Windows console');
  assert.equal(text.replaceAll('\r\n', '').includes('\n'), false, 'cmd.exe misses labels in files with Unix line ends');
  for (const [, label] of text.matchAll(/goto (\w+)/g)) assert.match(text, new RegExp(`^:${label}\\r$`, 'm'));
  assert.ok(text.includes('cd /d "%~dp0.."') && text.includes('node deploy\\first-run.cjs'));
});

/* ------------------------------------------------------------------------------------------- Docker */

test('the image needs a volume but declares none, and its files are not secret', () => {
  const dockerfile = read('Dockerfile');
  assert.doesNotMatch(dockerfile, /^VOLUME/m, 'Railway refuses to build such a file');
  assert.match(dockerfile, /^HEALTHCHECK/m);
  for (const [, script] of dockerfile.matchAll(/^CMD \["node", "([^"]+)"/gm)) assert.ok(fs.existsSync(path.join(ROOT, script)));
  // The array form is JSON; with a typing mistake Docker would silently run it through a shell.
  const check = /^HEALTHCHECK[^\n]*\\\n\s*CMD (\[.*\])$/m.exec(dockerfile);
  assert.equal(JSON.parse(check?.[1] ?? '[]').length, 3);
  const ignored = read('.dockerignore').split('\n');
  for (const entry of ['.env', 'data', '**/*.db', 'node_modules', '.git']) assert.ok(ignored.includes(entry), entry);
});

test('the health check of the image tells a healthy site from a sick one', async (t) => {
  const { createServer } = await import('node:http');
  let status = 200;
  const server = createServer((_req, res) => res.writeHead(status).end());
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  t.after(() => server.close());
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const command = JSON.parse(/^HEALTHCHECK[^\n]*\\\n\s*CMD (\[.*\])$/m.exec(read('Dockerfile'))?.[1] ?? '[]');
  const check = () => run(process.execPath, command.slice(1), { env: { ...process.env, PORT: String(port) } });
  await check();
  status = 503;
  await assert.rejects(check(), (/** @type {any} */ err) => err.code === 1);
});

test('deployment files agree on port, data folder and health check', () => {
  for (const file of ['Dockerfile', 'docker-compose.yml', 'deploy/fly.toml', 'deploy/render.yaml']) {
    assert.match(read(file), /8080/, file);
    assert.match(read(file), /\/data\b/, file);
  }
  for (const file of ['deploy/fly.toml', 'deploy/render.yaml']) assert.match(read(file), /\/healthz/, file);
  const { apps: [app] } = require('../deploy/ecosystem.config.cjs');
  assert.equal(path.resolve(app.cwd), ROOT);
  assert.ok(fs.existsSync(path.join(app.cwd, app.script)));
  assert.equal(app.instances, 1);
});

/* ------------------------------------------------------------------------------------------- guides */

const GUIDES = ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];

/** Anchor that GitHub gives a heading. @param {string} heading */
const anchorOf = (heading) => heading.trim().toLowerCase().replace(/[`*]/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '')
  .replace(/\s/g, '-');

/** @param {string} file */
const anchorsOf = (file) => new Set(read(file).replace(/^\s*```[\s\S]*?^\s*```/gm, '').split('\n')
  .flatMap((line) => /^#{1,6} (.+)$/.exec(line)?.[1] ?? []).map(anchorOf));

test('every relative link in the guides leads to a file and a heading that exist', () => {
  assert.ok(GUIDES.length >= 4);
  let links = 0;
  for (const guide of GUIDES) {
    for (const [, target] of read(guide).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      links++;
      const [file, anchor] = target.split('#');
      const resolved = file ? path.join(path.dirname(guide), file) : guide;
      assert.ok(fs.existsSync(path.join(ROOT, resolved)), `${guide} links to ${target}`);
      if (anchor) {
        assert.ok(anchorsOf(resolved.replaceAll(path.sep, '/')).has(anchor), `${guide} links to the heading ${target}`);
      }
    }
  }
  assert.ok(links > 20);
});

test('every command and script that a guide names exists', () => {
  const { scripts } = JSON.parse(read('package.json'));
  for (const command of Object.values(scripts)) {
    const file = /node (\S+\.js)$/.exec(command)?.[1];
    if (file) assert.ok(fs.existsSync(path.join(ROOT, file)), command);
  }
  const files = [...GUIDES, ...fs.readdirSync(path.join(ROOT, 'deploy')).map((name) => `deploy/${name}`)];
  for (const file of files) {
    const text = read(file);
    for (const [, name] of text.matchAll(/npm run ([a-z][a-z:-]*)/g)) assert.ok(name in scripts, `${file}: npm run ${name}`);
    for (const [name] of text.matchAll(/(?<![\w/.-])(?:scripts|deploy)[/\\][\w.-]*\w/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, name.replace('\\', '/'))), `${file} names ${name}`);
    }
  }
});
