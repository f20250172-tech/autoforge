---
id: encode-for-the-place-of-output
title: Encode foreign text for the exact place where it is written
applies: [ui, forms, chat, exports, email]
kinds: [web]
severity: high
source: review 2026-12-25, site-security, held (output encoding)
---
## Mistake
This one held up and should be repeated. A shop website took names, messages and codes from strangers and showed them on pages, in the admin area, in e-mails, CSV files and logs. Script payloads in its form and tracking page came back as harmless text, and reading the code showed a fitting encoding for each other output. One escaping function for all places would have failed in some of them.

## Rule
- Let page templates escape every value by default. In browser code create text nodes; never put foreign text into innerHTML.
- Inside embedded JSON also escape <, > and &. Allow only http, https and other listed schemes in links.
- In CSV neutralise cells that start with =, +, - or @, except plain numbers such as -12.50. In e-mail refuse control characters in subject and address.
- Escape control characters in log lines, and keep visitor text out of file names.
- Add a content security policy without unsafe-inline as a second line, not as a replacement.

## Counter-case
Store what the person typed and encode only on output. Names such as O'Brien, "Smith & Sons" or text like "size < 40" must look the same everywhere; deleting characters or encoding twice (&amp;amp;) spoils honest data. A phone number that starts with + must stay usable in the CSV file.

## Check
- Given a script tag typed into every form field, when it is shown on page, admin area and e-mail, then it appears as text and nothing runs.
- Given the name "Smith & Sons", when it is shown and exported, then it reads exactly so.
- Given a message that starts with "=", when the CSV is opened, then no formula runs.
