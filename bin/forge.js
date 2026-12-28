#!/usr/bin/env node
// @ts-check
// Only syntax and modules that old Node versions know, and nothing else imported before the check: people with an
// old version must see the message below, not a SyntaxError.
import path from 'node:path';

const [major, minor] = process.versions.node.split('.').map(Number);

if (major < 22 || major === 23 || (major === 22 && minor < 16)) {
  console.error('AutoForge needs Node.js 22.16 or newer. This computer has version ' + process.versions.node + '.');
  console.error('Download the current version from https://nodejs.org, install it and try again.');
  process.exitCode = 1;
} else {
  start();
}

/** How this program was called, so that the commands shown in hints can be copied. */
function programName() {
  const script = process.argv[1] || '';
  if (path.basename(script) !== 'forge.js' || /[\\/]node_modules[\\/]/.test(script)) return 'forge';
  const relative = path.relative(process.cwd(), script);
  const shown = relative.startsWith('..') ? script : relative;
  return 'node ' + (/\s/.test(shown) ? '"' + shown + '"' : shown);
}

async function start() {
  // `forge logs … | head` closes the pipe early; that is not an error.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (/** @type {NodeJS.ErrnoException} */ err) => {
      if (err.code === 'EPIPE') process.exit(0);
      throw err;
    });
  }
  const { main } = await import('../src/cli/main.js');
  process.exitCode = await main(process.argv.slice(2), {
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    env: process.env,
    cwd: process.cwd(),
    program: programName(),
  });
  // Normally the process ends by itself now. Something that hangs must not keep it alive; output still in transit may.
  setInterval(() => {
    if (process.stdout.writableLength === 0 && process.stderr.writableLength === 0) process.exit();
  }, 2_000).unref();
}
