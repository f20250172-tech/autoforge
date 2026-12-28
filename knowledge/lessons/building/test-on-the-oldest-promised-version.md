---
id: test-on-the-oldest-promised-version
title: A promised minimum version is only true when all tests were run on exactly that version
applies: [deployment, dependencies, testing]
kinds: [any]
severity: high
source: full test run on Node.js 22.16.0, 2026-12-28
---
## Mistake
A website promised Node.js 22.13 or newer, but was only ever tested on 22.24. On 22.13 the text search of the database did not exist. On 22.16 the owner could not sign in at all: the query used numbered placeholders (?1), which that version refuses when values are given by position.

## Rule
- Run every test on the oldest version that is promised, not only on the one that is installed.
- Refuse to start on a version that is too old, and name the version that is needed.
- Raise the promised version when a needed feature is missing; repair the code when only the way of writing it differs.
- With node:sqlite, write plain ? or :name. Values for ?1 given by position fail on Node.js 22.16 and 24.0.

## Counter-case
Someone who cannot update today: do not raise the minimum version only because nobody tested the older one. Test it, and keep it when everything passes.

## Check
- Given the oldest promised version, when all tests run on it, then they pass, sign-in and search included.
- Given a version that is too old, when the program starts, then it stops with the version it needs.
- Given a query that uses one value twice, when it runs on the oldest version, then it finds the same rows.
