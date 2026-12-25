---
id: live-view-needs-a-polling-fallback
title: A live view must keep working where the network does not carry event streams
applies: [http, ui, chat, deployment]
kinds: [web]
severity: medium
source: building AutoForge
---
## Mistake
A live view received its updates through server-sent events. That worked on the developer's computer, but the tunnel service used to put the site on the internet does not carry such streams. The connection can look open while nothing arrives, so a visitor waits for a chat reply that is already stored on the server.

## Rule
- Offer the same updates through a normal request such as `GET /messages?after=<last id>`, and make that the source of truth.
- Send a first event and regular heartbeats on the stream. If none arrives within a few seconds, switch to polling.
- Give every message an id, and ignore ids already shown, so that switching neither loses nor repeats any.
- Poll every few seconds while the page is visible and less often in the background. Slow down after errors.
- Test the live view through the same tunnel or proxy that visitors will use.

## Counter-case
Polling must not use up the visitor's request limit: give these cheap reads their own allowance, or honest visitors with an open chat are locked out. Where streams work, keep them, because they are faster and cause less load.

## Check
- Given a proxy that holds back event streams, when a reply is stored, then the visitor sees it within a few seconds.
- Given a switch from stream to polling, when messages arrive, then each is shown exactly once.
- Given a chat left open for an hour on polling, when the visitor writes, then the message is accepted.
