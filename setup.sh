#!/bin/bash
set -euo pipefail

BOLD='\033[1m'
RESET='\033[0m'

step() { echo -e "\n${BOLD}[$1/4]${RESET} $2"; }

show_browser_steps() {
  cat <<'EOF'
  1. Open your browser's Extensions page (chrome://extensions in Chrome
     or edge://extensions in Edge) and enable Developer Mode.
  2. Click Load unpacked and select extension/.output/chrome-mv3.
  3. Replace YOUR_EXTENSION_ID with the ID shown for Second Brain.
     For other browsers, replace chrome with edge, chromium,
     chrome-for-testing, or comet (macOS only).

     ./pipeline/manifests/install-host.sh YOUR_EXTENSION_ID chrome

  4. Restart the browser and click Sync now in the Second Brain popup.
EOF
}

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
  echo "Run ./setup.sh to install dependencies and build the extension."
  echo
  show_browser_steps
  echo
  echo "To update, reuse your extension ID and browser name. For example, on Edge run"
  echo "  ./setup.sh YOUR_EXTENSION_ID edge"
  exit 0
fi

EXTENSION_ID="${1:-}"
BROWSER="${2:-chrome}"
cd "$(dirname "$0")"

step 1 "Installing dependencies"
npm ci --silent

step 2 "Building browser extension"
npm run build --workspace=extension --silent

step 3 "Creating config directory"
mkdir -p -m 700 "${HOME}/.second-brain"

if [ -n "$EXTENSION_ID" ]; then
  step 4 "Installing native messaging host"
  ./pipeline/manifests/install-host.sh "$EXTENSION_ID" "$BROWSER"
  echo -e "\n${BOLD}Done.${RESET} Reload Second Brain on the Extensions page, restart your browser, and click Sync now in the popup."
else
  step 4 "Load the extension in your browser"
  show_browser_steps
fi
