#!/bin/sh
# Find a Node 22–24 binary (PATH → $NODE_BIN → this machine's codex runtime) and run it with the given args.
# Usage: scripts/node.sh scripts/check.mjs     |   scripts/node.sh node_modules/tsx/dist/cli.mjs ...
set -e
if command -v node >/dev/null 2>&1; then NODE=$(command -v node)
elif [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN/node" ]; then NODE="$NODE_BIN/node"
elif [ -x "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node" ]; then NODE="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
else echo "node not found: install Node 22–24 or set NODE_BIN" >&2; exit 127; fi
exec "$NODE" "$@"
