#!/bin/bash
# Second Brain hourly pipeline runner
# Generate notes, curate with local Ollama if configured, and build yesterday’s replay.

set -euo pipefail
export PATH="${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${PATH}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
read -r DATE HOUR < <(date '+%Y-%m-%d %H')

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

NODE="$PROJECT_DIR/../runtime/node"
if [ ! -x "$NODE" ]; then
  # Source installs may rely on a Node version manager outside launchd's PATH.
  if [ -s "${HOME}/.nvm/nvm.sh" ]; then
    export NVM_DIR="${HOME}/.nvm"
    . "$NVM_DIR/nvm.sh"
  elif command -v fnm >/dev/null 2>&1; then
    eval "$(fnm env)"
  fi
  NODE=$(command -v node)
fi

log "Starting pipeline run for ${DATE} (hour: ${HOUR})"

CLI="$PROJECT_DIR/bin/second-brain.js"
failed=0

run_stage() {
  local stage="$1"
  shift
  if ! "$NODE" "$CLI" "$@" 2>&1; then
    log "$stage failed"
    failed=1
  fi
}

cd "$PROJECT_DIR"

log "Importing legacy snapshot if present..."
run_stage "Snapshot import" export

log "Generating daily note..."
run_stage "Generate" generate --date "$DATE" --local-only

curate_args=(--date "$DATE" --scheduled)
if [ "$HOUR" = "23" ]; then
  curate_args+=(--eod)
fi
run_stage "Curate" curate "${curate_args[@]}"

if [ "$HOUR" -ge 8 ]; then
  run_stage "Replay generation" recap --scheduled
fi

if [ "$failed" -ne 0 ]; then
  log "Pipeline run finished with errors"
  exit "$failed"
fi
log "Pipeline run complete"
