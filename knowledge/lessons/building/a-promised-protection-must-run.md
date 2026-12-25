---
id: a-promised-protection-must-run
title: A protection exists only if the running program calls it, not because a document or a module promises it
applies: [verification, testing, secrets]
kinds: [any]
severity: high
source: review 2026-12-25, forge-security 2, 5
---
## Mistake
A build tool's documents promised a scan for hard-coded keys. A scanner existed, but no code ever called it. The same tool promised downloads without databases and .env files; a default list would have left them out, but the caller passed an empty list and so switched it off. Both gaps looked closed to everybody who read the documents or the module.

## Rule
- For every protection that a document, page or comment promises, write one test that goes through the real entry point and fails when the protection is not called.
- Test with the settings the real caller uses, not with the defaults of the module.
- Make protection the default, and let a caller switch it off only by a clearly named option.
- If a protection is planned but not built, say so in the document.

## Counter-case
An owner who relies on a promise is hurt most, but demanding proof for every sentence would stall honest projects. Test promises about secrets, money, access and deletion; plain descriptions need no test. A deliberate opt-out, such as a full backup with the database, must stay possible.

## Check
- Given a promised secret scan, when a build with a key in its source runs from start to end, then the scan reports it.
- Given that the call to the protection is removed on purpose, when the tests run, then at least one fails.
- Given an owner who asks for the full backup by its own action, when it runs, then the database is included.
