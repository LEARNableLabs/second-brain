#!/bin/sh
# Assemble the project page for GitHub Pages: docs/site plus the privacy policy.
# Usage: scripts/release/build-site.sh OUTPUT_DIR
set -eu
out=${1:?usage: build-site.sh OUTPUT_DIR}
root=$(cd "$(dirname "$0")/../.." && pwd)
rm -rf "$out"
mkdir -p "$out"
cp -R "$root/docs/site/." "$out/"
cp "$root/docs/privacy/privacy.html" "$out/privacy.html"
# Serve the files as they are, with no Jekyll processing.
touch "$out/.nojekyll"
echo "Site ready in $out"
