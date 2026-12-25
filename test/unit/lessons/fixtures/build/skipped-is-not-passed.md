---
id: skipped-is-not-passed
title: A check that did not run is skipped, not passed
applies: [verification, testing]
kinds: [any]
severity: high
source: builder review
---
## Mistake
A build tool reported success although its test command never started.

## Rule
- Report a check that did not run as skipped, and never count it as passed.

## Counter-case
A project without tests must still be able to finish; its report says that nothing was tested.

## Check
- Given a missing test runner, when the build ends, then the report says skipped.
