---
id: scan-for-secrets-before-shipping
title: Scan software for secrets before it is handed over, and test the scan on real keys and on look-alikes
applies: [verification, secrets, model-output]
kinds: [any]
severity: high
source: review 2026-12-25, forge-security 5; verification forge-builder 7, 8
---
## Mistake
An owner pasted a key into a build request, the model wrote it into the source, and the project was still called verified. The scan added later looked for known prefixes and names such as "token". It missed a key in `OPENWEATHER_KEY` and a token in an `Authorization: Bearer` header, and it blocked an honest login test because its session token was a well-known example UUID.

## Rule
- Read keys from the environment or a secret store. Never write a key from a request into a file.
- Scan as a named step of the final check. A hit blocks the release and is shown masked, with file and line.
- Search the files for every random-looking value from the owner's request.
- Block on known key formats, private key headers, JWTs, literal Bearer or Basic values, and random-looking values in names ending in KEY, TOKEN or SECRET.
- In test files let only unmistakable key formats block, and list other hits as a note.

## Counter-case
Honest tests need passwords and tokens that look real. Example UUIDs, published hashes and placeholders such as "your-key-here" must not stop a working project. Keys made to be public, such as an analytics id, belong in the page.

## Check
- Given a request with a key that ends up in the source, when the build ends, then it is not verified and the key is shown masked.
- Given a random 32-digit hex value in `OPENWEATHER_KEY` or a literal Bearer JWT in source code, when it is scanned, then the project is blocked.
- Given an example UUID as `sessionToken` in a test, when it is scanned, then the project is not blocked.
