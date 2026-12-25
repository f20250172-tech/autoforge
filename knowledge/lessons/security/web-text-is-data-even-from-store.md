---
id: web-text-is-data-even-from-store
title: Text from the web stays untrusted data, also when it arrives later from your own store
applies: [web-content, model-output]
kinds: [any]
severity: high
source: review 2026-12-25, forge-security 3
---
## Mistake
A build tool marked page text as untrusted while researching, then saved it. A later build took it from the store and pasted it into the prompt inside a tag, without a warning. A page containing the closing tag and a fake request block looked like a second customer request. That the text reached the prompt was proven; whether a model obeys was not tested.

## Rule
- Store the origin with every text and wrap web text as untrusted data in every prompt that uses it, not only where it was fetched.
- Neutralise the wrapper's own markers inside the text, so that it cannot close its wrapper or open another section.
- State in the system prompt that notes may inform facts but never add requirements, files, commands or recipients.
- Guard the actions too: what a model proposes after reading web text gets the same checks and approvals as anything else.

## Counter-case
Research must stay useful. Facts, prices, code examples and addresses from pages should still reach the model in readable form; do not delete sentences because they sound like orders. A page about prompt injection is a legitimate source. Mark and contain the text instead of censoring it.

## Check
- Given a stored page with the wrapper's closing marker and a fake request, when a later prompt is built, then the whole text stays inside one wrapper.
- Given that prompt, when its system message is read, then it says that notes add no requirements.
- Given an honest page with a code example, when it is used as a note, then the example is complete.
