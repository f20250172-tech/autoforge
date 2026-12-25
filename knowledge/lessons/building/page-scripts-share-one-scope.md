---
id: page-scripts-share-one-scope
title: Classic page scripts share one scope, so two files with the same constant break each other
applies: [ui]
kinds: [web]
severity: medium
source: building AutoForge
---
## Mistake
Two scripts on one page each declared a constant of the same name at the top level. Each file was valid and passed its own syntax check. In the browser classic scripts share one global scope, so the second file stopped with "Identifier has already been declared" and none of its code ran. Files written separately by a model easily choose the same names, such as `form` or `API`.

## Rule
- Give every script tag of a page the attribute `type="module"`, so that every file has its own scope, and share code through import and export.
- If a classic script is needed, wrap the whole file in a function or block and put at most one named object on `window`.
- Check all scripts of a page together in one page, not only each file alone.
- In the page test, fail on any script error reported by the browser.

## Counter-case
Modules run after the page is parsed and do not load from a `file://` address. A page that must open by double-click, or a small script that sets the theme before the first paint, needs a classic script: wrap it instead of converting it. Handlers in HTML attributes cannot see module functions; attach them with addEventListener.

## Check
- Given two page scripts that both declare `const form`, when the page loads, then both work and no script error appears.
- Given every page of the site, when it is opened in a test browser, then the console shows no error.
- Given a page meant to open from disk, when it is double-clicked, then its scripts run.
