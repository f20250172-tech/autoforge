---
id: a-waiting-question-blocks-only-itself
title: One job that waits for a person must not hold up the rest of the queue
applies: [workflows, scheduling, notifications]
kinds: [web, workflow]
severity: medium
source: review 2026-12-25, forge-correctness 10
---
## Mistake
A queue worked on one job at a time and counted a job as "in progress" while it waited for an approval. The first of several jobs asked its question while the owner was away. After 20 rounds none of the others had started, and the whole unattended shift was lost.

## Rule
- Count only jobs that are really working as "in progress". Waiting for a person, paused and sleeping jobs free the place.
- Treat a job as waiting when one of its sub-tasks waits.
- Tell the owner about an open question once, at the moment it is asked, with everything needed to answer it.
- Put answered jobs at the front of the queue, so they finish before new ones start.
- Ask questions as early in a job as possible, ideally before unattended hours begin.

## Counter-case
Jobs that build on each other must keep their order: if job 2 needs the result of job 1, it waits as well, and the screen says for what. Never answer an approval by time-out just to keep the queue moving. Limit open questions so the owner does not return to fifty.

## Check
- Given a queue of four jobs whose first asks for approval, when nobody answers, then the other three run.
- Given a job marked as depending on the waiting one, when the queue runs, then it does not start.
- Given an answered question, when the next place is free, then that job continues before new ones.
