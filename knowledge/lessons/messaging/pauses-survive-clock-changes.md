---
id: pauses-survive-clock-changes
title: A stored pause must end even when the clock of the computer is changed
applies: [rate-limits, scheduling, notifications]
kinds: [any]
severity: low
source: verification 2026-12-25, site-messaging 14
---
## Mistake
A website stored the end of a pause in alerts and limited it to "now plus 24 hours" each time it was read. The clock ran three days ahead when a pause began and was then corrected. The limit moved along with the clock, so the 30-minute pause lasted three days and the owner heard nothing about new chats.

## Rule
- Store the start of a pause or lock together with its length. Treat it as over when the start lies more than a minute in the future.
- Treat an end that is over a minute further away than the longest possible pause as over. Do not shorten it on every read without saving the result.
- Apply the same check to every stored time that blocks something: pauses, retry times, limits, locks.
- Within one running process, measure durations with a clock that cannot be set back.
- Pass the clock into the code as a parameter, so that tests can move it in both directions.

## Counter-case
Do not forget all limits as soon as the clock moves a little: corrections of a few seconds and the change to summer time are normal and must neither end a pause early nor send held-back messages twice. Only impossible values should be discarded.

## Check
- Given a 30-minute pause that began while the clock was 3 days ahead, when the clock is corrected, then alerts return within 30 minutes.
- Given a running pause, when the clock is corrected by 2 seconds, then the pause goes on.
- Given a message waiting for a retry, when the clock is set back a day, then it is sent after its normal delay.
