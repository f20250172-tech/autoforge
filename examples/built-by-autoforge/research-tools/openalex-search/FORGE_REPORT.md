# Build report: OpenAlex search

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:49 UTC
- Mode: written on the tested foundation `kit:deep-research/openalex-search` (Search in OpenAlex)
- Model calls: 2 successful, about 6,217 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Search in OpenAlex: Finds scientific works of all fields in OpenAlex, with abstracts, and warns of withdrawn ones.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.4 s |
| files | passed | 0.0 s |
| tests | passed | 1.4 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 0.6 s |

Tests: 11 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/search.js` — Missing listIn usage: The specification requires using listIn(answer, 'results') to retrieve the list. Using direct property access and manual array checking violates the project's architectural rules for handling source responses. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `openalex-search` version 1.0.0; its tools are now available to workflows, agents and builds.
