---
id: rollback-returns-to-what-was-active
title: A rollback goes back to what was in use, not to the next lower version number
applies: [capabilities, deployment]
kinds: [any]
severity: low
source: verification forge-security 5
---
## Mistake
A tool's rollback picked the highest version below the current one. The owner used version 1.1.0, replaced it with another project's 1.0.0 and rolled back. The tool activated its own outdated 1.0.0 instead of the 1.1.0 that had been in use, although the help promised "brings the replaced one back".

## Rule
- Record at each change which version was active before, and let rollback follow that record instead of comparing numbers.
- Keep the replaced files, their origin and their settings until the change has proven itself; say how many copies are kept.
- After a rollback, name the version and origin that are now active.
- Restore dependent parts such as triggers and permissions together with the files.

## Counter-case
For ordinary updates from one origin, stepping back version by version is what people expect, so repeated rollbacks must go on working. A rollback must not re-open something the newer version closed: a webhook that has no secret in the old version stays off.

## Check
- Given 1.1.0 in use and 1.0.0 still stored, when another origin's 1.0.0 replaces it and is rolled back, then 1.1.0 is active.
- Given updates 1.0.0, 1.1.0 and 1.2.0 from one origin, when rolled back twice, then 1.0.0 is active.
- Given a rollback, when it ends, then the message names the version and origin now in use.
