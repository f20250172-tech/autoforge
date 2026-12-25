---
id: hours-gate-every-step
title: Working hours must stop running work too, not only the start of new work
applies: [workflows, scheduling]
kinds: [web, workflow]
severity: medium
source: review 2026-12-25, forge-correctness 10
---
## Mistake
An owner allowed automatic work from 09:00 to 15:00. The hours were checked only when a job started, so a job started at 14:50 went on until at least 21:50 and used the computer and the allowance all evening. The settings page had promised that unfinished work "continues in the next window".

## Rule
- Check the allowed hours before every step of a long job, not only before the first.
- Outside the hours, save progress and sleep. Store the wake-up time and the reason, and show both.
- When the owner changes the hours, work out the wake-up time of sleeping jobs again.
- Split long jobs into steps of a few minutes, so that closing time is respected closely.
- Calculate windows in the owner's time zone, including windows across midnight and the clock changes.

## Counter-case
A job a person starts by hand in the evening must run: that person decided. The same holds for jobs marked to ignore the hours. Let a running step finish instead of cutting it off, because a half-done step loses work or sends a message twice.

## Check
- Given hours 09:00-15:00 and a scheduled job started at 14:50, when it is 15:00, then no new step starts until 09:00.
- Given the sleeping job, when the next window opens, then it continues with the next step and repeats none.
- Given a job started by hand at 20:00, when it runs, then the hours do not stop it.
