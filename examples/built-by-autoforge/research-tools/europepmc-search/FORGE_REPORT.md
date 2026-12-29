# Build report: Europe PMC search

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:50 UTC
- Mode: written on the tested foundation `kit:deep-research/europepmc-search` (Search in Europe PMC)
- Model calls: 3 successful, about 10,658 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (2), gemini/gemini-3.1-flash-lite (1)

## Request

> Search in Europe PMC: Finds works about medicine and biology in Europe PMC, which contains PubMed, with abstracts, and warns of withdrawn ones.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.4 s |
| files | passed | 0.0 s |
| tests | passed | 0.2 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 0.6 s |

Tests: 10 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

Project-level repair: 1 round(s), 0 undone because they made things worse.

## Independent review

- (high) `src/search.js` — Incorrect withdrawal detection: The specification requires a warning only for 'Retracted Publication'. The current implementation uses a case-insensitive check, but the specification implies exact matching or specific handling of the type string. More importantly, the logic fails to account for the fact that the source might provide the type in different casing, but the check 'retracted publication' might not match if the source uses 'Retracted Publication' (which it does). While the current code uses toLowerCase(), it is safer to ensure the logic strictly follows the requirement that 'Retraction of Publication' is not a warning. _[remark only: the recorded answers decide here, not the review]_
- (medium) `src/search.js` — Missing abstract field: The specification requires the abstract to be returned as 'abstract'. The code uses 'text' as the key, which contradicts the requirement to return 'abstract'. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `europepmc-search` version 1.0.0; its tools are now available to workflows, agents and builds.
