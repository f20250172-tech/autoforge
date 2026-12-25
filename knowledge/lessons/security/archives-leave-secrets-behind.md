---
id: archives-leave-secrets-behind
title: One rule decides which files leave a project: no databases or secrets, but all the source
applies: [files, secrets, deployment, privacy]
kinds: [any]
severity: high
source: review 2026-12-25, forge-security 2, forge-correctness 6; verification forge-builder 6
---
## Mistake
A tool's project download was documented as free of databases and .env files, yet the ZIP contained both. The fix excluded *.db and .env, but shop.sqlite, its -wal file, .env~, .envrc and .npmrc still went out. In the other direction, an ignore rule `data/` matched at every depth, so src/data/products.js was missing from the export and the app could not start.

## Rule
- Let one function decide which files belong to a project, and use it for listing, version control, download, export and publishing.
- Keep runtime data in one top-level folder and exclude it by its full path (`/data/`), never by name at any depth.
- Exclude databases by ending (.db, .sqlite, .sqlite3, with -wal, -shm, -journal) and by the header "SQLite format 3".
- Exclude every name that starts with .env, plus .envrc, .npmrc and key files, at any depth. Do not follow symbolic links.

## Counter-case
The receiver must be able to start the project: keep .env.example, .env.sample, .env.template and source folders that are merely called "data". An owner who wants a full backup with the database needs it as a separate action with a clear name.

## Check
- Given a project with shop.sqlite, shop.sqlite-wal, .env~, sub/.env.local and .npmrc, when it is exported, then none is in the archive.
- Given src/data/products.js and .env.example, when the project is exported, then both are included.
- Given the archive unpacked in an empty folder, when the project is started with fresh settings, then it runs.
