---
id: exit-code-zero-proves-nothing
title: An exit code of 0 does not show that any test ran, so count the tests
applies: [testing, verification]
kinds: [any]
severity: high
source: review 2026-12-25, forge-correctness 7; verification forge-builder 5; building AutoForge
---
## Mistake
A build tool accepted a test command when it exited with 0. A file pattern that matched nothing, a file with only skipped tests, and a test runner started from inside another test run (it skips every file) all exit with 0. The first fix counted tests only for `node --test`; the same tests started through `npm test` still passed without running.

## Rule
- Read totals from the runner's structured report. Pass only when tests > 0, passed > 0, and failed, cancelled, skipped and todo are all 0.
- Resolve wrappers such as `npm test` or `node --run test` to the real test command and count its tests too.
- Remove the outer runner's variables (for Node: `NODE_TEST_CONTEXT`) from the environment before starting a nested test run.
- If a check cannot be counted, report it as "ran, not counted". It never makes a project verified on its own.

## Counter-case
Checks that are not tests, such as a linter or a syntax check, have nothing to count; there the exit code is the right signal. Do not fail an honest project because it starts its tests through a package script or picks another reporter: resolve the command instead of refusing it.

## Check
- Given a test pattern that matches no file, when the check runs, then it fails with "no tests ran".
- Given a file with one skipped test, when it is started through `npm test`, then the check fails.
- Given the tool runs inside another test run, when it checks a project with a failing test, then the failure is reported.
- Given three passing tests started through `npm test`, when the check runs, then it passes and reports 3.
