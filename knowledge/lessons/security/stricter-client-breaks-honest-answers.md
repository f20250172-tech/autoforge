---
id: stricter-client-breaks-honest-answers
title: Replacing the HTTP client means inheriting every odd answer the old one forgave
applies: [http, dependencies]
kinds: [any]
severity: medium
source: verification forge-security 3
---
## Mistake
For security, a tool replaced the platform's fetch with its own client on lower-level parts. Answers with "Content-Encoding: gzip" and no body (204, 202) now failed with "unexpected end of file". The other service had accepted the order, but the step was reported as failed, so running it again would have ordered twice.

## Rule
- Before replacing a library, run old and new against the same local server with odd but honest answers, and compare status, headers and body.
- Do not decompress 204, 205, 304 or zero-length bodies. Accept raw deflate as well as zlib-wrapped deflate.
- Keep the status when only reading the body fails, and say that the request was delivered.
- Repeat a request that changes something only with an idempotency key, or after a person has confirmed it.

## Counter-case
Tolerance must not remove the protection. The limits for time and decompressed size and the address check stay in force for every answer; only harmless irregularities are forgiven. A body that breaks off in the middle is still an error and must not pass as complete.

## Check
- Given a server that answers 204 with "Content-Encoding: gzip" and no body, when a step posts to it, then the step succeeds with status 204.
- Given a 200 answer in raw deflate, when it is read, then the text is correct.
- Given a small compressed body that expands beyond the limit, when it is read, then reading stops with a clear error.
