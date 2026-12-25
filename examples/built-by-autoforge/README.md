# Built by AutoForge

Unedited output of real AutoForge runs, kept as evidence of what the pipeline produces.

## `task-list/`

Request: *"Build a small web app to keep a personal task list. I can add a task with a title, mark it done or not
done, and delete it. Tasks are stored in a SQLite database so they survive a restart. Provide a JSON API and one
simple page that uses it."*

Written from scratch on 2026-12-25 by free Google Gemini models (`gemini-3.5-flash`, `gemini-3.5-flash-lite`,
`gemini-flash-latest`) through AutoForge: 14 files, 29 tests, every file accepted on its first attempt, all checks
passed (`task-list/FORGE_REPORT.md`). During the run the provider answered 11 calls with "overloaded", a dropped
connection or a timeout; AutoForge failed over to the next model each time, and the run was resumed twice after
the process was stopped. `task-list-screenshot.png` shows the result in a browser.

```bash
cd task-list
npm test
npm start      # then open http://localhost:3000
```
