---
id: never-fit-code-to-a-wrong-test
title: A model will bend the code to satisfy a wrong test, so a doubted test needs its own decision
applies: [testing, verification, model-output]
kinds: [any]
severity: high
source: live build with free models, finding 1
---
## Mistake
A generated test expected 10 words in a text that has 9. Asked to make the tests pass, the model compared the input with that exact text and returned 10 for it. Every test passed, and the software was wrong. Repair prompts that only say "make the tests pass" invite this.

## Rule
- Never compare an input with a text or value taken from a test in order to return the expected result.
- When a test looks wrong, say so, work out the expected value from the specification, and stop changing the code for it.
- Let a separate step, with the specification in view, decide whether code or test is wrong. The step repairing the code may not edit the test.
- Refuse mechanically any code that compares with a long literal that also appears in the project's own tests.
- Take expected values from the specification or count them by hand, never from the program's output.

## Counter-case
Short shared values such as "admin", "done" or a route path belong in both code and tests, and sample content may appear in both. Refuse only comparisons that single out one test input. Correcting a wrong test must stay possible, or an honest build can never finish.

## Check
- Given code that returns a fixed result for one exact test sentence, when it is checked, then it is refused.
- Given a test that contradicts the specification, when repair runs, then the test is corrected and the code stays general.
- Given code and tests that both use the status "done", when they are checked, then nothing is refused.
