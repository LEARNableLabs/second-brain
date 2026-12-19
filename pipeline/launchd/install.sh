#!/bin/bash
# Install Second Brain launchd agent for hourly processing
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST_SRC="${SCRIPT_DIR}/com.secondbrain.hourly.plist"
PLIST_DST="${HOME}/Library/LaunchAgents/com.secondbrain.hourly.plist"
LOG_DIR="${HOME}/.second-brain/logs"

mkdir -p -m 700 "$LOG_DIR"
mkdir -p "$(dirname "$PLIST_DST")"

# Unload existing if present
if launchctl list | grep -q com.secondbrain.hourly; then
  echo "Unloading existing agent..."
  launchctl unload "$PLIST_DST" 2>/dev/null || true
fi

NODE="$SCRIPT_DIR/../../runtime/node"
if [ ! -x "$NODE" ]; then
  NODE=$(command -v node)
fi
"$NODE" --input-type=module - "$PLIST_SRC" "$PLIST_DST" "$SCRIPT_DIR" "$LOG_DIR" <<'NODE'
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [src, dst, scriptDir, logDir] = process.argv.slice(2);
const { atomicWrite } = await import(pathToFileURL(path.join(scriptDir, '../manifests/register-host.mjs')).href);
const escapeXML = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const paths = { __INSTALL_DIR__: scriptDir, __LOG_DIR__: logDir };
const plist = readFileSync(src, 'utf8').replace(/__INSTALL_DIR__|__LOG_DIR__/g, key => escapeXML(paths[key]));
atomicWrite(dst, plist, 0o600);
NODE

# Load agent
launchctl load "$PLIST_DST"

echo "Installed: ${PLIST_DST}"
echo "Logs: ${LOG_DIR}/second-brain.log"
echo "Pipeline runs on the hour, at login, and after waking if an hourly run was missed."
echo ""
echo "Commands:"
printf '  launchctl unload %q   # stop\n' "$PLIST_DST"
printf '  launchctl load %q     # start\n' "$PLIST_DST"
printf '  tail -f %q  # watch logs\n' "$LOG_DIR/second-brain.log"
