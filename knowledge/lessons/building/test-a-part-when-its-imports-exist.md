---
id: test-a-part-when-its-imports-exist
title: Test a part once the files it needs exist, and do not blame it for missing ones
applies: [testing, verification]
kinds: [any]
severity: low
source: building AutoForge
---
## Mistake
A tool generated software file by file and ran each module's tests right after writing it. Some of those tests also needed files that were planned but not written yet. Such a test fails although the new module is correct, and a repair step would then change good code or invent a replacement for the missing file.

## Rule
- For every file, the plan names the files that it and its test import. Generate in that order.
- Before running a unit's tests, check that every imported project file exists. If a planned one is missing, postpone the test.
- Record postponed tests and run all of them once the last file is written.
- Tell "a planned file does not exist yet" from "the test failed", and start a repair only for the second.
- Prefer unit tests that need only their own module and pass other parts in as parameters.

## Counter-case
Postponing must not become a way to skip tests: at the end the full run decides, and a test still postponed then is a failure. An import of a file that nobody planned is a real defect and should be repaired at once.

## Check
- Given a test that imports a planned file not written yet, when its module is finished, then the test is postponed and no repair starts.
- Given all files are written, when the final check runs, then every postponed test has run.
- Given an import of a file that is not in the plan, when the module is checked, then a repair starts.
