#!/bin/bash
set -euo pipefail

if [[ $(uname -s) != Linux ]] || ! command -v systemctl >/dev/null; then
  echo 'Hourly scheduling requires Linux with a systemd user session.' >&2
  exit 1
fi
if ! systemctl --user show-environment >/dev/null; then
  echo 'Run this installer from a login session with your systemd user manager available.' >&2
  exit 1
fi

# Keep the logical installation path so future runs follow the companion's current build.
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd -L)"
NODE="$SCRIPT_DIR/../../runtime/node"
if [[ ! -x "$NODE" ]]; then
  NODE=$(command -v node)
fi

"$NODE" --input-type=module - "$SCRIPT_DIR" <<'NODE'
import { constants, accessSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const scriptDir = process.argv[2];
const { atomicWrite, userConfigDirectory } = await import(pathToFileURL(path.join(scriptDir, '../manifests/register-host.mjs')).href);
const runner = path.join(scriptDir, '../launchd/run-pipeline.sh');
accessSync(runner, constants.R_OK);
const units = path.join(userConfigDirectory(), 'systemd/user');
// systemd expands percent specifiers even inside quoted arguments. The ExecStart prefix disables shell-style variable expansion.
const runnerArgument = JSON.stringify(runner.replaceAll('%', '%%'));
const service = readFileSync(path.join(scriptDir, 'second-brain.service'), 'utf8').replace('@PIPELINE_PATH@', () => runnerArgument);
const timer = readFileSync(path.join(scriptDir, 'second-brain.timer'), 'utf8');
atomicWrite(path.join(units, 'second-brain.service'), service, 0o600);
atomicWrite(path.join(units, 'second-brain.timer'), timer, 0o600);
NODE

systemctl --user daemon-reload
systemctl --user enable --now second-brain.timer
echo 'Enabled hourly local processing. To run once now, use systemctl --user start second-brain.service'
echo 'View logs with journalctl --user -u second-brain.service'
