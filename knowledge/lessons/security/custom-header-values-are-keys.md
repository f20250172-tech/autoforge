---
id: custom-header-values-are-keys
title: A value in a "custom header" setting is a key until proven otherwise
applies: [secrets, http, admin]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-security 9
---
## Mistake
A tool encrypted its API key field, but stored free "custom headers" as plain JSON. Some providers take their key in exactly such a header ("api-key"). The dashboard hid the value, while the database held it in clear text and a command-line listing printed it, ready to be pasted into a bug report.

## Rule
- Treat every free-form connection setting (headers, query parameters, connection strings) as secret. Encrypt the values and keep only the names in the ordinary record.
- Hide the values in the object itself, so that page, API, command line and log are safe by default. Read the real value only when a request is sent.
- When secrets move to encrypted storage, migrate old rows and rewrite the database file, so that no clear copy stays in it or its side files.
- After closing a leak, tell the owner to replace keys that may already be in old logs and rows.

## Counter-case
The owner must still see which headers are set and be able to keep, replace or remove each one without typing all of them again. A damaged key file must not destroy the only copy of a value during migration: keep the old one working and try again later.

## Check
- Given a header "api-key" with a value, when providers are listed as page, API answer and JSON output, then the name is shown and the value is not.
- Given the same provider, when the raw database files are searched for the value, then nothing is found.
- Given a hidden header, when the owner saves another field, then requests still send the original value.
