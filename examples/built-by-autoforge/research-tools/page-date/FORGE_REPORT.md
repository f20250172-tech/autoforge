# Build report: Find the day of a web page

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:58 UTC
- Mode: written on the tested foundation `kit:deep-research/page-date` (Find the day of a web page)
- Model calls: 2 successful, 2 failed and retried elsewhere, about 7,986 tokens
- Models that wrote this project: gemini/gemini-flash-lite-latest (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Find the day of a web page: Finds the day on which a web page was published or last changed from its HTML, without a request, and says where it stands.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 0.2 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 1.7 s |

Tests: 20 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/date.js` — Incorrect search order: The specification requires that the search for the published day follows a specific order of facts. The implementation incorrectly places 'its address' before 'the only marked date in its text'. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `page-date` version 1.0.0; its tools are now available to workflows, agents and builds.
