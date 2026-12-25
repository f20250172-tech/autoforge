---
id: exports-without-session-values
title: Exports must not contain values that open a session or a chat
applies: [exports, sessions, privacy, secrets]
kinds: [web, cli]
severity: high
source: site specification section 14 (exports carry no visitor ids), built into the customer export
---
## Mistake
A shop website used the visitor's cookie value as the key of the visitor table. An export of personal data that copies table rows then carries that key in every page view and chat. Whoever gets the CSV or JSON file, by e-mail or from a shared folder, could put the value into a browser and open the person's chat. The site avoided this by replacing the keys with labels.

## Rule
- Never include cookie values, session ids, tokens, password hashes or confirmation links in an export, a log or an admin list.
- Replace such keys with labels like visitor-1 that keep the parts of the file connected.
- Better: store only a hash of the secret value and give rows a separate harmless id.
- Build exports from a list of allowed fields, not from whole rows, so that a new column does not leak.

## Counter-case
The export must stay complete and usable: the person is entitled to their messages, orders, visits and all known addresses. Remove only what grants access, and keep the links between visits and chats through the labels.

## Check
- Given a customer with visits and a chat, when their data is exported, then the cookie value does not occur in the file.
- Given the same export, when it is read, then each page view and chat still shows which visitor label it belongs to.
- Given every id-like value from the file, when it is sent as a cookie, then no chat or session opens.
