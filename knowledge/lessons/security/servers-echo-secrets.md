---
id: servers-echo-secrets
title: Servers repeat what they were sent, so clean foreign text where it enters
applies: [secrets, http, privacy]
kinds: [any]
severity: high
source: review 2026-12-25, forge-security 1; verification forge-security 2, 6
---
## Mistake
A build tool copied a provider's error text unchanged into its log, database and dashboard. The provider had answered "Cannot POST /v1/t/THE-TOKEN/..." and so sent the API key back. The first fix missed keys that the server had escaped in JSON ("\/" for "/", "\u002B" for "+").

## Rule
- Mask known secrets in one place, where an answer or error arrives, before any error, log line, database row or event is built from it.
- Clean message, body excerpt, details, stack, cause and streamed error frames. Mask before shortening, or half a key survives at the cut.
- Match each secret as raw, URL-encoded (also twice), JSON-escaped (\/ and \uXXXX), HTML-escaped and base64 text. Parse JSON bodies before taking an excerpt.
- Mask long values everywhere; mask short or word-like values only where they stand alone after a word such as "key" or "token".

## Counter-case
Masking every value of four or more characters hurts the owner. With the dummy key "ollama" for a local server, the advice "ollama pull x" and the server's host name became dots; an API version sent as a header vanished from the message that explained it. Error text must stay useful for repair.

## Check
- Given a server that echoes the key in a 404 path or 401 body, when the call fails, then the key is in no log, database row, event or page.
- Given a key with "/" and "+" echoed as "\/" and "\u002B", when the call fails, then it is masked too.
- Given the dummy key "ollama", when the server names a command and host with that word, then both stay readable.
