---
id: deletion-says-what-really-happened
title: A deletion reports what really happened to the files
applies: [deletion, files, ui]
kinds: [any]
severity: medium
source: verification forge-security 4
---
## Mistake
An update moved the default folder for projects. Older projects then lay outside the folder in which the tool may delete. The command line said so, but the web page reported "The project was deleted" although "also delete its files" was ticked, and source, database and .env with passwords stayed on disk.

## Rule
- Return from the delete function what was removed, what was left, where it lies and why. Never answer only "ok" when a part was skipped.
- Show the same facts in the page, the API and the command line, taken from that one result.
- When a default location changes, keep handling the old location, or say at the update what must be done by hand.
- Delete only inside folders the program owns, after resolving symbolic links.

## Counter-case
The guard against deleting outside the own folder protects the owner's other files and must stay. The remedy is an honest message with the full path, not a wider permission to delete. Removing an entry from the list while keeping its files is also a valid wish; do not report that as a failure.

## Check
- Given a project outside the allowed folder, when it is deleted with its files, then the page says that the files remain and shows the path.
- Given a project inside the folder, when it is deleted with its files, then the folder is gone and the page says so.
- Given a deletion without the files option, when it ends, then the files are untouched and the message says that they were kept.
