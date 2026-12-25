#!/usr/bin/env node

import { main } from "../src/main.js";

main(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
  cwd: process.cwd(),
  env: process.env,
}).then((exitCode) => {
  process.exitCode = exitCode;
});
