---
id: verified-allows-no-open-problem
title: A verified status must cover the whole plan and never stand beside an open serious finding
applies: [verification, testing, model-output]
kinds: [any]
severity: high
source: review 2026-12-25, forge-correctness 1 and held notes; live build finding 1
---
## Mistake
A build tool worked out its status from the files and tests that happened to exist. A planned test file that was never delivered went unnoticed. A serious review finding, raised three times, stood in the report as "not fixed" under the headline "verified", and the result was installed automatically. The README said "verified" because it was written before the final decision.

## Rule
- Compare the result with the plan: every planned file exists and every acceptance criterion has a check that ran.
- Block "verified" and every automatic step after it while a serious review finding is open.
- Accept a finding as blocking only if the code it quotes really exists in the project.
- Work out the status once, at the end, and let the README, report, screen and installer read that one value.
- Name problems next to the headline, not only at the end of a report.

## Counter-case
Reviewing models also invent problems. A finding without a real quote, or a matter of taste, must not block an honest project; list it as a note. An unverified project stays usable: hand it over with the open points named.

## Check
- Given a planned test file that was never written, when the build ends, then the status is not verified and names the file.
- Given an open serious finding that quotes existing code, when the build ends, then nothing is installed automatically.
- Given a finding that quotes code that does not exist, when all checks pass, then the project is verified.
- Given a rejected release, when the README is read, then it does not say verified.
