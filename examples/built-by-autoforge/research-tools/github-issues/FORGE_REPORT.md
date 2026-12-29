# Build report: Search in the problem reports of GitHub

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:59 UTC
- Mode: written on the tested foundation `kit:deep-research/github-issues` (Search in the problem reports of GitHub)
- Model calls: 4 successful, 1 failed and retried elsewhere, about 17,638 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (3), gemini/gemini-flash-lite-latest (1)

## Request

> Search in the problem reports of GitHub: Finds problems that people reported about programs on GitHub, and says for each whether it is still open or when and why it was closed.

## Checks

| Check | Result | Time |
|---|---|---|
| syntax | passed | 0.5 s |
| files | passed | 0.0 s |
| tests | passed | 0.2 s |
| no answers fitted to tests | passed | 0.0 s |
| secrets | passed | 0.0 s |
| answers that are not in the project | passed | 1.2 s |

Tests: 16 passed, 0 failed.

## How to run

This is an AutoForge capability. Once installed its tools are listed under Capabilities in the dashboard (or `forge tools`) and can be used in workflows as `cap.<capability>.<tool>`.

## Generation record

1 file(s) generated; 0 did not pass their individual gates.

Project-level repair: 1 round(s), 0 undone because they made things worse.

## Independent review

The reviewing model reported no defects.

## Notes

- Installed as capability `github-issues` version 1.0.0; its tools are now available to workflows, agents and builds.
