---
id: text-heuristics-are-hints
title: Crude text rules may ask for another try but must not give the final verdict
applies: [verification, testing, model-output]
kinds: [any]
severity: high
source: verification 2026-12-25, forge-builder 2
---
## Mistake
Text rules that had been reasons to ask a model again were turned into a final check. A to-do list whose test sent `{ todo: 'Buy milk' }` was judged to contain skipped tests, `/x/.test(y)` counted as a test case, and a working page of 436 lines was "too long". Fully working projects ended unverified, and the model spent its repair rounds on faults that did not exist.

## Rule
- Sort every check into hint (try again, note in the report) or verdict (blocks). A pattern match on text starts as a hint.
- Base verdicts on facts: the program parsed, the tests ran and were counted, the server answered.
- If text must be examined, use a parser or remove comments and strings first, and match the exact construct, not a word.
- Before a check may block, run it on several honest, working projects from different fields and require zero alarms.
- Keep style limits such as file length as advice.

## Counter-case
This lesson is the counter-case of stricter checking. Do not drop the hints either: a retry triggered by "looks like a placeholder" often gives a better file. A pattern may block when it identifies itself beyond doubt, such as a private key header.

## Check
- Given a to-do app whose tests send a field named `todo`, when all tests pass, then the project is verified.
- Given a working file of 436 lines, when it is checked, then the length is at most a note.
- Given a test that the runner reports as skipped, when the project is checked, then it is not verified.
