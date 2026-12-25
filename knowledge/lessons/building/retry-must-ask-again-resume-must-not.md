---
id: retry-must-ask-again-resume-must-not
title: A retry needs new answers and a resumed run needs its old ones, rejected ones included
applies: [model-routing, scheduling]
kinds: [any]
severity: high
source: review 2026-12-25, forge-correctness 4 and held notes; verification forge-builder 1
---
## Mistake
Model answers were cached before they were checked, under a key without run or model. Retry, a new build and even a better model got the same bad answer back. The fix deleted rejected answers at once. Then a run paused by an empty quota asked for all of them again after each pause; a step of 7 requests with 6 allowed per window never finished.

## Rule
- Put the run id and a retry counter into the cache key of generated answers. Count up only when a person or rule retries the run.
- Keep rejected answers, marked as rejected, for as long as the run lives, so a resumed step replays them without new requests.
- Store progress after every paid request, not only at the end of a step with many requests.
- On retry, start failed or cancelled sub-tasks again and keep the finished ones.
- Stop with a clear message when several resumes in a row bring no progress.

## Counter-case
Clearing the cache "to be safe" hurts people on small free quotas most: their build burns every window on work already done. A resume after a pause or restart must cost nothing that was already paid for.

## Check
- Given a run that failed on a bad answer, when it is retried, then the model is asked again.
- Given a step of 7 requests and 6 per window, when the run resumes after the pause, then it finishes with 7 requests in total.
- Given a failed sub-task, when the parent run is retried, then the sub-task runs again and finished steps do not.
