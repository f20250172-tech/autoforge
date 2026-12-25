#!/bin/sh
# Starts AutoForge on macOS and Linux. The first time, the setup runs before it.
# Options are passed on to "forge start", for example: ./start.sh --port 8090

cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "AutoForge needs Node.js 22.13 or newer, and Node.js was not found on this computer."
  echo "Download it from https://nodejs.org, install it, and run this again."
  exit 1
fi

if ! node -e 'var v = process.versions.node.split("."); process.exit(+v[0] > 22 || (+v[0] === 22 && +v[1] >= 13) ? 0 : 1)'; then
  echo "AutoForge needs Node.js 22.13 or newer. This computer has $(node --version)."
  echo "Download the current version from https://nodejs.org, install it, and run this again."
  exit 1
fi

if [ ! -d "${FORGE_HOME:-data}" ]; then
  node bin/forge.js setup || exit $?
fi

exec node bin/forge.js start "$@"
