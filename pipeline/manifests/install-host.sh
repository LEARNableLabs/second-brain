#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
EXTENSION_ID="${1:-}"
BROWSER="${2:-chrome}"

if [ -z "$EXTENSION_ID" ]; then
  echo "Usage: ./install-host.sh <extension-id> [chrome|chromium|edge|comet|chrome-for-testing]" >&2
  exit 1
fi

node --input-type=module - "$PROJECT_ROOT" "$EXTENSION_ID" "$BROWSER" <<'NODE'
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, extensionId, browser] = process.argv.slice(2);
const { atomicWrite, nativeHostDirectory, registerNativeHost, shellQuote, validateExtensionId } =
  await import(pathToFileURL(path.join(root, 'pipeline/manifests/register-host.mjs')).href);
validateExtensionId(extensionId);
nativeHostDirectory(browser);
const entry = path.join(root, 'pipeline/bin/native-host.js');
if (!existsSync(entry)) throw new Error('The native host entry point is missing.');
const launcher = path.join(os.homedir(), '.second-brain', 'native-host.sh');
atomicWrite(launcher, '#!/bin/sh\nexec ' + shellQuote(process.execPath) + ' ' + shellQuote(entry) + ' "$@"\n', 0o700);
console.log('Installed native host: ' + registerNativeHost({ browser, extensionId, launcher }));
if (browser === 'chrome' && process.platform === 'darwin'
    && existsSync(path.join(os.homedir(), 'Library/Application Support/Comet'))) {
  console.log('Installed Comet native host: ' + registerNativeHost({ browser: 'comet', extensionId, launcher }));
}
NODE
