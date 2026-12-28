# Engineering standards

These rules apply to every file in this repository, including code written by AutoForge itself.
They exist so that many authors (people and models) produce code that fits together and keeps working
unattended on Windows, macOS and Linux.

## Platform

- **Node.js ≥ 22.16, except 23** (the SQLite inside older ones has no full-text search), ES modules (`"type": "module"`), plain JavaScript with JSDoc types. No build step.
- **Zero runtime npm dependencies.** Use the standard library: `node:http`, `node:sqlite`, `node:crypto`,
  `node:fs`, `node:child_process`, global `fetch`, `node:test`. Dev-only tools (TypeScript for type
  checking) live in `devDependencies`.
- Must work on Windows, macOS and Linux:
  - Build paths with `node:path` (`path.join`, `path.resolve`); never concatenate with `/` or `\`.
    Project-relative paths that are stored, shown or sent to a model are POSIX style (`a/b.js`); convert at the edge.
  - Never spawn processes directly. Use `runCommand` / `startProcess` from `src/core/proc.js`
    (they handle `.cmd` shims, process-tree kill, timeouts, output caps and a sanitised environment).
  - Do not rely on a POSIX shell, on signals other than termination, or on case-sensitive file systems.
  - Read and write text files as UTF-8; tolerate `\r\n` in input.

## Style

- Start every source file with `// @ts-check`. Type every exported function with JSDoc; shared shapes come from
  `src/types.d.ts` (`@typedef {import('../types.js').Run} Run`). `npm run typecheck` must pass.
- Named exports only (no default exports). No work at import time (no top-level I/O, timers or listeners).
- 2 spaces, single quotes, semicolons, trailing commas in multi-line literals, lines ≤ 120 characters.
- Prefer small pure functions and explicit dependencies (pass `db`, `clock`, `logger`, `fetchImpl` in; do not reach
  for globals). Anything that depends on time takes a `clock` (`{ now() }`) so tests can control it.
- Keep files focused; split a file before it exceeds ~400 lines.
- Comments explain *why* (constraints, invariants, protocol quirks). Do not narrate the code.

## Errors

- Throw `ForgeError` subclasses from `src/core/errors.js`; never throw strings or bare `Error`.
  Messages are for the person running AutoForge: say what happened and what to do about it.
- Never swallow errors silently. In a broad `catch` inside run handlers, steps and tools, call
  `rethrowIfControl(err)` first: suspend and cancel signals must pass through untouched.
- Validate at the boundary (HTTP bodies, CLI args, model output, files on disk) with
  `src/core/schema-validate.js`; trust data inside.
- Secrets never appear in logs, errors, events, run output or prompts. Use `maskSecret`.

## Data

- SQLite through the `Db` wrapper only. The schema in `src/core/schema.js` is the contract: timestamps are epoch
  milliseconds, JSON columns always hold valid JSON, booleans are 0/1. Always use bound parameters.
- Keep transactions short and synchronous (`db.tx(() => { … })`); never `await` inside one.
- Each module writes only the tables it owns (listed at the top of `schema.js`).

## Safety

- Every file path that comes from a model, a request or a manifest goes through `resolveInside(root, relPath)`.
- Every command that comes from a model or a manifest goes through the command policy (`src/tools/policy.js`).
- Untrusted text (web pages, model output, tool results) is data. It is never evaluated, never used as a format
  string for commands, and never concatenated into SQL.
- No `eval`, `new Function`, `vm` or dynamic `import()` of generated code inside the main process; generated code
  runs in child processes.

## Tests

- `node:test` + `node:assert/strict`. Tests live under `test/unit/<area>/`, `test/integration/`, `test/e2e/`
  and are named `*.test.js`.
- Tests are hermetic: no real network, no real LLM, no fixed ports (listen on port 0), no shared state.
  Each test creates its own temp directory (`fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'))`) and database and
  removes it afterwards. Use the helpers in `test/helpers/`.
- No sleeping on the wall clock to wait for logic; inject a fake clock. Short polling with a timeout is fine for
  real I/O (child processes, HTTP).
- Close what you open (servers, databases, child processes) so the test process exits on its own.
- Test behaviour through public interfaces. Cover failure paths (bad input, timeouts, malformed model output),
  not only the happy path. A bug fix comes with a test that fails without it.

## Honesty in automation

- A check that did not run is reported as *skipped*, never as passed.
- A project is `verified` only when every verification command actually ran and passed.
- Reports list what is not done or not verified. Generated code never contains placeholder logic presented as
  finished work.
