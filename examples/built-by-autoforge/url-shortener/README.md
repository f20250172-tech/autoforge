# SQLite URL Shortener Web App

A minimal, self-contained URL shortener web application using Node.js built-ins and SQLite. It provides API endpoints to create 6-character short links and inspect stats, handles HTTP 302 redirection while counting visits, and serves a single-page web interface to manage and test links.

## Features

- **URL Shortening API** — Exposes an endpoint to validate submitted URLs, generate unique 6-character alphanumeric codes, and persist them in SQLite.
- **Links Listing API** — Provides an endpoint returning all stored links and their click metrics, ordered with the newest first.
- **Redirection and Click Tracking** — Handles incoming short-code requests by incrementing the click counter in SQLite and issuing an HTTP redirect, or returning 404 for missing links.
- **Single-Page Web Interface** — Serves a single web page allowing users to submit URLs, see their newly generated short link, and view a dynamic table of all existing links with click statistics.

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

- `src/db.js` — Manages database initialization, schema creation for links, and helper queries for insertion, retrieval, and click incrementing.
- `src/utils.js` — Provides utility functions for generating unique 6-character alphanumeric short codes and validating http/https URLs.
- `src/handlers.js` — Implements request handlers for creating links, listing links, redirecting with click counting, serving static files safely, and health checks.
- `src/app.js` — Exports createApp({ dataDir }) which builds and returns the http.Server routing requests to appropriate handlers.
- `server.js` — Application entry point that reads configuration from environment variables, starts the HTTP server, and handles graceful shutdown.
- `public/index.html` — Single-page web interface with a URL submission form, live result display, inline error handling, and a dynamic table of shortened links.
- `test/db.test.js` — Tests database initialization, link creation, unique code retrieval, click incrementing, and listing order.
- `test/utils.test.js` — Tests URL validation logic and 6-character alphanumeric short code generation constraints.
- `test/app.test.js` — Integration tests covering API endpoints, URL validation, redirection with click counting, 404 handling, and static file serving.

## Assumptions

- Uses Node.js built-in node:sqlite module (Node.js v22+) without third-party dependencies
- Temporary redirect (HTTP 302) is used so browser does not permanently cache the redirect and every click is counted
- Short codes are case-sensitive 6-character alphanumeric strings ([0-9a-zA-Z])

---

Built and verified by AutoForge. The verification record is in `FORGE_REPORT.md`.
