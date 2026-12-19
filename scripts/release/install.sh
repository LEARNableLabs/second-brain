#!/bin/sh
set -eu
APP_DIR="$(cd "$(dirname "$0")" && pwd -P)"
BUNDLED_NODE="$APP_DIR/runtime/node"
if [ ! -x "$BUNDLED_NODE" ] || [ ! -f "$APP_DIR/install.mjs" ]; then
    printf 'Extract the complete Second Brain companion archive before running install.sh.\n' >&2
    exit 1
fi
if ! runtime_output=$("$BUNDLED_NODE" --version 2>&1); then
    printf 'The bundled Node runtime failed to start on %s %s.\n' "$(uname -s)" "$(uname -m)" >&2
    if [ -n "$runtime_output" ]; then
        printf '%s\n' "$runtime_output" >&2
    fi
    printf 'Use the companion archive for your operating system and processor. On Mac, the bundled runtime requires macOS 13.5 or later.\n' >&2
    exit 1
fi
exec "$BUNDLED_NODE" "$APP_DIR/install.mjs" "$@"
