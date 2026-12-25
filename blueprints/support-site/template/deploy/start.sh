#!/bin/sh
# Starts the site on macOS and Linux:  sh deploy/start.sh
# The first start creates .env and shows the admin password once. Stop with Ctrl+C.

cd "$(dirname "$0")/.." || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js is not installed. Download the "LTS" version from https://nodejs.org and run this again.' >&2
  exit 1
fi

node deploy/first-run.cjs || exit 1

# "exec": the site itself gets Ctrl+C and the stop signal of a service manager.
exec node server.js
