---
id: safe-point-before-every-change
title: Store the undo point in its own step before changing files that work
applies: [files, verification]
kinds: [any]
severity: high
source: review 2026-12-25, forge-correctness 3, 8; fix notes forge-builder
---
## Mistake
A build tool saved a checkpoint inside the same step that rewrote files. After a pause the step began again, saved the half-written broken file as the "good" state and later restored that. Undo also relied on git alone: without git, or with a company hook that blocked commits, a rejected change stayed in place while the log said it had been undone.

## Rule
- Record the safe point as a separate, durable step before the first write, and store its reference with the run.
- When an interrupted change step starts again, return to that stored point first.
- Keep the previous contents of the files yourself. Use git as an addition, with hooks and signing switched off.
- Check the result of every restore. If it fails, say so and do not call the project verified.
- Write a new file under a temporary name and rename it once it has passed its checks.

## Counter-case
Undo exactly once: a restore repeated on each restart threw away later good repairs. A newly written test that reveals a real defect lowers the score but is progress, so do not roll it back. Never delete files the owner added.

## Check
- Given a working project and a pause after a broken first attempt, when the fix is rejected, then the project works as before.
- Given a computer without git, when a change is rejected, then the old contents are back.
- Given a completed undo and a later good repair, when the run restarts, then the repair is still there.
