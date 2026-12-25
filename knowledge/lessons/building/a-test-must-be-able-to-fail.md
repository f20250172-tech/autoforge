---
id: a-test-must-be-able-to-fail
title: A passing test counts only if it would fail when the feature is broken
applies: [testing, verification, model-output]
kinds: [any]
severity: high
source: review 2026-12-25, forge-correctness 1; verification forge-builder 2, 3
---
## Mistake
Models wrote tests with an empty body, with the only assertion in a comment, or with the assertion's error swallowed by `.catch(() => {})`. An API that always answered 500 was reported as verified. A gate that counted the word "assert" in the file was fooled by the comment, and it also rejected honest tests that asserted through helper functions.

## Rule
- Give every test at least one assertion on a result the user would notice: status and body, stored data, printed output.
- Await or return every promise in a test, and never catch an assertion error.
- Observe assertions while the test runs. If you must count them in the text, remove comments and strings first.
- For each important feature, break the code once on purpose and confirm that a test fails.

## Counter-case
Honest tests assert in shared helpers, import `equal` by name, or check that an error is thrown with `assert.rejects`. A checker must accept these. Catching an error is fine when the test then asserts something about it.

## Check
- Given an endpoint that answers 500, when the tests run, then at least one test fails.
- Given a test whose only assertion is commented out, when the project is checked, then that test is reported as checking nothing.
- Given a test that swallows its assertion error, when the project is checked, then it is not accepted.
- Given a test that asserts only through a helper function, when it passes, then it is accepted.
