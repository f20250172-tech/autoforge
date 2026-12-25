---
id: private-files-get-private-modes
title: Data folders, databases, logs and tokens need private file modes from the first write
applies: [files, secrets, privacy, deployment]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-security 1, 9; fix results forge-security 9
---
## Mistake
A local tool protected its key and token files, but created its database and log with mode 0644. Any other account that could reach the folder could read them, and at that time both contained keys. The data was as open as its least protected file.

## Rule
- Create the program's own data folder with mode 0700, and the database, its side files (-wal, -shm), logs, key and token files with 0600.
- Set the mode when the file is created, independent of the user's umask, and tighten existing files at start.
- Include caches, temporary folders, backups and exports in the list of private files.
- Say in the documentation where modes have no effect, for example on Windows.

## Counter-case
If the owner chooses a folder that also holds other things (such as /opt), changing its mode locks out other programs and people. Leave such a folder's own mode alone and protect only the program's files and folders inside it.

## Check
- Given umask 000, when the program starts for the first time, then its folder has mode 0700 and database, side files and log have 0600.
- Given an old installation with a 0644 database, when the new version starts, then the file has mode 0600 and all data is still there.
- Given a data folder that contains files of others, when the program starts, then the folder's mode is unchanged and its own files are 0600.
