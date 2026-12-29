# Build report: Crossref check

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:51 UTC
- Mode: written on the tested foundation `kit:deep-research/crossref-check` (Check a DOI in Crossref)
- Model calls: 2 successful, about 6,659 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Check a DOI in Crossref: Looks a DOI up in Crossref: does the work exist, and was it withdrawn?

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 1.5 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 1.1 s |

Tests: 12 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/check.js` — Incorrect default label: The specification requires the note to name the notice. If the label is missing, the code defaults to 'Retraction', which may be incorrect if the notice type was 'withdrawal' or 'removal'. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `crossref-check` version 1.0.0; its tools are now available to workflows, agents and builds.
