# Build report: Search for software on GitHub

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:50 UTC
- Mode: written on the tested foundation `kit:deep-research/github-search` (Search for software on GitHub)
- Model calls: 3 successful, about 11,247 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (2), gemini/gemini-3.1-flash-lite (1)

## Request

> Search for software on GitHub: Finds open source projects on GitHub, with the day of the last change, stars, language and licence, and warns of closed ones.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 0.3 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 1.0 s |

Tests: 13 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

Project-level repair: 1 round(s), 0 undone because they made things worse.

## Independent review

- (high) `src/search.js` — Incorrect list retrieval: The specification requires using the provided `listIn` function to retrieve the list of repositories. Using `answer.items` directly bypasses the required error handling for missing lists and violates the foundation rules. _[remark only: the recorded answers decide here, not the review]_
- (medium) `src/search.js` — Incorrect license handling: The specification states that `spdx_id` is 'NOASSERTION' when GitHub does not know the license, but the license name should still be used if available. The current code ignores the license entirely if `spdx_id` is missing or 'NOASSERTION', even if `license.name` is present. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `github-search` version 1.0.0; its tools are now available to workflows, agents and builds.
