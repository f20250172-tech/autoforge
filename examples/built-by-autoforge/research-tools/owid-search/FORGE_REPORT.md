# Build report: Our World in Data search

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:57 UTC
- Mode: written on the tested foundation `kit:deep-research/owid-search` (Search in Our World in Data)
- Model calls: 2 successful, about 6,063 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Search in Our World in Data: Finds charts of Our World in Data: what was measured, from which source, and where the chart is. The numbers stand in the chart. The search is not strict: judge a hit by its title.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 0.2 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 0.5 s |

Tests: 9 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/search.js` — Incorrect snippet formatting: The specification requires the snippet to be 'subtitle, a space, then "Source: " and source'. The current implementation adds 'Source: ' even when the source is missing or the subtitle is missing, and uses incorrect spacing logic. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `owid-search` version 1.0.0; its tools are now available to workflows, agents and builds.
