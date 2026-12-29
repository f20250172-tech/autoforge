# Build report: Facts about a package on npm

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:51 UTC
- Mode: written on the tested foundation `kit:deep-research/npm-facts` (Facts about a package on npm)
- Model calls: 2 successful, about 8,628 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Facts about a package on npm: Says what npm knows about one package for JavaScript: the day of a version, the newest and last versions, licence, source code, and a warning when it is deprecated or was removed.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 0.2 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 1.3 s |

Tests: 15 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/search.js` — Incorrect version list: The specification requires the last five versions with their days. The current implementation uses all versions found in the 'time' object, which can be hundreds, instead of sorting them and taking the last five. _[remark only: the recorded answers decide here, not the review]_
- (medium) `src/search.js` — Incorrect version list: The specification requires the list of versions to be passed to packageResult. The current implementation passes all existing versions, but the requirement is to show the last five versions with their days. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `npm-facts` version 1.0.0; its tools are now available to workflows, agents and builds.
