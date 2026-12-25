---
id: checked-code-must-not-decide-its-result
title: Code under test must not be able to write, shorten or end its own check
applies: [testing, verification, cli]
kinds: [any]
severity: high
source: review 2026-12-25, forge-correctness 2 and held notes; verification forge-builder 9
---
## Mistake
A build tool read test totals from normal output, where the tested program prints too: "skipped 0" hid a skipped test and "fail 3 items" failed a good run. Worse, a generated command-line tool called `process.exit(0)` after the first test. The remaining tests, one of them failing, never ran, and the summary said 1 of 1 passed.

## Rule
- Send the test report to a file outside the project and parse only that file, never the mixed console output.
- Require proof that every test file finished by itself. A process that ended early counts as failed, whatever its exit code.
- In generated programs, call `process.exit` only in the entry file. Other modules return a value or throw.
- Set `process.exitCode` instead of exiting, so pending output and tests can finish.
- State the limit: a guard inside the test process stops accidents, not code that attacks it on purpose. That needs isolation.

## Counter-case
Honest tests start servers, timers, workers and child processes, or replace `process.exit` with a mock. All of these must still pass. A command-line tool must still return a non-zero code to its caller on errors.

## Check
- Given three tests where the code exits with 0 during the first, when the check runs, then it fails.
- Given a program that prints "skipped 0" and "fail 3 items", when all its tests pass, then the check passes.
- Given a test that mocks `process.exit`, when it passes, then the check passes.
- Given a command-line tool with invalid input, when it runs, then it prints the error and returns a non-zero code.
