# SQLite Task List Web Application

A lightweight personal task management web application built with Node.js built-in HTTP server and node:sqlite database. Features a RESTful JSON API and a simple web page for creating, completing, deleting, and persisting tasks.

## Features

- **Task REST API** — JSON API endpoints to perform CRUD operations on task resources.
- **Task Management User Interface** — A browser page providing an interactive UI to add, mark done/undone, and delete tasks via the API.
- **SQLite Database Persistence** — Task storage in a SQLite database file ensuring tasks survive application restarts.

## Requirements

Node.js 22.13 or newer. No packages to install.

## Run

```bash
npm start
```

Then open http://localhost:3000 . Set the `PORT` environment variable to use another port.

## Test

```bash
npm test
```

## Files

- `src/db.js` — Initializes the SQLite database using node:sqlite DatabaseSync and provides data access methods for task persistence.
- `src/body.js` — Parses incoming JSON request bodies with payload size validation limit (100 kB).
- `src/static.js` — Serves static web files from the public/ directory with path traversal security checks and content-type detection.
- `src/routes/tasks.js` — Handles task API endpoints (/api/tasks and /api/tasks/:id) for GET, POST, PATCH, and DELETE HTTP methods.
- `src/app.js` — Creates and configures the HTTP server instance, routing requests to static file handlers, task API routes, or health checks.
- `server.js` — Application entry point that reads environment variables, starts the HTTP server, and handles process termination signals.
- `public/style.css` — Styles for the web UI including layout, task list items, inputs, checkboxes, and buttons.
- `public/app.js` — Front-end JavaScript for fetching tasks, handling form submission, toggling completion, and deleting tasks via fetch() API calls.
- `public/index.html` — Main HTML web page structure containing the task input form and task list container.
- `test/db.test.js` — Unit tests for SQLite database initialization, table creation, and CRUD operations in src/db.js.
- `test/body.test.js` — Unit tests for JSON body parsing, size limit rejection (>100 kB), and invalid JSON handling in src/body.js.
- `test/static.test.js` — Unit tests for static file serving, MIME type mapping, and path traversal prevention in src/static.js.
- `test/tasks.test.js` — Integration tests for REST API endpoints (GET, POST, PATCH, DELETE /api/tasks) covering success and error scenarios.
- `test/app.test.js` — Integration tests for app routing, /healthz endpoint, static file delivery, 404/405 error responses, and database persistence across app restarts.

## Assumptions

- App runs on Node.js v22.5.0+ supporting node:sqlite built-in module
- App is hosted locally for a single user

---

Built and verified by AutoForge. The verification record is in `FORGE_REPORT.md`.
