#!/bin/sh
# Assemble the project page for GitHub Pages: docs/site plus the privacy policy.
# Usage: scripts/release/build-site.sh OUTPUT_DIR
set -eu
out=${1:?usage: build-site.sh OUTPUT_DIR}
root=$(cd "$(dirname "$0")/../.." && pwd -P)
# The output is deleted first, so refuse anything that holds or overlaps the sources.
target=$(realpath -m "$out")
for source in "$root" "$root/docs/site" "$root/docs/privacy"; do
  source=$(realpath -m "$source")
  case "$source/" in "${target%/}/"*) echo "Refusing to replace $target: it holds $source." >&2; exit 1 ;; esac
  case "$target/" in "$source"/*) [ "$source" = "$root" ] || { echo "Refusing to write inside $source." >&2; exit 1; } ;; esac
done
rm -rf "$target"
mkdir -p "$target"
cp -R "$root/docs/site/." "$target/"
cp "$root/docs/privacy/privacy.html" "$target/privacy.html"
# Serve the files as they are, with no Jekyll processing.
touch "$target/.nojekyll"
echo "Site ready in $target"
