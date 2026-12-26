// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  findFreePort, killTree, quoteBatchArg, resolveSpawn, runCommand, sanitizedEnv, startProcess, taskkillCommand,
  waitForPort, which,
} from '../../../src/core/proc.js';

const node = process.execPath;
const posixOnly = { skip: process.platform === 'win32' ? 'POSIX process groups' : false };

/** @param {import('node:test').TestContext} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    // A killed orphan stays visible as a zombie until init reaps it.
    if (process.platform !== 'linux') return true;
    return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

/** @param {() => unknown} condition @param {string} what */
async function until(condition, what) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail(`gave up waiting for ${what}`);
}

const STAY = 'setInterval(() => {}, 1000)';

/**
 * Script that starts a grandchild, prints its pid, then stays (or exits).
 * @param {{ child?: string, after?: string, stdio?: string }} [options]
 */
function parentScript({ child = STAY, after = STAY, stdio = 'inherit' } = {}) {
  return `
    const { spawn } = require('node:child_process');
    const c = spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: ${JSON.stringify(stdio)} });
    process.stdout.write('pid=' + c.pid + '\\n', () => { ${after} });`;
}

/** @param {string} output */
function grandchildPid(output) {
  const pid = Number(/pid=(\d+)/.exec(output)?.[1]);
  assert.ok(pid > 1, `no grandchild pid in ${JSON.stringify(output)}`);
  return pid;
}

describe('runCommand', () => {
  test('returns output, exit code and arguments verbatim', async (t) => {
    const args = ['a b', 'q"q', "it's", '$HOME', '`id`', '%PATH%', '', 'ünï', 'x\ny', '; echo hi'];
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args],
    });
    assert.deepEqual(JSON.parse(r.stdout), args);
    assert.equal(r.code, 0);
    assert.equal(r.signal, null);
    assert.deepEqual([r.timedOut, r.truncated, r.spawnFailed], [false, false, false]);
    assert.ok(r.durationMs >= 0);
  });

  test('a non-zero exit is a result', async (t) => {
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', 'console.error("bad"); process.exitCode = 3'],
    });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, 'bad\n');
    assert.equal(r.output, 'bad\n');
    assert.equal(r.spawnFailed, false);
  });

  test('runs in cwd', async (t) => {
    const cwd = tempDir(t);
    const r = await runCommand({ cmd: node, cwd, args: ['-p', 'process.cwd()'] });
    assert.equal(fs.realpathSync.native(r.stdout.trim()), fs.realpathSync.native(cwd));
  });

  test('missing executable: spawnFailed with a helpful message, no exception', async (t) => {
    const r = await runCommand({ cmd: 'forge-no-such-command', cwd: tempDir(t), stdin: 'ignored' });
    assert.equal(r.spawnFailed, true);
    assert.equal(r.code, null);
    assert.match(r.stderr, /forge-no-such-command.*not found/);
    assert.equal(r.output, r.stderr);
  });

  test('a file without execute permission is reported as spawnFailed', posixOnly, async (t) => {
    const cwd = tempDir(t);
    fs.writeFileSync(path.join(cwd, 'x.sh'), '#!/bin/sh\n', { mode: 0o644 });
    const r = await runCommand({ cmd: './x.sh', cwd });
    assert.equal(r.spawnFailed, true);
    assert.match(r.stderr, /permission denied/);
  });

  test('an argument list the system refuses is reported as spawnFailed', posixOnly, async (t) => {
    const r = await runCommand({ cmd: node, cwd: tempDir(t), args: ['-e', '0', 'x'.repeat(8_000_000)] });
    assert.equal(r.spawnFailed, true);
    assert.match(r.stderr, /E2BIG/);
  });

  test('rejects unusable options', async (t) => {
    const cwd = tempDir(t);
    const file = path.join(cwd, 'f');
    fs.writeFileSync(file, '');
    for (const bad of [path.join(cwd, 'nope'), file, '', /** @type {any} */ (undefined)]) {
      await assert.rejects(runCommand({ cmd: node, cwd: bad }), { code: 'E_CONFIG' });
    }
    for (const cmd of ['', ' ', 'a\0b', /** @type {any} */ (null)]) {
      await assert.rejects(runCommand({ cmd, cwd }), { code: 'E_VALIDATION' });
    }
    await assert.rejects(runCommand({ cmd: node, cwd, args: ['a\0'] }), { code: 'E_VALIDATION' });
    await assert.rejects(runCommand({ cmd: node, cwd, args: /** @type {any} */ ([1]) }), { code: 'E_VALIDATION' });
    await assert.rejects(runCommand({ cmd: node, cwd, timeoutMs: 0 }), { code: 'E_VALIDATION' });
    await assert.rejects(runCommand({ cmd: node, cwd, timeoutMs: NaN }), { code: 'E_VALIDATION' });
  });

  test('a huge timeout does not overflow into an immediate one', async (t) => {
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', 'setTimeout(() => {}, 100)'], timeoutMs: Infinity,
    });
    assert.deepEqual([r.code, r.timedOut], [0, false]);
  });

  test('multi-byte characters split across chunks survive', async (t) => {
    const script = `
      const b = Buffer.from('€😀');
      let i = 0;
      const next = () => { if (i < b.length) process.stdout.write(b.subarray(i, ++i), () => setTimeout(next, 15)); };
      next();`;
    /** @type {string[]} */
    const chunks = [];
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', script], onOutput: (c) => chunks.push(c),
    });
    assert.equal(r.stdout, '€😀');
    assert.equal(chunks.join(''), '€😀');
    assert.ok(chunks.length >= 2, 'the output really arrived in pieces');
  });

  test('an incomplete character at the very end is not lost silently', async (t) => {
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', 'process.stdout.write(Buffer.from([65, 0xe2, 0x82]))'],
    });
    assert.equal(r.stdout, 'A\ufffd');
  });

  test('stdout and stderr are kept apart and interleaved in order', async (t) => {
    const script = `
      const steps = [['stdout', 'a'], ['stderr', 'b'], ['stdout', 'c']];
      const next = () => { const s = steps.shift(); if (s) process[s[0]].write(s[1], () => setTimeout(next, 80)); };
      next();`;
    /** @type {string[]} */
    const seen = [];
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', script], onOutput: (c, s) => seen.push(`${s}:${c}`),
    });
    assert.deepEqual([r.stdout, r.stderr, r.output], ['ac', 'b', 'abc']);
    assert.deepEqual(seen, ['stdout:a', 'stderr:b', 'stdout:c']);
  });

  test('caps output across both streams while the child runs to completion', async (t) => {
    const cwd = tempDir(t);
    const script = `
      process.stderr.write('e'.repeat(500), () =>
        process.stdout.write('€'.repeat(1_000_000), () => require('node:fs').writeFileSync('done', '')));`;
    let live = 0;
    const r = await runCommand({
      cmd: node, cwd, args: ['-e', script], maxOutputBytes: 1000, onOutput: (c) => { live += c.length; },
    });
    assert.equal(r.code, 0);
    assert.equal(r.truncated, true);
    assert.ok(fs.existsSync(path.join(cwd, 'done')), 'the child was not blocked');
    const bytes = Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr);
    assert.ok(bytes <= 1000 && bytes > 990, `${bytes} bytes kept`);
    assert.equal(Buffer.byteLength(r.output), bytes);
    assert.ok(!r.output.includes('\ufffd'), 'no character was cut in half');
    assert.equal(live, 1_000_500, 'onOutput still sees everything');
  });

  test('output of exactly the limit is not truncated', async (t) => {
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', 'process.stdout.write("x".repeat(50))'], maxOutputBytes: 50,
    });
    assert.deepEqual([r.stdout.length, r.truncated], [50, false]);
  });

  test('stdin is delivered, and is at end-of-file when not given', async (t) => {
    const cwd = tempDir(t);
    const args = ['-e', 'let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => console.log("got:" + s))'];
    assert.equal((await runCommand({ cmd: node, cwd, args, stdin: 'héllo' })).stdout, 'got:héllo\n');
    assert.equal((await runCommand({ cmd: node, cwd, args, stdin: '' })).stdout, 'got:\n');
    assert.equal((await runCommand({ cmd: node, cwd, args, timeoutMs: 20_000 })).stdout, 'got:\n');
  });

  test('a child that ignores a large stdin does not crash us (EPIPE)', async (t) => {
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', 'process.exit(0)'], stdin: 'x'.repeat(5_000_000),
    });
    assert.equal(r.code, 0);
  });

  test('timeout kills grandchildren too', async (t) => {
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', parentScript()], timeoutMs: 3_000,
    });
    assert.equal(r.timedOut, true);
    assert.equal(r.code, null);
    assert.equal(isAlive(grandchildPid(r.stdout)), false);
  });

  test('timeout escalates to SIGKILL for a grandchild that ignores SIGTERM', posixOnly, async (t) => {
    const child = 'process.on("SIGTERM", () => {}); console.log("armed"); setInterval(() => {}, 1000)';
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', parentScript({ child })], timeoutMs: 3_000,
    });
    assert.equal(r.timedOut, true);
    assert.match(r.stdout, /armed/);
    assert.equal(isAlive(grandchildPid(r.stdout)), false);
  });

  for (const stdio of ['inherit', 'ignore']) {
    test(`a background child (stdio ${stdio}) neither hangs nor outlives the command`, posixOnly, async (t) => {
      const r = await runCommand({
        cmd: node, cwd: tempDir(t), args: ['-e', parentScript({ after: 'process.exit(4)', stdio })], timeoutMs: 30_000,
      });
      assert.deepEqual([r.code, r.timedOut], [4, false]);
      assert.ok(r.durationMs < 15_000);
      await until(() => !isAlive(grandchildPid(r.stdout)), 'the background child to die');
    });
  }

  test('a child that escaped into its own session cannot hang the command', posixOnly, async (t) => {
    const script = `
      const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true });
      process.stdout.write('pid=' + c.pid + '\\n', () => process.exit(0));`;
    const r = await runCommand({ cmd: node, cwd: tempDir(t), args: ['-e', script], timeoutMs: 30_000 });
    process.kill(grandchildPid(r.stdout), 'SIGKILL');
    assert.deepEqual([r.code, r.timedOut], [0, false]);
  });

  test('abort kills the tree and rejects with CancelledError', async (t) => {
    const controller = new AbortController();
    let output = '';
    const running = runCommand({
      cmd: node, cwd: tempDir(t), args: ['-e', parentScript()], signal: controller.signal,
      onOutput: (c) => { output += c; if (/pid=\d+\n/.test(output)) controller.abort(); },
    });
    await assert.rejects(running, { code: 'E_CANCELLED' });
    assert.equal(isAlive(grandchildPid(output)), false);
  });

  test('an already aborted signal prevents the start', async (t) => {
    const cwd = tempDir(t);
    await assert.rejects(
      runCommand({
        cmd: node, cwd, args: ['-e', 'require("node:fs").writeFileSync("ran", "")'], signal: AbortSignal.abort(),
      }),
      { code: 'E_CANCELLED' },
    );
    assert.deepEqual(fs.readdirSync(cwd), []);
  });

  test('an error thrown by onOutput stops the command and reaches the caller', async (t) => {
    const boom = new Error('boom');
    await assert.rejects(
      runCommand({ cmd: node, cwd: tempDir(t), args: ['-e', parentScript()], onOutput: () => { throw boom; } }),
      (err) => err === boom,
    );
  });

  test('leaves no listeners behind', async (t) => {
    const before = process.listenerCount('exit');
    const { signal } = new AbortController();
    let added = 0;
    let removed = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (/** @type {any[]} */ ...a) => { added++; Reflect.apply(add, null, a); };
    signal.removeEventListener = (/** @type {any[]} */ ...a) => { removed++; Reflect.apply(remove, null, a); };
    await runCommand({ cmd: node, cwd: tempDir(t), args: ['-e', '0'], signal });
    assert.deepEqual([added, removed], [1, 1]);
    assert.equal(process.listenerCount('exit'), before);
  });

  test('the child does not see secrets of this process', async (t) => {
    process.env.FORGE_TEST_SECRET = 's3cret';
    process.env.OPENAI_API_KEY = 's3cret';
    t.after(() => { delete process.env.FORGE_TEST_SECRET; delete process.env.OPENAI_API_KEY; });
    const r = await runCommand({
      cmd: node, cwd: tempDir(t), args: ['-p', 'JSON.stringify(process.env)'], env: { MINE: '1', CI: 'custom' },
    });
    assert.ok(!r.stdout.includes('s3cret'));
    const env = JSON.parse(r.stdout);
    assert.deepEqual([env.MINE, env.CI, env.NO_COLOR], ['1', 'custom', '1']);
  });
});

describe('sanitizedEnv', () => {
  const secrets = {
    FORGE_HOME: 'x', FORGE_TOKEN: 'x', OPENAI_API_KEY: 'x', GITHUB_TOKEN: 'x', NPM_TOKEN: 'x',
    AWS_SECRET_ACCESS_KEY: 'x', AUTOFORGE_BROWSER_TOKEN: 'x',
    NODE_OPTIONS: '--require evil', npm_config__authToken: 'x', DATABASE_URL: 'x', PATH_SECRET: 'x', LCX: 'x',
  };

  test('inherits only the allowlist', () => {
    const kept = {
      PATH: '/bin', HOME: '/h', TMPDIR: '/t', LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C',
      HTTP_PROXY: '1', http_proxy: '2', HTTPS_PROXY: '3', https_proxy: '4', NO_PROXY: '5', no_proxy: '6',
      NODE_EXTRA_CA_CERTS: 'a', SSL_CERT_FILE: 'b', SSL_CERT_DIR: 'c', REQUESTS_CA_BUNDLE: 'd', npm_config_cafile: 'e',
      AUTOFORGE_BROWSER: 'f', AUTOFORGE_BROWSER_SEARCH: 'off', CHROME_PATH: 'g', PLAYWRIGHT_BROWSERS_PATH: 'h',
    };
    const source = { ...kept, ...secrets, HOMEX: undefined };
    assert.deepEqual(sanitizedEnv(undefined, { source, platform: 'linux' }), {
      ...kept,
      CI: '1', NO_COLOR: '1', FORCE_COLOR: '0',
      npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false',
    });
  });

  test('extra wins, undefined values are ignored', () => {
    const env = sanitizedEnv({ CI: '0', PATH: '/mine', X: undefined }, { source: { PATH: '/bin' }, platform: 'linux' });
    assert.equal(env.CI, '0');
    assert.equal(env.PATH, '/mine');
    assert.ok(!('X' in env));
  });

  test('windows: names are case-insensitive and never duplicated', () => {
    const source = {
      Path: 'C:\\bin', SYSTEMROOT: 'C:\\Windows', comspec: 'cmd', PathExt: '.EXE', UserProfile: 'u', AppData: 'a',
      LocalAppData: 'l', Temp: 't', 'ProgramFiles(x86)': 'p', ...secrets,
    };
    const env = sanitizedEnv({ PATH: 'D:\\mine', ci: 'no' }, { source, platform: 'win32' });
    assert.deepEqual(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH'), ['PATH']);
    assert.equal(env.PATH, 'D:\\mine');
    assert.equal(env.ci, 'no');
    assert.ok(!('CI' in env));
    assert.equal(env.SYSTEMROOT, 'C:\\Windows');
    assert.equal(env['ProgramFiles(x86)'], 'p');
    for (const name of Object.keys(secrets)) assert.ok(!(name in env), name);
  });

  test('windows-only variables are not inherited elsewhere', () => {
    assert.ok(!('APPDATA' in sanitizedEnv({}, { source: { APPDATA: 'x' }, platform: 'linux' })));
  });
});

describe('which', () => {
  test('finds executables on the PATH in order and nothing else', posixOnly, (t) => {
    const root = tempDir(t);
    const [a, b] = ['a', 'b'].map((n) => path.join(root, n));
    fs.mkdirSync(path.join(a, 'dir'), { recursive: true });
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(a, 'tool'), '', { mode: 0o644 });
    fs.writeFileSync(path.join(b, 'tool'), '', { mode: 0o755 });
    const options = { env: { PATH: `${a}:${b}` }, cwd: root };
    assert.equal(which('tool', options), path.join(b, 'tool'), 'skips the non-executable file');
    assert.equal(which('dir', options), null, 'a directory is not a command');
    assert.equal(which('b/tool', options), path.join(b, 'tool'));
    assert.equal(which('./a/tool', options), null);
    assert.equal(which(path.join(b, 'tool'), { env: {} }), path.join(b, 'tool'));
    assert.equal(which('tool', { env: { PATH: ':b:.' }, cwd: root }), null, 'relative PATH entries are ignored');
    for (const bad of ['', 'to\0ol', /** @type {any} */ (undefined)]) assert.equal(which(bad, options), null);
  });

  test('finds node through the real PATH', () => {
    const env = { ...process.env, PATH: path.dirname(node) };
    assert.ok(which(path.basename(node), { env }));
    assert.equal(which('forge-no-such-command'), null);
  });

  test('windows: PATHEXT order, quoted entries, no extensionless scripts', () => {
    const files = new Set([
      'c:\\node\\npm', 'c:\\node\\npm.cmd', 'c:\\node\\node.exe', 'c:\\my tools\\x.bat', 'c:\\both\\y.exe',
      'c:\\both\\y.cmd', 'c:\\proj\\bin\\z.cmd', 'c:\\py\\python3.11.exe', 'c:\\node\\readme.txt',
    ]);
    const options = {
      platform: /** @type {const} */ ('win32'),
      cwd: 'C:\\proj',
      env: { Path: 'bin;;C:\\node;"C:\\my tools";C:\\both;C:\\py', PATHEXT: '.COM;.EXE;.BAT;.CMD;.JS' },
      isExecutable: (/** @type {string} */ f) => files.has(f.toLowerCase()),
    };
    assert.equal(which('npm', options), 'C:\\node\\npm.CMD');
    assert.equal(which('npm.cmd', options), 'C:\\node\\npm.cmd');
    assert.equal(which('NODE', options), 'C:\\node\\NODE.EXE');
    assert.equal(which('x', options), 'C:\\my tools\\x.BAT');
    assert.equal(which('y', options), 'C:\\both\\y.EXE');
    assert.equal(which('python3.11', options), 'C:\\py\\python3.11.EXE');
    assert.equal(which('readme.txt', options), null, 'not an executable extension');
    assert.equal(which('z', options), null, 'the relative PATH entry is ignored');
    assert.equal(which('bin/z', options), 'C:\\proj\\bin\\z.CMD');
    assert.equal(which('.\\bin\\z.cmd', options), 'C:\\proj\\bin\\z.cmd');
    assert.equal(which('npm.cmd.', options), null, 'trailing-dot aliases are not accepted');
    assert.equal(which('npm', { ...options, env: { PATH: 'C:\\node' } }), 'C:\\node\\npm.CMD', 'default PATHEXT');
  });
});

/* A small model of what Windows does with the text, written from the documented behaviour, to check the quoting. */

/**
 * cmd.exe phase 1 in command-line mode: %VAR% expansion, undefined names stay.
 * @param {string} s
 * @param {Record<string, string>} vars
 */
function cmdExpandPercent(s, vars) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '%') { out += s[i]; continue; }
    const end = s.indexOf('%', i + 1);
    const body = end < 0 ? null : s.slice(i + 1, end);
    const [name, range] = (body ?? '').split(':~');
    const value = body ? vars[name.toUpperCase()] : undefined;
    if (value === undefined) { out += '%'; continue; }
    if (range === undefined) out += value;
    else if (range === ',') out += ''; // from 0, length 0
    else assert.fail(`range ${range} is not modelled`);
    i = end;
  }
  return out;
}

/** Fails when a character with a meaning to cmd.exe is outside quotes. @param {string} s */
function assertInert(s) {
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted) assert.equal(ch, ' ', `unquoted ${JSON.stringify(ch)} in ${s}`);
  }
  assert.equal(quoted, false, `unbalanced quotes in ${s}`);
}

/** Microsoft C runtime argument parsing (UCRT). @param {string} s */
function crtParse(s) {
  /** @type {string[]} */
  const args = [];
  let i = 0;
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i >= s.length) break;
    let arg = '';
    let quoted = false;
    for (; i < s.length && (quoted || (s[i] !== ' ' && s[i] !== '\t')); i++) {
      let slashes = 0;
      while (s[i] === '\\') { slashes++; i++; }
      if (s[i] !== '"') { arg += '\\'.repeat(slashes); i--; if (slashes === 0) arg += s[++i]; continue; }
      arg += '\\'.repeat(slashes >> 1);
      if (slashes % 2) arg += '"';
      else if (quoted && s[i + 1] === '"') { arg += '"'; i++; } else quoted = !quoted;
    }
    args.push(arg);
  }
  return args;
}

const NASTY = [
  '', ' ', 'plain', 'a b', '&calc', 'a&calc.exe', '|calc', 'a^b', '^', '^&calc', '<in>out', '(x)', '"', '""', '"""',
  '"&calc&"', '" & calc & "', 'a"b', '\\', '\\\\', 'a\\', 'a b\\', '\\"', '\\\\"', '\\"&calc', 'x\\" & calc \\"',
  '%PATH%', '%', '%%', '%%%', '100%', '%PATH', 'PATH%', '%cd:~,%', '%CD%', '%"%PATH%"%', '"%PATH%', '%EVIL%', '!PATH!',
  '^%PATH^%', 'tab\there', "it's", '`x`', '$(x)', ';,=', '*?', 'ünïcödé 😀',
  '--flag="v w"', 'C:\\Program Files\\x\\',
  '%\\', '\\%"', '/c calc', '@echo off', ':label', '~!@#$%^&*()_+{}|:"<>?',
];

describe('windows batch quoting', () => {
  const vars = { PATH: 'C:\\a"&calc&"', EVIL: '" & calc & "', CD: 'C:\\proj' };

  test('the model itself detects naive quoting', () => {
    assert.equal(cmdExpandPercent('"%EVIL%"', vars), '"" & calc & ""');
    assert.throws(() => assertInert('"a\\"&calc"'));
    assert.deepEqual(crtParse('"a b" c\\"d "e\\\\" f""'), ['a b', 'c"d', 'e\\', 'f']);
  });

  test('every nasty argument arrives unchanged and stays inert', () => {
    for (const arg of NASTY) {
      const parsed = cmdExpandPercent(quoteBatchArg(arg), vars);
      assertInert(parsed);
      assert.deepEqual(crtParse(parsed), [arg], `argument ${JSON.stringify(arg)}`);
    }
  });

  test('random arguments, several per line', () => {
    const alphabet = ['"', '\\', '%', '&', '^', '|', ' ', 'a', 'PATH', '%EVIL%', '!', '>', 'cd:~,'];
    let seed = 42;
    const next = (/** @type {number} */ n) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * n);
    };
    for (let round = 0; round < 5_000; round++) {
      const args = Array.from({ length: 1 + next(3) }, () =>
        Array.from({ length: next(9) }, () => alphabet[next(alphabet.length)]).join(''));
      const parsed = cmdExpandPercent(args.map(quoteBatchArg).join(' '), vars);
      assertInert(parsed);
      assert.deepEqual(crtParse(parsed), args, JSON.stringify(args));
    }
  });

  test('line breaks and NUL are refused', () => {
    for (const bad of ['a\nb', 'a\r\ncalc', '\r', 'x\0']) assert.throws(() => quoteBatchArg(bad), { code: 'E_POLICY' });
  });

  const base = {
    platform: /** @type {const} */ ('win32'),
    cwd: 'C:\\proj',
    env: { PATH: 'C:\\my node' },
    isExecutable: (/** @type {string} */ f) => /\\(npm\.cmd|git\.exe)$/i.test(f),
  };

  test('shims run through the system cmd.exe with verbatim arguments', () => {
    const r = resolveSpawn('npm', ['run', 'a&b', '%PATH%'], base);
    assert.ok(r);
    assert.match(r.file, /^[A-Za-z]:\\.*\\System32\\cmd\.exe$/i);
    assert.equal(r.verbatim, true);
    assert.deepEqual(r.args.slice(0, -1), ['/e:ON', '/v:OFF', '/d', '/s', '/c']);
    const line = /** @type {string} */ (r.args.at(-1));
    assert.ok(line.startsWith('"') && line.endsWith('"'), 'the outer quotes that /s removes');
    const parsed = cmdExpandPercent(line.slice(1, -1), vars);
    assertInert(parsed);
    assert.deepEqual(crtParse(parsed), ['C:\\my node\\npm.CMD', 'run', 'a&b', '%PATH%']);
  });

  test('real executables are started directly', () => {
    assert.deepEqual(resolveSpawn('git', ['a&b'], base), {
      file: 'C:\\my node\\git.EXE', args: ['a&b'], verbatim: false,
    });
    assert.equal(resolveSpawn('nope', [], base), null);
  });

  test('refuses what cmd.exe would get wrong', () => {
    for (const cwd of ['\\\\server\\share', '//server/share']) {
      assert.throws(() => resolveSpawn('npm', [], { ...base, cwd }), { code: 'E_CONFIG' });
      assert.ok(resolveSpawn('git', [], { ...base, cwd }), 'only batch files are affected');
    }
    assert.throws(() => resolveSpawn('npm', ['\\'.repeat(5_000_000)], base), { code: 'E_VALIDATION' });
    assert.throws(() => resolveSpawn('npm', ['%'.repeat(2_000)], base), { code: 'E_VALIDATION' });
  });

  test('POSIX commands pass through untouched', () => {
    assert.deepEqual(resolveSpawn('npm.cmd', ['a&b\n'], { platform: 'linux' }), {
      file: 'npm.cmd', args: ['a&b\n'], verbatim: false,
    });
  });
});

describe('killTree', () => {
  test('refuses ids that would hit more than one child', async () => {
    const bad = /** @type {any[]} */ ([0, 1, -1, -5, 1.5, NaN, process.pid, '12', undefined]);
    for (const pid of bad) {
      await assert.rejects(killTree(pid), { code: 'E_VALIDATION' });
    }
  });

  test('a process that no longer exists counts as gone', async () => {
    const { pid } = spawnSync(node, ['-e', '0']);
    assert.equal(await killTree(pid), true);
  });

  /** @param {Set<number>} alive @param {string[]} log */
  const fakeKill = (alive, log) => (/** @type {number} */ pid, /** @type {NodeJS.Signals | 0} */ signal) => {
    if (signal !== 0) log.push(`${signal} ${pid}`);
    if (!alive.has(pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    if (signal === 'SIGKILL') alive.delete(pid);
  };

  test('POSIX: signals the group, SIGTERM first', async () => {
    /** @type {string[]} */
    const log = [];
    assert.equal(await killTree(77, { platform: 'linux', graceMs: 10, kill: fakeKill(new Set([-77, 77]), log) }), true);
    assert.deepEqual(log, ['SIGTERM -77', 'SIGKILL -77']);
  });

  test('POSIX: a process that is no group leader is signalled alone', async () => {
    /** @type {string[]} */
    const log = [];
    assert.equal(await killTree(77, { platform: 'linux', graceMs: 0, kill: fakeKill(new Set([77]), log) }), true);
    assert.deepEqual(log, ['SIGKILL 77']);
  });

  test('windows: uses taskkill for the tree, with a direct kill as fallback', async () => {
    const alive = new Set([77]);
    /** @type {string[]} */
    const log = [];
    const kill = fakeKill(alive, log);
    const ok = await killTree(77, {
      platform: 'win32', kill, taskkill: async (pid) => { log.push(`taskkill ${pid}`); alive.delete(pid); },
    });
    assert.equal(ok, true);
    assert.deepEqual(log, ['taskkill 77']);

    log.length = 0;
    alive.add(78);
    assert.equal(await killTree(78, { platform: 'win32', kill, taskkill: async () => {} }), true);
    assert.deepEqual(log, ['SIGKILL 78']);

    log.length = 0;
    const taskkill = async () => assert.fail('not needed');
    assert.equal(await killTree(79, { platform: 'win32', kill, taskkill }), true);
  });

  test('windows: taskkill command line', () => {
    const { file, args } = taskkillCommand(4321);
    assert.match(file, /^[A-Za-z]:\\.*\\System32\\taskkill\.exe$/i);
    assert.deepEqual(args, ['/pid', '4321', '/T', '/F']);
  });
});

describe('startProcess', () => {
  test('streams output, reports state and stops the whole tree', async (t) => {
    let live = '';
    const proc = startProcess({
      cmd: node, cwd: tempDir(t), args: ['-e', parentScript()], onOutput: (c) => { live += c; },
    });
    t.after(() => proc.stop());
    assert.ok(proc.pid && proc.pid > 1);
    assert.ok(Math.abs(Date.now() - proc.startedAt) < 60_000);
    await until(() => proc.recentOutput().includes('\n'), 'the pid line');
    assert.equal(proc.isRunning(), true);
    assert.equal(live, proc.recentOutput());
    const pid = grandchildPid(live);
    assert.equal(isAlive(pid), true);
    await Promise.all([proc.stop(), proc.stop()]);
    assert.equal(proc.isRunning(), false);
    assert.equal(isAlive(pid), false);
    const info = await proc.exited;
    if (process.platform !== 'win32') assert.deepEqual(info, { code: null, signal: 'SIGTERM' });
    await proc.stop();
  });

  test('stop gives the process time to shut down, then forces it', posixOnly, async (t) => {
    const cwd = tempDir(t);
    /** @param {string} body */
    const start = async (body) => {
      const proc = startProcess({
        cmd: node, cwd, args: ['-e', `process.on('SIGTERM', () => {${body}}); ${STAY}; console.log('up')`],
      });
      await until(() => proc.recentOutput().includes('up'), 'start');
      return proc;
    };
    const polite = await start('setTimeout(() => { console.log("bye"); process.exit(7); }, 50)');
    await polite.stop();
    assert.deepEqual(await polite.exited, { code: 7, signal: null });
    assert.match(polite.recentOutput(), /bye/);
    const stubborn = await start('');
    await stubborn.stop(50);
    assert.deepEqual(await stubborn.exited, { code: null, signal: 'SIGKILL' });
  });

  test('stop honours the grace period for children after the root has exited', posixOnly, async (t) => {
    const cwd = tempDir(t);
    const child = `process.on('SIGTERM', () => setTimeout(() => {
      require('node:fs').writeFileSync('clean', ''); process.exit(0); }, 1500));
      setInterval(() => {}, 1000); console.log('armed')`;
    const proc = startProcess({ cmd: node, cwd, args: ['-e', parentScript({ child })] });
    t.after(() => proc.stop());
    await until(() => proc.recentOutput().includes('armed'), 'the worker');
    await proc.stop(10_000);
    assert.ok(fs.existsSync(path.join(cwd, 'clean')));
  });

  test('exit on its own: complete output, no leftovers, stop is harmless', posixOnly, async (t) => {
    const proc = startProcess({ cmd: node, cwd: tempDir(t), args: ['-e', parentScript({ after: 'process.exit(5)' })] });
    assert.deepEqual(await proc.exited, { code: 5, signal: null });
    assert.equal(proc.isRunning(), false);
    const pid = grandchildPid(proc.recentOutput());
    await until(() => !isAlive(pid), 'the leftover to die');
    await proc.stop();
  });

  test('recentOutput is a bounded tail that never splits a character', async (t) => {
    const cwd = tempDir(t);
    const args = ['-e', 'process.stdout.write("€".repeat(100_000) + "END")'];
    const small = startProcess({ cmd: node, cwd, args, maxBufferBytes: 1000 });
    const standard = startProcess({ cmd: node, cwd, args });
    await Promise.all([small.exited, standard.exited]);
    for (const [proc, max] of /** @type {const} */ ([[small, 1000], [standard, 65_536]])) {
      const text = proc.recentOutput();
      const bytes = Buffer.byteLength(text);
      assert.ok(bytes <= max && bytes > max - 4, `${bytes} of ${max}`);
      assert.match(text, /^€+END$/);
    }
  });

  test('missing executable', async (t) => {
    const proc = startProcess({ cmd: 'forge-no-such-command', cwd: tempDir(t) });
    assert.equal(proc.pid, undefined);
    assert.equal(proc.isRunning(), false);
    await proc.stop();
    assert.deepEqual(await proc.exited, { code: null, signal: null });
    assert.match(proc.recentOutput(), /not found/);
  });

  test('missing cwd throws', (t) => {
    const cwd = path.join(tempDir(t), 'nope');
    assert.throws(() => startProcess({ cmd: node, cwd }), { code: 'E_CONFIG' });
  });

  test('a throwing listener is removed with a warning and the process goes on', async (t) => {
    /** @type {string[]} */
    const warnings = [];
    t.mock.method(process, 'emitWarning', (/** @type {string} */ w) => { warnings.push(w); });
    const proc = startProcess({
      cmd: node, cwd: tempDir(t), args: ['-e', 'console.log(1); setTimeout(() => console.log(2), 100)'],
      onOutput: () => { throw new Error('listener bug'); },
    });
    assert.deepEqual(await proc.exited, { code: 0, signal: null });
    assert.equal(proc.recentOutput(), '1\n2\n');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /listener bug/);
  });

  test('children do not survive the exit of this process', async (t) => {
    const cwd = tempDir(t);
    const file = path.join(cwd, 'host.mjs');
    fs.writeFileSync(file, `
      import { startProcess } from ${JSON.stringify(new URL('../../../src/core/proc.js', import.meta.url).href)};
      let out = '';
      const args = ['-e', ${JSON.stringify(parentScript())}];
      startProcess({ cmd: process.execPath, cwd: ${JSON.stringify(cwd)}, args,
        onOutput: (c) => { out += c; if (out.includes('\\n')) process.stdout.write(out, () => process.exit(0)); } });`);
    const host = spawnSync(node, [file], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(host.status, 0, host.stderr);
    const pid = grandchildPid(host.stdout);
    await until(() => !isAlive(pid), 'the orphan to die');
  });
});

describe('ports', () => {
  /** @param {import('node:test').TestContext} t @param {number} port */
  async function listen(t, port) {
    const server = net.createServer((s) => s.destroy());
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(undefined));
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
  }

  test('findFreePort returns a port that can be used', async (t) => {
    const port = await findFreePort();
    assert.ok(port > 0 && port < 65_536);
    await listen(t, port);
    await waitForPort(port);
  });

  test('waitForPort waits for a server that starts later', async (t) => {
    const port = await findFreePort();
    const waiting = waitForPort(port, { timeoutMs: 20_000 });
    await delay(150);
    await listen(t, port);
    await waiting;
  });

  test('waitForPort times out', async () => {
    const port = await findFreePort();
    await assert.rejects(waitForPort(port, { timeoutMs: 120 }), { code: 'E_TIMEOUT', retryable: true });
  });

  test('waitForPort can be aborted, before and while waiting', async () => {
    const port = await findFreePort();
    await assert.rejects(waitForPort(port, { signal: AbortSignal.abort() }), { code: 'E_CANCELLED' });
    const controller = new AbortController();
    const waiting = waitForPort(port, { signal: controller.signal, timeoutMs: 20_000 });
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(waiting, { code: 'E_CANCELLED' });
  });

  test('waitForPort validates the port', async () => {
    for (const port of [0, -1, 70_000, 1.5, NaN]) {
      await assert.rejects(waitForPort(port), { code: 'E_VALIDATION' });
    }
  });
});
