---
id: foreign-patterns-can-freeze
title: One regular expression from a model can freeze a single-threaded program
applies: [capabilities, model-output]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-security 10; verification forge-security 1
---
## Mistake
A tool ran patterns from plug-in manifests on its main thread. A pattern like ^(a+)+$ and one unsuitable input stopped dashboard, scheduler and all runs; time limits did not help, because the timers were blocked too. The first check refused nested repeats but accepted ^(\d?){26}$, whose group can be empty, and froze again.

## Rule
- Run patterns you did not write in a worker or child process that is stopped after a time limit. That also holds for shapes no check foresaw.
- Also refuse dangerous shapes at installation: nested or overlapping repeats, back-references, repeated groups that can be empty.
- Limit pattern length and input length, for example 500 and 10,000 characters.
- In your own code, prefer plain string checks and length limits to clever patterns.

## Counter-case
Everyday patterns for slugs, e-mail addresses, versions, IP addresses and dates must be accepted, or honest plug-ins cannot be installed. When one is refused, name the reason and a safe way to write it. An input that is too long gets a clear message, not a claim that its format is wrong.

## Check
- Given ^(a+)+$ or ^(\d?){26}$ in a manifest, when it is installed or run on 30 unsuitable characters, then the program keeps answering.
- Given a usual slug or e-mail pattern, when the plug-in is installed, then it is accepted and works.
- Given generated random patterns, when accepted ones run on hostile input, then each ends within the time limit.
