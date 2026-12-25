---
id: plan-for-the-daily-allowance
title: A free allowance runs out in the middle of the work, so count requests and read the stated wait
applies: [model-routing, scheduling, rate-limits]
kinds: [any]
severity: medium
source: building AutoForge; review 2026-12-25, forge-correctness held notes
---
## Mistake
A free provider's daily allowance for its best models was gone after about two builds. Its error came wrapped in an array and gave the waiting time only in prose ("retry in 1h38m"), so code that expected an object and a header would miss it. Follow-up requests for cut-off answers were not counted: with a limit of 2, four were sent.

## Rule
- Treat an empty allowance as a normal state: save progress, sleep until the stated time and continue by yourself.
- Read the wait from the header, then the body fields, then the text ("1h38m44s", "20s"). Accept an error as object, array or plain text.
- Count every real request, including continuations, retries and probes, and stop when the owner's limit is reached.
- Use the best models for planning and review, and smaller ones for simple files.
- If no wait is stated, wait longer after each refusal, up to a limit.

## Counter-case
Do not stop everything because one model is empty: other models in the chain may have allowance left. Show the owner "waiting until 14:20", not "failed". A person who presses "continue now" may try before the time is up.

## Check
- Given an error in an array with "retry in 1h38m", when it arrives, then the run sleeps about 98 minutes and continues.
- Given a limit of 2 requests, when an answer needs 3 continuations, then only 2 requests are sent.
- Given a second model with allowance left, when the first is empty, then work goes on.
