# Build report: Facts about a package on PyPI

**Verified** — every check listed below ran and passed.

- Built: 2026-12-28 13:51 UTC
- Mode: written on the tested foundation `kit:deep-research/pypi-facts` (Facts about a package on PyPI)
- Model calls: 2 successful, about 8,691 tokens
- Models that wrote this project: gemini/gemini-3.5-flash-lite (1), gemini/gemini-3.1-flash-lite (1)

## Request

> Facts about a package on PyPI: Says what PyPI knows about one package for Python: the day of a version, the newest and last versions, licence, source code, and a warning when it was withdrawn or is inactive.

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

## Independent review

- (high) `src/search.js` — Incorrect version list: The specification requires the result to contain the last five versions with their days. The current implementation passes all versions to packageResult, which does not perform the required filtering/sorting logic, and the specification implies the tool itself should handle the 'last five' requirement. _[remark only: the recorded answers decide here, not the review]_
- (medium) `src/search.js` — Incorrect URL for version: The specification states the URL is 'https://pypi.org/project/NAME/', and 'VERSION/' after it when the asked version was found. However, if the asked version is not found, it should default to the newest version, but the current code only appends the version if 'found' is truthy. _[remark only: the recorded answers decide here, not the review]_

## Notes

- Installed as capability `pypi-facts` version 1.0.0; its tools are now available to workflows, agents and builds.
