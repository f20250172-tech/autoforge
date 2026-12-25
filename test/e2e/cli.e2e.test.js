// @ts-check
/** The command-line interface as people use it: `node bin/forge.js …` as a child process. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeLlmServer } from '../helpers/fake-llm-server.js';
import { useTempDir } from '../helpers/tmp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FORGE = path.join(ROOT, 'bin', 'forge.js');
const KEY = 'freellmapi-e2e-0123456789';
const TIMEOUT = { timeout: 120_000 };
const isWindows = process.platform === 'win32';

/** @param {import('node:test').TestContext} t */
function useForge(t) {
  const dir = useTempDir(t);
  const env = {
    ...process.env,
    FORGE_HOME: path.join(dir, 'home'),
    FORGE_PROJECTS: path.join(dir, 'projects'),
    NO_COLOR: '1',
  };

  /** @param {string} cmd @param {string[]} args @param {Record<string, string>} [extraEnv] */
  function launch(cmd, args, extraEnv = {}) {
    const child = spawn(cmd, args, { cwd: dir, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill('SIGKILL'));
    const output = { out: '', err: '' };
    child.stdout.on('data', (chunk) => { output.out += chunk; });
    child.stderr.on('data', (chunk) => { output.err += chunk; });
    /** @type {Promise<{ code: number | null, signal: string | null, out: string, err: string }>} */
    const done = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal, ...output }));
    });
    /** @param {RegExp} pattern @returns {Promise<RegExpExecArray>} */
    const waitFor = async (pattern) => {
      for (;;) {
        const match = pattern.exec(output.out);
        if (match) return match;
        if (child.exitCode !== null) assert.fail(`ended early: ${output.out}${output.err}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    return { child, done, waitFor };
  }
  return {
    dir,
    env,
    launch,
    /** @param {string[]} args @param {Record<string, string>} [extraEnv] */
    forge: (args, extraEnv) => launch(process.execPath, [FORGE, ...args], extraEnv).done,
    /** @param {string[]} args */
    start: (args) => launch(process.execPath, [FORGE, 'start', ...args]),
  };
}

test('--help and unknown commands', TIMEOUT, async (t) => {
  const { forge } = useForge(t);
  const help = await forge(['--help']);
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /Usage: node .*forge\.js <command>/);
  assert.equal(help.err, '', 'no warnings from Node.js');
  assert.equal((await forge(['nope'])).code, 2);
});

test('setup with a gateway, doctor, a queued build', TIMEOUT, async (t) => {
  const server = await startFakeLlmServer();
  t.after(() => server.close());
  const { forge } = useForge(t);
  const setup = await forge(
    ['setup', '--preset', 'freellmapi', '--url', server.baseUrl, '--key-env', 'E2E_KEY'],
    { E2E_KEY: KEY },
  );
  assert.equal(setup.code, 0, setup.out + setup.err);
  assert.match(setup.out, /Connected\. 2 models available/);
  assert.ok(!(setup.out + setup.err).includes(KEY));
  assert.equal(server.requests[0].headers.authorization, `Bearer ${KEY}`);

  const doctor = await forge(['doctor', '--json']);
  assert.equal(doctor.code, 0, doctor.out + doctor.err);
  const { checks } = JSON.parse(doctor.out);
  assert.equal(checks.find((/** @type {any} */ c) => c.id === 'provider:freellmapi').status, 'ok');
  assert.match((await forge(['doctor'])).out, /\[ ok \] Database engine/);

  const queued = await forge(['build', 'A page that says "hello" & 100% more', '--no-wait', '--json']);
  assert.equal(queued.code, 0, queued.err);
  const runs = JSON.parse((await forge(['runs', '--json'])).out).runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, JSON.parse(queued.out).run.id);
  assert.equal(runs[0].status, 'queued');
  assert.equal(runs[0].input.request, 'A page that says "hello" & 100% more');
});

test('start, sign in, stop', TIMEOUT, async (t) => {
  if (!fs.existsSync(path.join(ROOT, 'src', 'server', 'server.js'))) {
    t.skip('src/server/server.js does not exist yet');
    return;
  }
  const { forge, start } = useForge(t);
  const daemon = start(['--port', '0', '--no-open']);
  const [, link] = await daemon.waitFor(/(http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/);
  const signIn = await fetch(link, { redirect: 'manual' });
  assert.equal(signIn.status, 302);
  const status = await fetch(
    new URL('/api/status', link),
    { headers: { Authorization: `Bearer ${new URL(link).searchParams.get('token')}` } },
  );
  assert.equal(status.status, 200);

  const second = await forge(['start', '--port', '0', '--no-open']);
  assert.equal(second.code, 1);
  assert.match(second.err, new RegExp(`process ${daemon.child.pid} `));
  assert.equal(JSON.parse((await forge(['status', '--json'])).out).daemon.pid, daemon.child.pid);

  daemon.child.kill('SIGINT');
  const stopped = await daemon.done;
  if (isWindows) return; // there, kill() ends a process without telling it first
  assert.equal(stopped.code, 0, stopped.err);
  assert.match(stopped.out, /AutoForge has stopped/);
  const again = start(['--port', '0', '--no-open', '--json']);
  await again.waitFor(/"link"/);
  again.child.kill('SIGTERM');
  assert.equal((await again.done).code, 0);
});

test('start.sh refuses an old Node.js and starts AutoForge otherwise', {
  ...TIMEOUT,
  skip: isWindows && 'needs a POSIX shell',
}, async (t) => {
  const { dir, env, launch } = useForge(t);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'node'),
    '#!/bin/sh\n[ "$1" = "--version" ] && echo v18.0.0\nexit 1\n',
    { mode: 0o755 },
  );
  const script = path.join(ROOT, 'start.sh');
  const old = await launch('sh', [script], { PATH: `${bin}${path.delimiter}${process.env.PATH}` }).done;
  assert.equal(old.code, 1);
  assert.match(old.out, /This computer has v18\.0\.0[\s\S]*https:\/\/nodejs\.org/);

  const first = await launch('sh', [script]).done;
  assert.match(first.out, /Welcome to AutoForge/, 'the first start runs the setup');
  assert.notEqual(first.code, 0, 'without answers it does not go on');

  assert.ok(fs.existsSync(env.FORGE_HOME));
  const PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`;
  const daemon = launch('sh', [script, '--port', '0', '--no-open'], { PATH });
  await daemon.waitFor(/\?token=/);
  daemon.child.kill('SIGTERM');
  assert.equal((await daemon.done).code, 0);
});

test('start.bat has the line endings cmd.exe needs', () => {
  const text = fs.readFileSync(path.join(ROOT, 'start.bat'), 'utf8');
  assert.equal(text.replaceAll('\r\n', '').includes('\n'), false);
  for (const [, label] of text.matchAll(/goto (\w+)/g)) assert.match(text, new RegExp(`^:${label}\\r$`, 'm'));
});
