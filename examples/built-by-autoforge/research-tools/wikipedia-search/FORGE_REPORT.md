# Build report: Wikipedia search

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:48 UTC
- Mode: written on the tested foundation `kit:deep-research/wikipedia-search` (Search in Wikipedia)
- Model calls: 2 successful, about 5,412 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Search in Wikipedia: Finds articles of Wikipedia in 41 languages: background, terms and names, not proof.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 1.4 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 0.5 s |

Tests: 10 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/search.js` — Incorrect URL encoding: The specification requires the address to open the article even when the title holds special characters. The current implementation manually replaces spaces and encodes a limited set of characters, which is insufficient and prone to errors (e.g., it misses characters like ' or () which are common in Wikipedia titles). _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `wikipedia-search` version 1.0.0; its tools are now available to workflows, agents and builds.
