#!/bin/sh
set -eu
APP_DIR="$(cd "$(dirname "$0")" && pwd -P)"
exec "$APP_DIR/runtime/node" "$APP_DIR/install.mjs" "$@"
