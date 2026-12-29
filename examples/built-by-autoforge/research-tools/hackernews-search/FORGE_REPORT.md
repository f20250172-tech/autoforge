# Build report: Hacker News search

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:50 UTC
- Mode: written on the tested foundation `kit:deep-research/hackernews-search` (Search in Hacker News)
- Model calls: 2 successful, about 6,907 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Search in Hacker News: Finds what people who build software say on Hacker News, with whole comments, and the pages that they name there. Opinions and experience, not proof.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 0.2 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 0.6 s |

Tests: 11 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

## Independent review

- (high) `src/search.js` — Incorrect title logic for comments: The specification requires that for a comment, the title must be 'Comment on: ' followed by the story title. The current implementation uses the story title as the title if it's a story, but for comments, it incorrectly falls back to the story title if the comment text is missing or if the logic is misapplied, and specifically fails to prepend 'Comment on: ' to the title of the story the comment belongs to in all cases where it is a comment. _[remark only: the recorded answers decide here, not the review]_
- (medium) `src/search.js` — Incorrect date format for comments: The specification requires the date to be the day in 'created_at'. The current implementation slices the ISO string to 'YYYY-MM-DD', but the specification allows for 'YYYY-MM' or 'YYYY' if the source knows no more. While the API returns full timestamps, the logic should strictly adhere to the requirement of returning the day. _[remark only: the recorded answers decide here, not the review]_
- (medium) `src/search.js` — Missing URL for comments: The specification requires that a comment or question leads to its place on Hacker News. The current implementation uses the objectID of the comment itself, but for comments, the URL should point to the specific comment item on HN. The logic is correct, but the specification implies that if the objectID is missing, the result might be invalid. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `hackernews-search` version 1.0.0; its tools are now available to workflows, agents and builds.
